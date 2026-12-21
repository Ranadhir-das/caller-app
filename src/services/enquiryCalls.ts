import { Platform } from 'react-native';
import { fetch } from 'expo/fetch';
import {
  hasAllFilesAccess,
  hasAudioReadPermission,
  hasCallLogPermission,
  scanAllRecentIncomingAndMissedCalls,
  scanMediaStoreCallRecordings,
  scanRecordingFolder,
  stageRecordingFile,
  type DeviceIncomingOrMissedCall,
  type ScannedRecordingFile,
} from '../../modules/recording-sync/src';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { apiAuthHeaders, apiRequest, getApiBaseUrl, getCrmBaseUrl } from './api';
import { getActiveWorkspaceSlug } from './workspace';

const syncedEnquiryCacheKey = (userId: number) =>
  `@vaani-enquiry-synced:v1:${encodeURIComponent(getActiveWorkspaceSlug())}:${userId}`;
const MAX_SYNCED_ENQUIRY_CACHE = 400;
import { normalizeIndianPhone10 } from './incomingCallSync';
import { findBestRecordingForCall, makeFileFingerprint, type MatchableCall } from './recordingMatcher';
import { readRecordingSyncConfig } from './recordingSyncConfig';
import { processPendingRecordingSync } from './recordingSyncEngine';
import { upsertRecordingSyncJob } from './recordingSyncQueue';
import { localRecording, safeDeleteStagedRecording } from './recordingUploads';

export type EnquiryCallType = 'RECEIVED' | 'MISSED';
export type EnquiryCallStatus = 'PENDING' | 'CALLED_BACK' | 'RESOLVED' | 'IGNORED';

export type EnquiryFollowUpSummary = {
  id: number;
  scheduled_at: string;
  status: string;
};

export type EnquiryCallItem = {
  id: number;
  caller: number;
  caller_name: string;
  phone_number: string;
  phone_identity: string;
  caller_contact_name: string;
  student_name: string;
  display_name: string;
  call_type: EnquiryCallType;
  call_type_display: string;
  status: EnquiryCallStatus;
  status_display: string;
  started_at: string;
  ended_at: string | null;
  duration_seconds: number;
  duration_display: string;
  device_call_log_id: string;
  source: string;
  has_recording: boolean;
  recording_duration_seconds: number;
  recording_duration_display: string;
  recording_url: string | null;
  recording_content_type: string;
  recording_original_filename: string;
  recording_uploaded_at: string | null;
  outcome: string;
  outcome_display: string;
  notes: string;
  selected_course: string | null;
  selected_course_custom: string;
  selected_course_label: string;
  expected_admission_year: number | null;
  callback_at: string | null;
  callback_attempts: number;
  last_called_back_at: string | null;
  resolved_at: string | null;
  ignored_reason: string;
  created_lead: number | null;
  created_lead_name: string | null;
  linked_call: number | null;
  followup: EnquiryFollowUpSummary | null;
  created_at: string;
  updated_at: string;
};

export type EnquiryTimelineItem = {
  kind: 'ENQUIRY' | 'CALL';
  id: number;
  call_id?: number | null;
  is_current: boolean;
  call_type: string;
  call_type_display: string;
  status: string;
  status_display: string;
  started_at: string;
  duration_seconds: number;
  duration_display: string;
  outcome: string;
  outcome_display: string;
  notes: string;
  has_recording: boolean;
  recording_url: string | null;
};

export type EnquiryCallDetail = EnquiryCallItem & {
  total_calls_count?: number;
  connected_calls_count?: number;
  outbound_callbacks_count?: number;
  call_history_for_number: EnquiryTimelineItem[];
};

export type EnquiryCounts = {
  all: number;
  received: number;
  missed: number;
  pending: number;
  called_back: number;
  open: number;
  resolved: number;
  ignored: number;
  with_recording: number;
  pending_received: number;
  pending_missed: number;
};

export type EnquiryListResponse = {
  results: EnquiryCallItem[];
  counts: EnquiryCounts;
  total_filtered: number;
};

