import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';
import {
  hasCallLogPermission,
  scanRecentIncomingCalls,
  type DeviceIncomingCall,
  type ScannedRecordingFile,
} from '../../modules/recording-sync/src';
import { getApiBaseUrl, apiRequest } from './api';
import {
  extractPhoneDigitRuns,
  makeFileFingerprint,
  normalizeDigits,
  parseTimestampFromFilename,
  type MatchableCall,
} from './recordingMatcher';

export type IncomingSyncCandidate = {
  phone_number: string;
  started_at: string;
  ended_at?: string;
  duration_seconds: number;
  device_call_log_id?: string;
  source: 'CALL_LOG' | 'MEDIASTORE_RECORDING' | 'CALL_STATE';
};

export type SyncedInboundCallResponse = {
  id: number;
  lead: number | null;
  lead_name: string | null;
  lead_phone: string | null;
  phone_number: string;
  direction: 'INBOUND' | 'OUTBOUND';
  started_at: string;
  ended_at: string | null;
  duration_seconds: number;
  has_recording?: boolean;
  created?: boolean;
};

export type IncomingCallSyncBatchResult = {
  synced: SyncedInboundCallResponse[];
  created_count: number;
  existing_count: number;
  ignored_count: number;
};

const MAX_PROCESSED_KEYS = 300;
const LOOKBACK_MS = 72 * 3600 * 1000;
// Personal/unmatched calls from the last 24h expire after 10 minutes so newly converted leads are never permanently skipped.
const RECENT_IGNORE_TTL_MS = 10 * 60 * 1000;
const OLD_IGNORE_TTL_MS = 72 * 3600 * 1000;

const processedKey = (userId: number) =>
  `@incoming-call-sync-seen:v2:${encodeURIComponent(getApiBaseUrl())}:${userId}`;

export function normalizeIndianPhone10(raw?: string | null): string {
  let digits = normalizeDigits(raw);
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (digits.length === 12 && digits.startsWith('91')) return digits.slice(2);
  if (digits.length === 11 && digits.startsWith('0')) return digits.slice(1);
  return digits;
}

export function buildIncomingCandidateKey(
  phone: string,
  startedAtMs: number,
  deviceCallLogId?: string
): string {
  const id = normalizeIndianPhone10(phone);
  if (deviceCallLogId) {
    return `${id}:log:${deviceCallLogId}`;
  }
  const bucket = Math.floor(startedAtMs / 30_000);
  return `${id}:${bucket}`;
}

/**
 * Fallback discovery when READ_CALL_LOG is not granted:
 * Inspects unclaimed OEM call-recording files whose filename contains a 10+ digit phone number
 * and whose timestamp does not overlap any already-tracked call for that phone.
 */
export function buildMediaStoreIncomingCandidates(
  files: ScannedRecordingFile[],
  knownCalls: MatchableCall[],
  claimedFingerprints: Set<string>
): IncomingSyncCandidate[] {
  const candidates: IncomingSyncCandidate[] = [];
  const seenBuckets = new Set<string>();

  for (const file of files) {
    if (!file || file.size < 1024) continue;
    const fp = makeFileFingerprint(file);
    if (claimedFingerprints.has(fp)) continue;

    const runs = extractPhoneDigitRuns(file.name);
    // Filter out obvious YYYYMMDDHHMMSS timestamp runs (14 digits starting with 202x)
    const phoneDigits = runs.find((r) => {
      if (r.length === 14 && r.startsWith('202')) return false;
      if (r.length === 12 && r.startsWith('202')) return false;
      const norm = normalizeIndianPhone10(r);
      return norm.length >= 10 && norm.length <= 15;
    });
    if (!phoneDigits) continue;

    const normPhone = normalizeIndianPhone10(phoneDigits);
    const durSec =
      typeof file.durationMs === 'number' && file.durationMs > 0
        ? Math.max(1, Math.round(file.durationMs / 1000))
        : 0;
    const parsedStart = parseTimestampFromFilename(file.name);
    const endedMs = file.lastModified || parsedStart || 0;
    if (endedMs <= 0) continue;
    const startedMs =
      parsedStart && Math.abs(parsedStart - (endedMs - durSec * 1000)) < 180_000
        ? parsedStart
        : Math.max(0, endedMs - durSec * 1000);

    // Skip if already within +/- 180s of any known call for this same phone number
    const overlapsKnown = knownCalls.some((c) => {
      if (normalizeIndianPhone10(c.phone) !== normPhone) return false;
      const cStart = new Date(c.startedAt).getTime();
      const cEnd = c.endedAt ? new Date(c.endedAt).getTime() : cStart + (c.durationSeconds || 0) * 1000;
      if (isNaN(cStart)) return false;
      return startedMs <= (isNaN(cEnd) ? cStart : cEnd) + 180_000 && endedMs >= cStart - 180_000;
    });
    if (overlapsKnown) continue;

    const key = buildIncomingCandidateKey(normPhone, startedMs);
    if (seenBuckets.has(key)) continue;
    seenBuckets.add(key);

    candidates.push({
      phone_number: normPhone,
      started_at: new Date(startedMs).toISOString(),
      ended_at: new Date(Math.max(startedMs, endedMs)).toISOString(),
      duration_seconds: durSec,
      source: 'MEDIASTORE_RECORDING',
    });
    if (candidates.length >= 25) break;
  }

  return candidates;
}

