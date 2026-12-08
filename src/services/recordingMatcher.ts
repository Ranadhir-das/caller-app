/**
 * Deterministic multi-brand Android OEM call recording filename & timing matcher.
 *
 * Supports real-world naming schemes from:
 * - Samsung One UI: "Call recording 9876543210_261125_112030.m4a", "Call recording Priya_261125_112030.m4a"
 * - Oppo / Realme / OnePlus (ODialer / ColorOS): "9876543210_20261125112030.amr", "Priya-2611251120.m4a"
 * - Xiaomi / Redmi / Poco (MIUI / HyperOS): "Priya(00919876543210)_20261125112030.mp3"
 * - Vivo / iQOO (FuntouchOS): "9876543210 20261125112030.m4a"
 * - Generic / Cube ACR / Custom folders: "phone_2026-11-25_11-20-30_9876543210.amr"
 */

export type RecordingCandidateFile = {
  uri: string;
  name: string;
  size: number;
  lastModified: number;
  mimeType: string;
  folderName?: string;
  durationMs?: number | null;
};

export type MatchableCall = {
  callId: number;
  phone: string;
  leadName?: string;
  cachedContactName?: string;
  startedAt: string;
  endedAt?: string;
  durationSeconds?: number;
};

export type RecordingMatchResult = {
  file: RecordingCandidateFile;
  fingerprint: string;
  score: number;
  reason: 'phone_match' | 'name_and_time' | 'time_and_duration';
};

export function makeFileFingerprint(file: Pick<RecordingCandidateFile, 'uri' | 'size' | 'lastModified'>): string {
  return `${file.uri}|${file.size}|${file.lastModified}`;
}

export function normalizeDigits(value?: string | null): string {
  if (!value) return '';
  return value.replace(/[^0-9]/g, '');
}

/** Extract digit runs of length >= 7 from a filename, excluding obvious date/time chunks when possible. */
export function extractPhoneDigitRuns(filename: string): string[] {
  const base = filename.replace(/\.[^.]+$/, '');
  // Match raw digit runs AND formatted phone numbers like "+91 98765 43210" or "98765-43210"
  const rawChunks = base.match(/\+?[0-9][0-9\s-]{6,18}[0-9]/g) || [];
  const plainRuns = base.match(/[0-9]{7,16}/g) || [];
  const results = new Set<string>();
  for (const chunk of [...rawChunks, ...plainRuns]) {
    const digits = normalizeDigits(chunk);
    if (digits.length >= 7 && digits.length <= 16) {
      results.add(digits);
    }
  }
  return Array.from(results);
}

/** Returns 100 for exact last-10 match, 80 for last-8 match, 0 otherwise. */
export function scorePhoneMatch(callPhone: string, filename: string): number {
  const target = normalizeDigits(callPhone);
  if (target.length < 7) return 0;
  const target10 = target.length >= 10 ? target.slice(-10) : target;
  const target8 = target.length >= 8 ? target.slice(-8) : target;

  const runs = extractPhoneDigitRuns(filename);
  let best = 0;
  for (const run of runs) {
    if (run.includes(target10) || (run.length >= 7 && target.endsWith(run))) {
      best = Math.max(best, 100);
      continue;
    }
    if (target8.length >= 8 && run.includes(target8)) {
      best = Math.max(best, 80);
    }
  }
  return best;
}

function normalizeNameTokens(name?: string | null): string[] {
  if (!name) return [];
  return name
    .toLowerCase()
    .replace(/[^a-z\s]/g, ' ')
    .split(/\s+/)
    .filter((token) => token.length >= 3 && token !== 'call' && token !== 'recording' && token !== 'student' && token !== 'unknown');
}