export type EnquiryScanItem = {
  phone_number: string;
  call_type: EnquiryCallType;
  started_at: string;
  ended_at: string;
  duration_seconds: number;
  cached_name: string;
  device_call_log_id: string;
  source: 'CALL_LOG' | 'CALL_STATE' | 'MANUAL';
};

export type EnquirySyncApiResponse = {
  enquiries: (EnquiryCallItem & { created?: boolean })[];
  created_count: number;
  existing_count: number;
  existing_crm_synced: {
    id: number;
    phone_number: string;
    lead_name: string | null;
    started_at: string;
    ended_at: string | null;
    duration_seconds: number;
    has_recording?: boolean;
  }[];
  existing_crm_count: number;
  existing_crm_other_owner_count: number;
  skipped_invalid_count: number;
  summary: EnquiryCounts;
};

export type DeviceEnquirySyncResult = {
  scannedCount: number;
  newEnquiriesCount: number;
  existingEnquiriesCount: number;
  existingCrmLeadsCount: number;
  recordingsUploadedCount: number;
  permissionMissing: boolean;
  summary: EnquiryCounts | null;
};

export const EMPTY_ENQUIRY_COUNTS: EnquiryCounts = {
  all: 0,
  received: 0,
  missed: 0,
  pending: 0,
  called_back: 0,
  open: 0,
  resolved: 0,
  ignored: 0,
  with_recording: 0,
  pending_received: 0,
  pending_missed: 0,
};

type CountsListener = (counts: EnquiryCounts) => void;
const countsListeners = new Set<CountsListener>();
let latestCounts: EnquiryCounts = { ...EMPTY_ENQUIRY_COUNTS };
let syncInFlight: Promise<DeviceEnquirySyncResult> | null = null;

export function getCachedEnquiryCounts(): EnquiryCounts {
  return latestCounts;
}

export function publishEnquiryCounts(counts: EnquiryCounts | null | undefined): void {
  if (!counts) return;
  latestCounts = { ...EMPTY_ENQUIRY_COUNTS, ...counts };
  countsListeners.forEach((fn) => {
    try {
      fn(latestCounts);
    } catch {
      // ignore listener errors
    }
  });
}

export function subscribeEnquiryCounts(listener: CountsListener): () => void {
  countsListeners.add(listener);
  return () => {
    countsListeners.delete(listener);
  };
}

export function formatEnquiryDuration(seconds?: number | null, callType?: EnquiryCallType): string {
  if (callType === 'MISSED') return 'Missed';
  const sec = Math.max(0, Math.round(seconds || 0));
  if (sec === 0) return '0s';
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return m > 0 ? `${m}m ${String(s).padStart(2, '0')}s` : `${s}s`;
}