export function buildCallLogIncomingCandidates(
  entries: DeviceIncomingCall[]
): IncomingSyncCandidate[] {
  const candidates: IncomingSyncCandidate[] = [];
  const seenBuckets = new Set<string>();

  for (const entry of entries) {
    if (!entry.phoneNumber || entry.durationSeconds <= 0 || entry.startedAtMs <= 0) continue;
    const norm = normalizeIndianPhone10(entry.phoneNumber);
    if (norm.length < 7 || norm.length > 15) continue;

    const key = buildIncomingCandidateKey(norm, entry.startedAtMs, entry.callLogId);
    if (seenBuckets.has(key)) continue;
    seenBuckets.add(key);

    const endedMs = entry.endedAtMs >= entry.startedAtMs
      ? entry.endedAtMs
      : entry.startedAtMs + entry.durationSeconds * 1000;

    candidates.push({
      phone_number: entry.phoneNumber.trim(),
      started_at: new Date(entry.startedAtMs).toISOString(),
      ended_at: new Date(endedMs).toISOString(),
      duration_seconds: Math.max(0, Math.round(entry.durationSeconds)),
      ...(entry.callLogId ? { device_call_log_id: entry.callLogId.trim().slice(0, 64) } : {}),
      source: 'CALL_LOG',
    });
    if (candidates.length >= 45) break;
  }

  return candidates;
}

type IgnoredEntry = {
  key: string;
  cachedAt: number;
  callStartedAt: number;
};

async function readIgnoredEntries(userId: number): Promise<Map<string, IgnoredEntry>> {
  try {
    const raw = await AsyncStorage.getItem(processedKey(userId));
    if (!raw) return new Map();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Map();
    const now = Date.now();
    const map = new Map<string, IgnoredEntry>();
    for (const item of parsed) {
      if (!item || typeof item.key !== 'string') continue;
      const cachedAt = typeof item.cachedAt === 'number' ? item.cachedAt : 0;
      const callStartedAt = typeof item.callStartedAt === 'number' ? item.callStartedAt : 0;
      const ttl = now - callStartedAt < 24 * 3600 * 1000 ? RECENT_IGNORE_TTL_MS : OLD_IGNORE_TTL_MS;
      if (now - cachedAt < ttl) {
        map.set(item.key, { key: item.key, cachedAt, callStartedAt });
      }
    }
    return map;
  } catch {
    return new Map();
  }
}

async function saveIgnoredEntries(userId: number, entries: Map<string, IgnoredEntry>): Promise<void> {
  try {
    const list = Array.from(entries.values())
      .sort((a, b) => a.cachedAt - b.cachedAt)
      .slice(-MAX_PROCESSED_KEYS);
    await AsyncStorage.setItem(processedKey(userId), JSON.stringify(list));
  } catch {
    // ignore cache write failure
  }
}

/** Clear cached ignore entries for a phone number (e.g. after converting an enquiry into a Lead). */
export async function clearIgnoredIncomingPhone(userId: number, phone: string): Promise<void> {
  const norm = normalizeIndianPhone10(phone);
  if (norm.length < 7) return;
  try {
    const entries = await readIgnoredEntries(userId);
    let changed = false;
    for (const key of Array.from(entries.keys())) {
      if (key.startsWith(`${norm}:`)) {
        entries.delete(key);
        changed = true;
      }
    }
    if (changed) {
      await saveIgnoredEntries(userId, entries);
    }
  } catch {
    // ignore
  }
}