export function scoreLeadNameMatch(leadName: string | undefined, filename: string): number {
  const tokens = normalizeNameTokens(leadName);
  if (tokens.length === 0) return 0;
  const hay = filename.replace(/\.[^.]+$/, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ');
  let matched = 0;
  for (const token of tokens) {
    if (hay.includes(token)) matched += 1;
  }
  if (matched === 0) return 0;
  if (matched === tokens.length) return 55;
  return matched >= 1 && tokens[0].length >= 4 && hay.includes(tokens[0]) ? 40 : 0;
}

/** Best-effort parse of embedded local timestamp in OEM filenames (e.g. 20261125_112030 or 261125_112030). */
export function parseTimestampFromFilename(filename: string): number | null {
  const base = filename.replace(/\.[^.]+$/, '');
  // Pattern 1: YYYYMMDD[_-]?HHMMSS or YYYY-MM-DD[_- ]HH-MM-SS
  const full = base.match(/(20\d{2})[-_]?(\d{2})[-_]?(\d{2})[ _T-]?(\d{2})[-_:]?(\d{2})[-_:]?(\d{2})/);
  if (full) {
    const [, y, mo, d, h, mi, s] = full.map(Number);
    const dt = new Date(y, mo - 1, d, h, mi, s).getTime();
    if (!isNaN(dt) && mo >= 1 && mo <= 12 && d >= 1 && d <= 31 && h <= 23 && mi <= 59) return dt;
  }
  // Pattern 2: Samsung / ODialer YYMMDD_HHMMSS (e.g., 261125_112030)
  const shortSec = base.match(/(?:^|[^0-9])(\d{2})(\d{2})(\d{2})[_-](\d{2})(\d{2})(\d{2})(?:$|[^0-9])/);
  if (shortSec) {
    const [, yy, mo, d, h, mi, s] = shortSec.map(Number);
    const y = 2000 + yy;
    const dt = new Date(y, mo - 1, d, h, mi, s).getTime();
    if (!isNaN(dt) && mo >= 1 && mo <= 12 && d >= 1 && d <= 31 && h <= 23 && mi <= 59) return dt;
  }
  // Pattern 3: YYMMDDHHMM (e.g., 2611251120)
  const shortMin = base.match(/(?:^|[^0-9])(\d{2})(\d{2})(\d{2})[_-]?(\d{2})(\d{2})(?:$|[^0-9])/);
  if (shortMin) {
    const [, yy, mo, d, h, mi] = shortMin.map(Number);
    const y = 2000 + yy;
    const dt = new Date(y, mo - 1, d, h, mi, 0).getTime();
    if (!isNaN(dt) && mo >= 1 && mo <= 12 && d >= 1 && d <= 31 && h <= 23 && mi <= 59) return dt;
  }
  return null;
}

export function findBestRecordingForCall(
  call: MatchableCall,
  candidates: RecordingCandidateFile[],
  claimedFingerprints: Set<string>,
  otherCalls: MatchableCall[] = []
): RecordingMatchResult | null {
  const startMs = new Date(call.startedAt).getTime();
  if (isNaN(startMs)) return null;
  const callDurSec = Math.max(0, call.durationSeconds || 0);
  const endMs = call.endedAt ? new Date(call.endedAt).getTime() : startMs + callDurSec * 1000;
  const safeEndMs = isNaN(endMs) ? startMs + callDurSec * 1000 : Math.max(startMs, endMs);

  // Check if another call happened in close temporal proximity (within ±15s)
  const hasNearbySiblingCall = otherCalls.some((other) => {
    if (other.callId === call.callId) return false;
    const oStart = new Date(other.startedAt).getTime();
    if (isNaN(oStart)) return false;
    const oEnd = other.endedAt ? new Date(other.endedAt).getTime() : oStart + (other.durationSeconds || 0) * 1000;
    return oStart <= safeEndMs + 15_000 && oEnd >= startMs - 15_000;
  });

  const windowStart = startMs - 35_000;
  const windowEnd = safeEndMs + 180_000;
  // Exact 10-digit phone number matches get a wider ±10 min safety margin for delayed OEM file flushes (e.g. Poco/MIUI)
  const phoneWindowStart = startMs - 10 * 60_000;
  const phoneWindowEnd = safeEndMs + 10 * 60_000;

  let best: RecordingMatchResult | null = null;

  for (const file of candidates) {
    if (file.size < 1024) continue;
    const fingerprint = makeFileFingerprint(file);
    if (claimedFingerprints.has(fingerprint)) continue;

    // Effective timestamp: prefer file.lastModified (when OS finished writing),
    // but allow filename timestamp (often call start time!) to corroborate.
    const fileModMs = file.lastModified || 0;
    const nameTsMs = parseTimestampFromFilename(file.name);

    const phoneScore = scorePhoneMatch(call.phone, file.name);
    const modInWindow =
      phoneScore >= 80
        ? fileModMs >= phoneWindowStart && fileModMs <= phoneWindowEnd
        : fileModMs >= windowStart && fileModMs <= windowEnd;
    const nameInWindow =
      nameTsMs !== null &&
      (phoneScore >= 80
        ? nameTsMs >= phoneWindowStart && nameTsMs <= phoneWindowEnd
        : nameTsMs >= startMs - 120_000 && nameTsMs <= safeEndMs + 120_000);
    if (!modInWindow && !nameInWindow) continue;

    const nameScore =
      phoneScore === 0
        ? Math.max(
            scoreLeadNameMatch(call.leadName, file.name),
            scoreLeadNameMatch(call.cachedContactName, file.name)
          )
        : 0;

    // Distance from call end (OEM recorders finalize at call end) or call start (if filename time)
    const endDeltaMs = fileModMs > 0 ? Math.abs(fileModMs - safeEndMs) : Number.MAX_SAFE_INTEGER;
    const startDeltaMs = nameTsMs !== null ? Math.abs(nameTsMs - startMs) : Number.MAX_SAFE_INTEGER;
    const bestDeltaMs = Math.min(endDeltaMs, startDeltaMs);

    let timeScore = 0;
    if (bestDeltaMs <= 25_000) timeScore = 40;
    else if (bestDeltaMs <= 60_000) timeScore = 28;
    else if (bestDeltaMs <= 120_000) timeScore = 15;
    else if (bestDeltaMs <= 300_000) timeScore = 8;
    else timeScore = 5;

    let durationScore = 0;
    const fileDurSec = typeof file.durationMs === 'number' && file.durationMs > 0 ? file.durationMs / 1000 : null;
    if (fileDurSec !== null && callDurSec > 0) {
      const diff = Math.abs(fileDurSec - callDurSec);
      const tolerance = Math.max(12, callDurSec * 0.30);
      if (diff <= tolerance) {
        durationScore = 30;
      } else if (fileDurSec <= callDurSec + 15 && fileDurSec >= Math.max(2, callDurSec * 0.35)) {
        // OEM recorder often records talk time only (starts on answer, not ringing)
        durationScore = 18;
      } else if (diff > Math.max(45, callDurSec * 1.5)) {
        durationScore = -45;
      }
    }

    const totalScore = phoneScore + nameScore + timeScore + durationScore;

    let accepted = false;
    let reason: RecordingMatchResult['reason'] = 'time_and_duration';
    if (phoneScore >= 80 && totalScore >= 95) {
      accepted = true;
      reason = 'phone_match';
    } else if (nameScore >= 40 && totalScore >= 75) {
      accepted = true;
      reason = 'name_and_time';
    } else if (
      phoneScore === 0 &&
      nameScore === 0 &&
      !hasNearbySiblingCall &&
      durationScore >= 0 &&
      ((endDeltaMs <= 75_000 && totalScore >= 55) ||
        (endDeltaMs <= 20_000 && (fileDurSec === null || callDurSec === 0) && timeScore >= 40))
    ) {
      accepted = true;
      reason = 'time_and_duration';
    }

    if (accepted && (!best || totalScore > best.score)) {
      best = { file, fingerprint, score: totalScore, reason };
    }
  }

  return best;
}

/** Auto-ranks recent calls for a shared audio file (e.g. Google Phone "Share -> Vaani"). */
export function findBestCallForSharedAudio<T extends MatchableCall>(
  sharedFile: Pick<RecordingCandidateFile, 'name' | 'lastModified'>,
  calls: T[]
): { call: T; score: number } | null {
  let best: { call: T; score: number } | null = null;
  const fileTs = parseTimestampFromFilename(sharedFile.name) || sharedFile.lastModified || 0;

  for (const call of calls) {
    const phoneScore = scorePhoneMatch(call.phone, sharedFile.name);
    const nameScore = phoneScore === 0 ? scoreLeadNameMatch(call.leadName, sharedFile.name) : 0;
    let timeScore = 0;
    if (fileTs > 0) {
      const callEnd = new Date(call.endedAt || call.startedAt).getTime();
      if (!isNaN(callEnd)) {
        const diff = Math.abs(fileTs - callEnd);
        if (diff <= 120_000) timeScore = 40;
        else if (diff <= 600_000) timeScore = 25;
        else if (diff <= 3600_000) timeScore = 10;
      }
    }
    const total = phoneScore + nameScore + timeScore;
    if (total > 0 && (!best || total > best.score)) {
      best = { call, score: total };
    }
  }
  return best;
}