export function formatAudioTimeMs(ms?: number | null): string {
  const totalSec = Math.max(0, Math.floor((ms || 0) / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function resolveEnquiryRecordingUrl(recordingUrl?: string | null): string | null {
  if (!recordingUrl) return null;
  if (/^https?:\/\//i.test(recordingUrl)) return recordingUrl;
  return `${getCrmBaseUrl()}${recordingUrl.startsWith('/') ? '' : '/'}${recordingUrl}`;
}

/** Pure builder converting Android CallLog incoming + missed rows into CRM enquiry sync payload. */
export function buildEnquiryScanPayload(entries: DeviceIncomingOrMissedCall[]): EnquiryScanItem[] {
  const items: EnquiryScanItem[] = [];
  const seenKeys = new Set<string>();

  for (const entry of entries) {
    if (!entry || !entry.phoneNumber || !entry.startedAtMs || entry.startedAtMs <= 0) continue;
    const norm = normalizeIndianPhone10(entry.phoneNumber);
    if (norm.length < 7 || norm.length > 15) continue;

    const callType: EnquiryCallType = entry.callType === 'MISSED' ? 'MISSED' : 'RECEIVED';
    const durSec = callType === 'MISSED' ? 0 : Math.max(0, Math.round(entry.durationSeconds || 0));
    const bucket = Math.floor(entry.startedAtMs / 30_000);
    const dedupeKey = entry.callLogId
      ? `id:${entry.callLogId}`
      : `${norm}:${callType}:${bucket}`;
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);

    const endedMs =
      callType === 'MISSED'
        ? entry.startedAtMs
        : entry.endedAtMs && entry.endedAtMs >= entry.startedAtMs
        ? entry.endedAtMs
        : entry.startedAtMs + durSec * 1000;

    items.push({
      phone_number: entry.phoneNumber.trim(),
      call_type: callType,
      started_at: new Date(entry.startedAtMs).toISOString(),
      ended_at: new Date(endedMs).toISOString(),
      duration_seconds: durSec,
      cached_name: (entry.cachedName || '').trim().slice(0, 200),
      device_call_log_id: (entry.callLogId || '').trim().slice(0, 64),
      source: 'CALL_LOG',
    });

    if (items.length >= 100) break;
  }

  return items;
}

export async function listEnquiryCalls(
  token: string,
  filters: {
    callType?: EnquiryCallType | '';
    status?: EnquiryCallStatus | 'OPEN' | '';
    days?: '1' | '3' | '7' | '30' | 'all';
    q?: string;
    hasRecording?: boolean;
    limit?: number;
  } = {}
): Promise<EnquiryListResponse> {
  const qs = new URLSearchParams();
  if (filters.callType) qs.set('call_type', filters.callType);
  if (filters.status) qs.set('status', filters.status);
  if (filters.days) qs.set('days', filters.days);
  if (filters.q?.trim()) qs.set('q', filters.q.trim());
  if (filters.hasRecording === true) qs.set('has_recording', '1');
  if (filters.limit) qs.set('limit', String(filters.limit));

  const queryStr = qs.toString();
  const res = await apiRequest<EnquiryListResponse>(`/calls/enquiries/${queryStr ? `?${queryStr}` : ''}`, {
    method: 'GET',
    token,
  });
  publishEnquiryCounts(res.counts);
  return res;
}

export async function getEnquiryDetail(token: string, enquiryId: number): Promise<EnquiryCallDetail> {
  return apiRequest<EnquiryCallDetail>(`/calls/enquiries/${enquiryId}/`, {
    method: 'GET',
    token,
  });
}

export async function recordEnquiryCallbackAttempt(
  token: string,
  enquiryId: number,
  callId?: number
): Promise<EnquiryCallItem> {
  return apiRequest<EnquiryCallItem>(`/calls/enquiries/${enquiryId}/callback-attempt/`, {
    method: 'POST',
    token,
    body: callId ? { call_id: callId } : {},
  });
}

export type CompleteEnquiryCallbackInput = {
  started_at: string;
  ended_at?: string;
  duration_seconds: number;
  client_event_id?: string;
  notes?: string;
  increment_attempt?: boolean;
};

export type CompleteEnquiryCallbackResponse = {
  enquiry: EnquiryCallItem;
  call: {
    id: number;
    lead: number | null;
    phone_number: string;
    direction: 'OUTBOUND' | 'INBOUND';
    started_at: string;
    ended_at: string | null;
    duration_seconds: number;
    has_recording?: boolean;
  };
  call_id: number;
  created: boolean;
};

export async function completeEnquiryCallback(
  token: string,
  enquiryId: number,
  payload: CompleteEnquiryCallbackInput
): Promise<CompleteEnquiryCallbackResponse> {
  return apiRequest<CompleteEnquiryCallbackResponse>(`/calls/enquiries/${enquiryId}/callback-complete/`, {
    method: 'POST',
    token,
    body: payload,
  });
}

export type SaveEnquiryOutcomeInput = {
  outcome: string;
  notes?: string;
  student_name?: string;
  selected_course?: string | null;
  selected_course_custom?: string;
  expected_admission_year?: number | null;
  callback_at?: string | null;
  create_lead?: boolean;
  call_id?: number | null;
  callback_started_at?: string | null;
  callback_ended_at?: string | null;
  callback_duration_seconds?: number | null;
  callback_client_event_id?: string | null;
  resolve_related_missed?: boolean;
};

export type SaveEnquiryOutcomeResponse = {
  enquiry: EnquiryCallItem;
  lead_created: boolean;
  lead_id: number | null;
  call_id: number | null;
  followup_id: number | null;
  resolved_related_count: number;
};

export async function saveEnquiryOutcome(
  token: string,
  enquiryId: number,
  payload: SaveEnquiryOutcomeInput
): Promise<SaveEnquiryOutcomeResponse> {
  return apiRequest<SaveEnquiryOutcomeResponse>(`/calls/enquiries/${enquiryId}/outcome/`, {
    method: 'POST',
    token,
    body: payload,
  });
}

export async function updateEnquiryStatus(
  token: string,
  enquiryId: number,
  status: 'IGNORED' | 'PENDING',
  ignoredReason?: string
): Promise<EnquiryCallItem> {
  return apiRequest<EnquiryCallItem>(`/calls/enquiries/${enquiryId}/status/`, {
    method: 'POST',
    token,
    body: {
      status,
      ...(ignoredReason ? { ignored_reason: ignoredReason } : {}),
    },
  });
}

export async function uploadStagedEnquiryRecording(params: {
  enquiryId: number;
  localPath: string;
  durationSeconds: number;
  token: string;
  sourceType?: 'OEM_AUTO_SYNC' | 'MANUAL_ATTACH' | 'DEVICE_MIC';
  originalFilename?: string;
}): Promise<{ enquiry_id: number; has_recording: boolean; recording_url: string; recording_duration_seconds: number }> {
  const file = localRecording(params.localPath);
  if (!file.exists || !file.size) {
    throw new Error('Staged recording file is missing or empty.');
  }

  const body = new FormData();
  body.append('recording', file);
  body.append('duration_seconds', String(Math.max(0, Math.round(params.durationSeconds || 0))));
  body.append('source_type', params.sourceType || 'OEM_AUTO_SYNC');
  if (params.originalFilename) {
    body.append('original_filename', params.originalFilename.slice(0, 255));
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 180_000);
  try {
    const response = await fetch(`${getApiBaseUrl()}/calls/enquiries/${params.enquiryId}/recording/`, {
      method: 'POST',
      headers: { ...apiAuthHeaders(params.token), Accept: 'application/json' },
      body,
      signal: controller.signal,
    });
    const result = await response.json().catch(() => null);
    if (!response.ok) {
      const detail = result?.detail || result?.recording?.[0] || result?.duration_seconds?.[0];
      throw new Error(
        `Enquiry recording upload failed (HTTP ${response.status}).${typeof detail === 'string' ? ` ${detail}` : ''}`
      );
    }
    return result;
  } finally {
    clearTimeout(timeout);
  }
}

async function scanAvailableDeviceRecordings(userId: number, minModifiedMs: number): Promise<ScannedRecordingFile[]> {
  if (Platform.OS !== 'android') return [];
  const files: ScannedRecordingFile[] = [];
  const seenUris = new Set<string>();

  if (hasAllFilesAccess() || hasAudioReadPermission()) {
    try {
      const mediaFiles = await scanMediaStoreCallRecordings(minModifiedMs, 160);
      for (const f of mediaFiles) {
        if (!seenUris.has(f.uri)) {
          seenUris.add(f.uri);
          files.push(f);
        }
      }
    } catch {
      // ignore MediaStore failure
    }
  }

  try {
    const cfg = await readRecordingSyncConfig(userId);
    if (cfg.folderUri) {
      const folderFiles = await scanRecordingFolder(cfg.folderUri, minModifiedMs, 80, true);
      for (const f of folderFiles) {
        if (!seenUris.has(f.uri)) {
          seenUris.add(f.uri);
          files.push(f);
        }
      }
    }
  } catch {
    // ignore SAF folder failure
  }

  return files;
}

/** Find a matching local OEM recording file on the phone for any call or enquiry window. */
export async function findLocalRecordingForCallWindow(
  userId: number,
  target: MatchableCall
): Promise<ScannedRecordingFile | null> {
  if (Platform.OS !== 'android') return null;
  const startedMs = new Date(target.startedAt).getTime();
  if (isNaN(startedMs)) return null;
  const minTs = Math.max(0, startedMs - 6 * 3600 * 1000);
  const files = await scanAvailableDeviceRecordings(userId, minTs);
  if (files.length === 0) return null;
  const match = findBestRecordingForCall(target, files, new Set());
  return match?.file ?? null;
}

/** Find a matching local OEM recording file on the phone for immediate playback or upload. */
export async function findLocalRecordingForEnquiry(
  userId: number,
  enquiry: Pick<
    EnquiryCallItem,
    'id' | 'phone_number' | 'display_name' | 'caller_contact_name' | 'started_at' | 'ended_at' | 'duration_seconds'
  >
): Promise<ScannedRecordingFile | null> {
  return findLocalRecordingForCallWindow(userId, {
    callId: enquiry.id,
    phone: enquiry.phone_number,
    leadName: enquiry.display_name,
    cachedContactName: enquiry.caller_contact_name || undefined,
    startedAt: enquiry.started_at,
    endedAt: enquiry.ended_at || enquiry.started_at,
    durationSeconds: enquiry.duration_seconds || 0,
  });
}

/**
 * 3-step automated scanner:
 * 1. Scans Android CallLog for all recent incoming (RECEIVED) & missed/rejected (MISSED) calls.
 * 2. Sends batch to CRM so existing CRM Leads stay on existing Lead flow & new numbers become Enquiries.
 * 3. Auto-matches & uploads OEM call recordings for received enquiries lacking recordings.
 */
export async function syncDeviceEnquiryCalls(params: {
  userId: number;
  token: string;
  lookbackDays?: number;
  uploadRecordings?: boolean;
}): Promise<DeviceEnquirySyncResult> {
  if (Platform.OS !== 'android') {
    return {
      scannedCount: 0,
      newEnquiriesCount: 0,
      existingEnquiriesCount: 0,
      existingCrmLeadsCount: 0,
      recordingsUploadedCount: 0,
      permissionMissing: false,
      summary: null,
    };
  }

  if (syncInFlight) return syncInFlight;

  syncInFlight = (async (): Promise<DeviceEnquirySyncResult> => {
    try {
      if (!hasCallLogPermission()) {
        return {
          scannedCount: 0,
          newEnquiriesCount: 0,
          existingEnquiriesCount: 0,
          existingCrmLeadsCount: 0,
          recordingsUploadedCount: 0,
          permissionMissing: true,
          summary: null,
        };
      }

      const days = Math.max(1, Math.min(params.lookbackDays ?? 7, 30));
      const minDateMs = Date.now() - days * 24 * 3600 * 1000;
      const rawEntries = await scanAllRecentIncomingAndMissedCalls(minDateMs, 100);
      const allPayload = buildEnquiryScanPayload(rawEntries);

      // Delta filter: skip CallLog entries already acknowledged by this workspace (cuts redundant sync traffic ~85%)
      let seenIds = new Set<string>();
      try {
        const cachedRaw = await AsyncStorage.getItem(syncedEnquiryCacheKey(params.userId));
        if (cachedRaw) {
          const parsed = JSON.parse(cachedRaw);
          if (Array.isArray(parsed)) seenIds = new Set(parsed.map(String));
        }
      } catch {
        seenIds = new Set<string>();
      }

      const callsPayload = allPayload.filter((item) => {
        const key = item.device_call_log_id || `${item.phone_number}:${item.started_at}`;
        return !seenIds.has(key);
      });

      if (callsPayload.length === 0) {
        return {
          scannedCount: allPayload.length,
          newEnquiriesCount: 0,
          existingEnquiriesCount: 0,
          existingCrmLeadsCount: 0,
          recordingsUploadedCount: 0,
          permissionMissing: false,
          summary: null,
        };
      }

      const apiRes = await apiRequest<EnquirySyncApiResponse>('/calls/enquiries/sync/', {
        method: 'POST',
        token: params.token,
        body: { calls: callsPayload },
      });

      // Persist newly synced device call-log IDs (bounded FIFO)
      for (const item of callsPayload) {
        seenIds.add(item.device_call_log_id || `${item.phone_number}:${item.started_at}`);
      }
      const boundedSeen = Array.from(seenIds).slice(-MAX_SYNCED_ENQUIRY_CACHE);
      await AsyncStorage.setItem(syncedEnquiryCacheKey(params.userId), JSON.stringify(boundedSeen)).catch(() => {});

      publishEnquiryCounts(apiRes.summary);

      // Step 3a: Enqueue any existing CRM Lead inbound calls synced during this scan
      // so their OEM recordings are NEVER skipped (fixes missing recordings on existing CRM inbound leads!)
      let queuedCrmLeadCalls = 0;
      if (params.uploadRecordings !== false && Array.isArray(apiRes.existing_crm_synced)) {
        for (const sc of apiRes.existing_crm_synced) {
          if (sc.has_recording || !sc.phone_number) continue;
          if ((sc.duration_seconds || 0) <= 0) continue;
          await upsertRecordingSyncJob(params.userId, {
            callId: sc.id,
            phone: sc.phone_number,
            leadName: sc.lead_name || sc.phone_number,
            direction: 'INBOUND',
            startedAt: sc.started_at,
            endedAt: sc.ended_at || sc.started_at,
            durationSeconds: sc.duration_seconds || 0,
            sourceType: 'OEM_AUTO_SYNC',
          }).catch(() => {});
          queuedCrmLeadCalls += 1;
        }
      }

      // Step 3b: Auto-attach & upload OEM recordings for RECEIVED enquiries without audio yet
      let recordingsUploadedCount = 0;
      if (params.uploadRecordings !== false) {
        const allReceived = (apiRes.enquiries || []).filter(
          (item) => item.call_type === 'RECEIVED' && item.duration_seconds > 0
        );
        const candidatesNeedingAudio = allReceived.filter((item) => !item.has_recording).slice(0, 40);
        const siblingPool: MatchableCall[] = allReceived.map((item) => ({
          callId: item.id,
          phone: item.phone_number,
          leadName: item.display_name,
          cachedContactName: item.caller_contact_name || undefined,
          startedAt: item.started_at,
          endedAt: item.ended_at || item.started_at,
          durationSeconds: item.duration_seconds,
        }));

        if (candidatesNeedingAudio.length > 0) {
          const audioFiles = await scanAvailableDeviceRecordings(params.userId, minDateMs - 3600 * 1000);
          if (audioFiles.length > 0) {
            const usedFingerprints = new Set<string>();
            for (const enq of candidatesNeedingAudio) {
              const target: MatchableCall = {
                callId: enq.id,
                phone: enq.phone_number,
                leadName: enq.display_name,
                cachedContactName: enq.caller_contact_name || undefined,
                startedAt: enq.started_at,
                endedAt: enq.ended_at || enq.started_at,
                durationSeconds: enq.duration_seconds,
              };
              const best = findBestRecordingForCall(target, audioFiles, usedFingerprints, siblingPool);
              if (!best) continue;

              let stagedPath: string | null = null;
              try {
                const staged = await stageRecordingFile(best.file.uri, `enquiry_${enq.id}`);
                stagedPath = staged.localPath;
                const durSec =
                  typeof staged.durationMs === 'number' && staged.durationMs > 0
                    ? Math.max(1, Math.round(staged.durationMs / 1000))
                    : enq.duration_seconds;
                await uploadStagedEnquiryRecording({
                  enquiryId: enq.id,
                  localPath: staged.localPath,
                  durationSeconds: durSec,
                  token: params.token,
                  sourceType: 'OEM_AUTO_SYNC',
                  originalFilename: staged.originalName || best.file.name,
                });
                usedFingerprints.add(makeFileFingerprint(best.file));
                recordingsUploadedCount += 1;
              } catch (err) {
                console.warn(`ENQUIRY_SYNC: audio upload skipped for enquiry ${enq.id}:`, err);
              } finally {
                if (stagedPath) safeDeleteStagedRecording(stagedPath);
              }
            }
          }
        }
      }

      if (queuedCrmLeadCalls > 0) {
        void processPendingRecordingSync({
          userId: params.userId,
          token: params.token,
          manual: false,
          includeIncoming: false,
        }).catch(() => {});
      }

      return {
        scannedCount: callsPayload.length,
        newEnquiriesCount: apiRes.created_count || 0,
        existingEnquiriesCount: apiRes.existing_count || 0,
        existingCrmLeadsCount: apiRes.existing_crm_count || 0,
        recordingsUploadedCount,
        permissionMissing: false,
        summary: apiRes.summary || null,
      };
    } finally {
      syncInFlight = null;
    }
  })();

  return syncInFlight;
}