export type IncomingSyncSummary = {
  syncedCalls: SyncedInboundCallResponse[];
  createdCount: number;
  existingCount: number;
  ignoredCount: number;
  usedCallLog: boolean;
};

/**
 * Discovers recent answered incoming calls on Android and lets the Django CRM backend
 * authoritatively match ONLY this caller's CRM leads / previously dialed numbers.
 * Personal calls are silently ignored on the server and cached locally so they are not re-sent.
 */
export async function syncIncomingCallsWithServer(params: {
  userId: number;
  token: string;
  scannedFiles?: ScannedRecordingFile[];
  knownCalls?: MatchableCall[];
  claimedFingerprints?: Set<string>;
  forceRescan?: boolean;
}): Promise<IncomingSyncSummary> {
  if (Platform.OS !== 'android') {
    return { syncedCalls: [], createdCount: 0, existingCount: 0, ignoredCount: 0, usedCallLog: false };
  }

  const ignoredCache = params.forceRescan ? new Map<string, IgnoredEntry>() : await readIgnoredEntries(params.userId);
  const candidates: IncomingSyncCandidate[] = [];
  const candidateKeys = new Set<string>();
  const usedCallLog = hasCallLogPermission();

  // Channel 1 (Primary): Exact Android CallLog.Calls (TYPE = INCOMING_TYPE, DURATION > 0)
  if (usedCallLog) {
    try {
      const entries = await scanRecentIncomingCalls(Date.now() - LOOKBACK_MS, 50);
      for (const item of buildCallLogIncomingCandidates(entries)) {
        const key = buildIncomingCandidateKey(
          item.phone_number,
          new Date(item.started_at).getTime(),
          item.device_call_log_id
        );
        if (ignoredCache.has(key) || candidateKeys.has(key)) continue;
        candidateKeys.add(key);
        candidates.push(item);
      }
    } catch (err) {
      console.warn('INCOMING_SYNC: CallLog scan warning:', err);
    }
  }

  // Channel 2 (Fallback when CallLog permission is denied): Unclaimed MediaStore recordings with phone digits
  if (!usedCallLog && params.scannedFiles && params.scannedFiles.length > 0) {
    const fallbackItems = buildMediaStoreIncomingCandidates(
      params.scannedFiles,
      params.knownCalls || [],
      params.claimedFingerprints || new Set<string>()
    );
    for (const item of fallbackItems) {
      const key = buildIncomingCandidateKey(item.phone_number, new Date(item.started_at).getTime());
      if (ignoredCache.has(key) || candidateKeys.has(key)) continue;
      candidateKeys.add(key);
      candidates.push(item);
    }
  }

  if (candidates.length === 0) {
    return { syncedCalls: [], createdCount: 0, existingCount: 0, ignoredCount: 0, usedCallLog };
  }

  const batch = candidates.slice(0, 50);
  const response = await apiRequest<IncomingCallSyncBatchResult>('/calls/incoming/sync/', {
    method: 'POST',
    token: params.token,
    body: { calls: batch },
  });

  // Cache personal/unmatched keys temporarily (10m for <24h calls) so newly converted leads aren't blocked
  const matchedCalls = response.synced || [];
  const nowMs = Date.now();
  let cacheChanged = false;
  for (const item of batch) {
    const itemNorm = normalizeIndianPhone10(item.phone_number);
    const itemStartMs = new Date(item.started_at).getTime();
    const matched = matchedCalls.some((c) => {
      const cNorm = normalizeIndianPhone10(c.phone_number || c.lead_phone || '');
      if (cNorm !== itemNorm) return false;
      const cStartMs = new Date(c.started_at).getTime();
      return !isNaN(cStartMs) && Math.abs(cStartMs - itemStartMs) <= 20_000;
    });
    const key = buildIncomingCandidateKey(item.phone_number, itemStartMs, item.device_call_log_id);
    if (!matched && !ignoredCache.has(key)) {
      ignoredCache.set(key, { key, cachedAt: nowMs, callStartedAt: itemStartMs || nowMs });
      cacheChanged = true;
    }
  }
  if (cacheChanged) {
    await saveIgnoredEntries(params.userId, ignoredCache);
  }

  return {
    syncedCalls: response.synced || [],
    createdCount: response.created_count || 0,
    existingCount: response.existing_count || 0,
    ignoredCount: response.ignored_count || 0,
    usedCallLog,
  };
}
