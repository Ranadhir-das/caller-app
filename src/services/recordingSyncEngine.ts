import { Platform } from 'react-native';
import CallstateModule from '../../modules/callstate/src/CallstateModule';
import {
  checkFolderAccess,
  hasAllFilesAccess,
  hasAudioReadPermission,
  hasCallLogPermission,
  isRecordingSyncNativeAvailable,
  requestAudioReadPermission,
  requestCallLogPermission,
  scanMediaStoreCallRecordings,
  scanRecordingFolder,
  stageRecordingFile,
  type ScannedRecordingFile,
} from '../../modules/recording-sync/src';
import { apiRequest } from './api';
import { syncIncomingCallsWithServer } from './incomingCallSync';
import { findBestRecordingForCall, makeFileFingerprint, type MatchableCall } from './recordingMatcher';
import {
  DEFAULT_RECORDING_SYNC_CONFIG,
  readRecordingSyncConfig,
  saveRecordingSyncConfig,
  type RecordingSyncConfig,
} from './recordingSyncConfig';
import {
  getClaimedFingerprints,
  listRecordingSyncJobs,
  patchRecordingSyncJob,
  upsertRecordingSyncJob,
  type RecordingSyncJob,
} from './recordingSyncQueue';
import { safeDeleteStagedRecording, uploadStagedRecordingFile } from './recordingUploads';

export type RecordingSyncSnapshot = {
  busy: boolean;
  progressText: string | null;
  audioPermissionGranted: boolean;
  allFilesAccessGranted: boolean;
  callLogPermissionGranted: boolean;
  syncReady: boolean;
  config: RecordingSyncConfig;
  jobs: RecordingSyncJob[];
  pendingCount: number;
  uploadedCount: number;
  unmatchedCount: number;
  errorCount: number;
};

type Listener = () => void;

const listeners = new Set<Listener>();
let snapshot: RecordingSyncSnapshot = {
  busy: false,
  progressText: null,
  audioPermissionGranted: false,
  allFilesAccessGranted: false,
  callLogPermissionGranted: false,
  syncReady: false,
  config: { ...DEFAULT_RECORDING_SYNC_CONFIG },
  jobs: [],
  pendingCount: 0,
  uploadedCount: 0,
  unmatchedCount: 0,
  errorCount: 0,
};

let activeRun: Promise<SyncSummary> | null = null;
const scheduledTimers: Array<ReturnType<typeof setTimeout>> = [];
let activeCallChecker: () => boolean = () => false;

export function registerCallFlowActivityChecker(fn: () => boolean) {
  activeCallChecker = fn;
}

function isCallBusyRightNow(): boolean {
  try {
    if (activeCallChecker()) return true;
  } catch {
    // ignore
  }
  if (Platform.OS === 'android') {
    try {
      const state = CallstateModule.getCurrentState();
      if (state === 'OFFHOOK' || state === 'RINGING') return true;
    } catch {
      // READ_PHONE_STATE not granted yet; safe to proceed
    }
  }
  return false;
}

function emit(patch: Partial<RecordingSyncSnapshot>) {
  snapshot = { ...snapshot, ...patch };
  listeners.forEach((fn) => {
    try {
      fn();
    } catch {
      // ignore listener errors
    }
  });
}

function summarizeJobs(jobs: RecordingSyncJob[]) {
  let pendingCount = 0;
  let uploadedCount = 0;
  let unmatchedCount = 0;
  let errorCount = 0;
  for (const job of jobs) {
    if (job.status === 'uploaded') uploadedCount += 1;
    else if (job.status === 'unmatched') unmatchedCount += 1;
    else if (job.status === 'error') {
      errorCount += 1;
      pendingCount += 1;
    } else {
      pendingCount += 1;
    }
  }
  return { pendingCount, uploadedCount, unmatchedCount, errorCount };
}

export function getRecordingSyncSnapshot(): RecordingSyncSnapshot {
  return snapshot;
}

export function subscribeRecordingSync(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export async function refreshRecordingSyncSnapshot(userId: number): Promise<RecordingSyncSnapshot> {
  const [config, jobs] = await Promise.all([
    readRecordingSyncConfig(userId),
    listRecordingSyncJobs(userId),
  ]);
  const audioPermissionGranted = isRecordingSyncNativeAvailable() && hasAudioReadPermission();
  const allFilesAccessGranted = isRecordingSyncNativeAvailable() && hasAllFilesAccess();
  const callLogPermissionGranted = isRecordingSyncNativeAvailable() && hasCallLogPermission();
  const syncReady = allFilesAccessGranted || audioPermissionGranted || Boolean(config.folderUri);
  emit({
    audioPermissionGranted,
    allFilesAccessGranted,
    callLogPermissionGranted,
    syncReady,
    config,
    jobs,
    ...summarizeJobs(jobs),
  });
  return snapshot;
}

/**
 * 1-tap zero-folder-selection activation:
 * 1) Requests Android READ_MEDIA_AUDIO (or READ_EXTERNAL_STORAGE on Android 10-12)
 * 2) Requests READ_CALL_LOG so incoming lead callbacks & their recordings auto-sync too
 * 3) Immediately auto-discovers the device's OEM recording path via MediaStore & enables Auto-Sync.
 */
export async function enableZeroFolderAutoSync(userId: number): Promise<{
  granted: boolean;
  callLogGranted: boolean;
  detectedFiles: ScannedRecordingFile[];
  detectedFolder: string | null;
}> {
  const granted = await requestAudioReadPermission();
  if (!granted) {
    await refreshRecordingSyncSnapshot(userId);
    return { granted: false, callLogGranted: hasCallLogPermission(), detectedFiles: [], detectedFolder: null };
  }
  // Gracefully request Call Log permission so incoming callbacks auto-sync accurately too
  const callLogGranted = await requestCallLogPermission().catch(() => false);
  const detectedFiles = await scanMediaStoreCallRecordings(Date.now() - 14 * 24 * 3600 * 1000, 30).catch(() => []);
  const detectedFolder = detectedFiles[0]?.folderName || null;
  await saveRecordingSyncConfig(userId, {
    autoSyncEnabled: true,
    ...(detectedFolder ? { detectedFolderPath: detectedFolder } : {}),
  });
  await refreshRecordingSyncSnapshot(userId);
  return { granted: true, callLogGranted, detectedFiles, detectedFolder };
}

export async function enableIncomingCallLogSync(userId: number): Promise<boolean> {
  const granted = await requestCallLogPermission().catch(() => false);
  await refreshRecordingSyncSnapshot(userId);
  return granted;
}

export function cancelScheduledSyncTimers() {
  while (scheduledTimers.length > 0) {
    const t = scheduledTimers.pop();
    if (t) clearTimeout(t);
  }
}

export type SyncSummary = {
  uploaded: number;
  alreadyUploaded: number;
  unmatched: number;
  failed: number;
  incomingSynced: number;
  skippedReason?: string;
};

/**
 * Fire-and-forget post-call hook called automatically when a new call saves.
 * NEVER blocks the dialer or CallOutcomeScreen; schedules non-blocking background sync probes.
 */
export async function enqueueCallForRecordingSync(params: {
  userId: number;
  token: string;
  callId: number;
  phone: string;
  leadName?: string;
  direction?: 'OUTBOUND' | 'INBOUND';
  startedAt: string;
  endedAt?: string;
  durationSeconds?: number;
}): Promise<void> {
  if (Platform.OS !== 'android' || !isRecordingSyncNativeAvailable()) return;
  const config = await readRecordingSyncConfig(params.userId);
  const canAutoScan = hasAllFilesAccess() || hasAudioReadPermission() || Boolean(config.folderUri);

  await upsertRecordingSyncJob(params.userId, {
    callId: params.callId,
    phone: params.phone,
    leadName: params.leadName,
    direction: params.direction || 'OUTBOUND',
    startedAt: params.startedAt,
    endedAt: params.endedAt,
    durationSeconds: params.durationSeconds,
    sourceType: 'OEM_AUTO_SYNC',
  });
  await refreshRecordingSyncSnapshot(params.userId);

  if (!config.autoSyncEnabled || !canAutoScan) return;

  // Non-blocking background probes at +3.5s, +12s, +40s so OEM recorders finish closing & indexing the file.
  const delays = [3500, 12000, 40000];
  for (const delayMs of delays) {
    const timer = setTimeout(() => {
      void processPendingRecordingSync({
        userId: params.userId,
        token: params.token,
        manual: false,
      }).catch((err) => console.warn('RECORDING_SYNC: background retry note:', err));
    }, delayMs);
    scheduledTimers.push(timer);
  }
}

/**
 * Schedules non-blocking background sync probes after an incoming phone call ends
 * so Android CallLog + OEM call recorder finish writing & indexing before matching/uploading.
 */
export function scheduleIncomingCallSync(params: {
  userId: number;
  token: string;
  onSynced?: () => void;
}): void {
  if (Platform.OS !== 'android' || !isRecordingSyncNativeAvailable()) return;
  const delays = [4000, 16000, 45000];
  for (const delayMs of delays) {
    const timer = setTimeout(() => {
      void processPendingRecordingSync({
        userId: params.userId,
        token: params.token,
        manual: false,
        includeIncoming: true,
      })
        .then((res) => {
          if (res.incomingSynced > 0 || res.uploaded > 0) {
            params.onSynced?.();
          }
        })
        .catch((err) => console.warn('INCOMING_SYNC: background probe note:', err));
    }, delayMs);
    scheduledTimers.push(timer);
  }
}

type ServerCallRecord = {
  id: number;
  lead: number | null;
  lead_name: string | null;
  lead_phone: string | null;
  phone_number: string;
  direction?: 'OUTBOUND' | 'INBOUND';
  duration_seconds: number;
  started_at: string;
  ended_at: string | null;
  has_recording?: boolean;
};

async function collectDeviceRecordingCandidates(
  config: RecordingSyncConfig,
  scanSinceMs: number
): Promise<{ files: ScannedRecordingFile[]; detectedFolder: string | null; accessWarning: string | null }> {
  const merged: ScannedRecordingFile[] = [];
  const seenKeys = new Set<string>();
  let detectedFolder: string | null = config.detectedFolderPath || null;
  let accessWarning: string | null = null;

  const pushUnique = (list: ScannedRecordingFile[]) => {
    for (const f of list) {
      // Deduplicate across MediaStore + SAF using filename + size + rounded timestamp
      const dedupeKey = `${f.name.toLowerCase()}|${f.size}|${Math.round((f.lastModified || 0) / 2000)}`;
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);
      merged.push(f);
      if (!detectedFolder && f.folderName) {
        detectedFolder = f.folderName;
      }
    }
  };

  // 1. Primary multi-layer path: Direct Storage (when All Files Access granted — bypasses .nomedia on Poco/MIUI!)
  //    + MediaStore.Audio.Media + MediaStore.Files
  const hasPerm = hasAllFilesAccess() || hasAudioReadPermission();
  if (hasPerm) {
    try {
      const mediaFiles = await scanMediaStoreCallRecordings(scanSinceMs, 160);
      pushUnique(mediaFiles);
    } catch (err) {
      console.warn('RECORDING_SYNC: MediaStore/direct scan warning:', err);
    }
  }

  // 2. Secondary optional path: Custom SAF folder if the caller manually selected one
  if (config.folderUri) {
    try {
      const access = await checkFolderAccess(config.folderUri);
      if (access.accessible) {
        const safFiles = await scanRecordingFolder(config.folderUri, scanSinceMs, 100, true);
        pushUnique(safFiles);
      } else if (!hasPerm) {
        accessWarning = access.reason || 'Recording folder access expired. Enable 1-Tap Auto-Sync or re-select folder.';
      }
    } catch (err) {
      if (!hasPerm) {
        accessWarning = err instanceof Error ? err.message : 'Unable to access selected folder.';
      }
    }
  } else if (!hasPerm) {
    accessWarning = 'Enable 1-Tap Auto-Sync (Allow audio access) to scan device call recordings automatically.';
  }

  merged.sort((a, b) => (b.lastModified || 0) - (a.lastModified || 0));
  return { files: merged, detectedFolder, accessWarning };
}

/**
 * Core background sync processor.
 * - Never runs while an active call is in progress (when manual=false).
 * - Automatically scans MediaStore (< 5ms, zero folder selection) + optional custom SAF folder.
 * - Matches each pending call deterministically, stages a private copy, uploads, confirms, cleans up.
 */
export async function processPendingRecordingSync(params: {
  userId: number;
  token: string;
  manual?: boolean;
  backfillFromServer?: boolean;
  includeIncoming?: boolean;
}): Promise<SyncSummary> {
  if (Platform.OS !== 'android' || !isRecordingSyncNativeAvailable()) {
    return {
      uploaded: 0,
      alreadyUploaded: 0,
      unmatched: 0,
      failed: 0,
      incomingSynced: 0,
      skippedReason: 'Android recording sync module unavailable',
    };
  }
  if (!params.manual && isCallBusyRightNow()) {
    return {
      uploaded: 0,
      alreadyUploaded: 0,
      unmatched: 0,
      failed: 0,
      incomingSynced: 0,
      skippedReason: 'Active call in progress',
    };
  }
  if (activeRun) {
    return activeRun;
  }

  const run = (async (): Promise<SyncSummary> => {
    const summary: SyncSummary = { uploaded: 0, alreadyUploaded: 0, unmatched: 0, failed: 0, incomingSynced: 0 };
    try {
      let config = await readRecordingSyncConfig(params.userId);
      if (!params.manual && !config.autoSyncEnabled) {
        summary.skippedReason = 'Auto-sync disabled';
        return summary;
      }

      emit({ busy: true, progressText: 'Scanning device call recordings...' });

      const audioPerm = hasAudioReadPermission();
      const allFilesPerm = hasAllFilesAccess();
      const callLogPerm = hasCallLogPermission();
      const hasAnyStoragePerm = allFilesPerm || audioPerm;

      // Pre-scan MediaStore once if we need filename-based incoming fallback (when CallLog permission isn't granted)
      let preScannedFiles: ScannedRecordingFile[] | null = null;
      const shouldCheckIncoming = params.manual || params.includeIncoming !== false;

      if (params.backfillFromServer) {
        try {
          emit({ progressText: 'Checking recent CRM calls...' });
          const recentServerCalls = await apiRequest<ServerCallRecord[]>('/calls/mine/?limit=100', {
            token: params.token,
          });
          const cutoffMs = Date.now() - 72 * 3600 * 1000;
          for (const sc of recentServerCalls) {
            const startedMs = new Date(sc.started_at).getTime();
            if (isNaN(startedMs) || startedMs < cutoffMs) continue;
            if (sc.has_recording) {
              await patchRecordingSyncJob(params.userId, sc.id, {
                status: 'uploaded',
                direction: sc.direction || 'OUTBOUND',
                lastError: undefined,
                uploadedAt: new Date().toISOString(),
              });
              continue;
            }
            const phone = sc.phone_number || sc.lead_phone || '';
            if (!phone) continue;
            await upsertRecordingSyncJob(params.userId, {
              callId: sc.id,
              phone,
              leadName: sc.lead_name || phone,
              direction: sc.direction || 'OUTBOUND',
              startedAt: sc.started_at,
              endedAt: sc.ended_at || sc.started_at,
              durationSeconds: sc.duration_seconds || 0,
              sourceType: 'OEM_AUTO_SYNC',
            });
          }
        } catch (err) {
          console.warn('RECORDING_SYNC: server backfill skipped:', err);
        }
      }

      // Discover & sync CRM-matched INCOMING callbacks (CallLog primary + MediaStore/direct filename fallback)
      if (shouldCheckIncoming && (callLogPerm || hasAnyStoragePerm || Boolean(config.folderUri))) {
        try {
          emit({ progressText: 'Checking incoming CRM callbacks...' });
          const currentJobs = await listRecordingSyncJobs(params.userId);
          const claimedSoFar = await getClaimedFingerprints(params.userId);
          if (!callLogPerm && (hasAnyStoragePerm || config.folderUri)) {
            const collected = await collectDeviceRecordingCandidates(config, Date.now() - 72 * 3600 * 1000);
            preScannedFiles = collected.files;
            if (collected.detectedFolder && collected.detectedFolder !== config.detectedFolderPath) {
              config = await saveRecordingSyncConfig(params.userId, {
                detectedFolderPath: collected.detectedFolder,
              });
            }
          }
          const incomingRes = await syncIncomingCallsWithServer({
            userId: params.userId,
            token: params.token,
            scannedFiles: preScannedFiles || undefined,
            knownCalls: currentJobs.map((j) => ({
              callId: j.callId,
              phone: j.phone,
              leadName: j.leadName,
              startedAt: j.startedAt,
              endedAt: j.endedAt,
              durationSeconds: j.durationSeconds,
            })),
            claimedFingerprints: claimedSoFar,
            forceRescan: Boolean(params.manual),
          });
          summary.incomingSynced = incomingRes.createdCount;
          for (const ic of incomingRes.syncedCalls) {
            if (ic.has_recording) {
              await patchRecordingSyncJob(params.userId, ic.id, {
                status: 'uploaded',
                direction: 'INBOUND',
                lastError: undefined,
                uploadedAt: new Date().toISOString(),
              });
              continue;
            }
            const phone = ic.phone_number || ic.lead_phone || '';
            if (!phone) continue;
            await upsertRecordingSyncJob(params.userId, {
              callId: ic.id,
              phone,
              leadName: ic.lead_name || phone,
              direction: 'INBOUND',
              startedAt: ic.started_at,
              endedAt: ic.ended_at || ic.started_at,
              durationSeconds: ic.duration_seconds || 0,
              sourceType: 'OEM_AUTO_SYNC',
            });
          }
        } catch (err) {
          console.warn('RECORDING_SYNC: incoming callback sync skipped:', err);
        }
      }

      const allJobs = await listRecordingSyncJobs(params.userId);
      const actionableJobs = allJobs.filter((j) => {
        if (j.status === 'uploaded') return false;
        if (params.manual) return true;
        if (j.status === 'unmatched') return false;
        if (j.nextAttemptAt && Date.now() < j.nextAttemptAt) return false;
        return true;
      });

      if (actionableJobs.length === 0) {
        if (params.manual) {
          config = await saveRecordingSyncConfig(params.userId, {
            lastSyncAt: new Date().toISOString(),
            lastSyncSummary:
              summary.incomingSynced > 0
                ? `${summary.incomingSynced} incoming callback(s) synced`
                : 'All calls are up to date.',
          });
        }
        emit({
          audioPermissionGranted: audioPerm,
          allFilesAccessGranted: allFilesPerm,
          callLogPermissionGranted: callLogPerm,
          syncReady: hasAnyStoragePerm || Boolean(config.folderUri),
          config,
          jobs: allJobs,
          ...summarizeJobs(allJobs),
        });
        return summary;
      }

      const needsScan = actionableJobs.some((j) => !j.stagedPath);
      let scannedFiles: ScannedRecordingFile[] = [];

      if (needsScan) {
        const earliestJobMs = actionableJobs.reduce((min, j) => {
          const ts = new Date(j.startedAt).getTime();
          return !isNaN(ts) && ts < min ? ts : min;
        }, Date.now() - 24 * 3600 * 1000);
        const scanSinceMs = Math.max(0, earliestJobMs - 10 * 60 * 1000);
        if (preScannedFiles && scanSinceMs >= Date.now() - 72 * 3600 * 1000) {
          scannedFiles = preScannedFiles;
        } else {
          const collected = await collectDeviceRecordingCandidates(config, scanSinceMs);
          scannedFiles = collected.files;
          if (collected.detectedFolder && collected.detectedFolder !== config.detectedFolderPath) {
            config = await saveRecordingSyncConfig(params.userId, {
              detectedFolderPath: collected.detectedFolder,
            });
          }
          if (collected.accessWarning && scannedFiles.length === 0 && !actionableJobs.some((j) => j.stagedPath)) {
            summary.skippedReason = collected.accessWarning;
            return summary;
          }
        }
      }

      const claimed = await getClaimedFingerprints(params.userId);
      const matchableAll: MatchableCall[] = allJobs.map((j) => ({
        callId: j.callId,
        phone: j.phone,
        leadName: j.leadName,
        startedAt: j.startedAt,
        endedAt: j.endedAt,
        durationSeconds: j.durationSeconds,
      }));

      let processedIndex = 0;
      for (const job of actionableJobs) {
        if (!params.manual && isCallBusyRightNow()) {
          summary.skippedReason = 'Paused for active call';
          break;
        }
        processedIndex += 1;
        emit({ progressText: `Syncing ${processedIndex} of ${actionableJobs.length}...` });

        let workingJob = job;

        if (!workingJob.stagedPath) {
          const match = findBestRecordingForCall(
            {
              callId: workingJob.callId,
              phone: workingJob.phone,
              leadName: workingJob.leadName,
              startedAt: workingJob.startedAt,
              endedAt: workingJob.endedAt,
              durationSeconds: workingJob.durationSeconds,
            },
            scannedFiles,
            claimed,
            matchableAll
          );

          if (!match) {
            const nextScans = (workingJob.scanAttempts || 0) + 1;
            const callAgeMs = Date.now() - new Date(workingJob.endedAt || workingJob.startedAt).getTime();
            const isUnmatched = params.manual || (nextScans >= 5 && callAgeMs > 3 * 60 * 1000);
            await patchRecordingSyncJob(params.userId, workingJob.callId, {
              status: isUnmatched ? 'unmatched' : 'waiting_file',
              scanAttempts: nextScans,
              nextAttemptAt: isUnmatched ? undefined : Date.now() + 20_000,
              lastError: isUnmatched
                ? 'No matching recording found on device yet. Ensure auto-record is ON in Phone Settings or attach manually.'
                : undefined,
            });
            summary.unmatched += 1;
            continue;
          }

          try {
            const staged = await stageRecordingFile(match.file.uri, `call_${workingJob.callId}`);
            claimed.add(match.fingerprint);
            claimed.add(`sha256:${staged.sha256}`);
            const probedSec =
              typeof staged.durationMs === 'number' && staged.durationMs > 0
                ? Math.max(1, Math.round(staged.durationMs / 1000))
                : typeof match.file.durationMs === 'number' && match.file.durationMs > 0
                ? Math.max(1, Math.round(match.file.durationMs / 1000))
                : workingJob.durationSeconds;

            const updated = await patchRecordingSyncJob(
              params.userId,
              workingJob.callId,
              {
                status: 'staged',
                matchedSourceUri: match.file.uri,
                matchedSourceFingerprint: match.fingerprint,
                originalFilename: staged.originalName || match.file.name,
                stagedPath: staged.localPath,
                stagedFileName: staged.fileName,
                stagedMimeType: staged.mimeType,
                stagedSize: staged.size,
                stagedSha256: staged.sha256,
                probedDurationSeconds: probedSec,
                lastError: undefined,
              },
              match.fingerprint
            );
            if (updated) workingJob = updated;
          } catch (stageErr) {
            await patchRecordingSyncJob(params.userId, workingJob.callId, {
              status: 'error',
              attempts: (workingJob.attempts || 0) + 1,
              nextAttemptAt: Date.now() + 30_000,
              lastError: stageErr instanceof Error ? stageErr.message : 'Failed to read audio file.',
            });
            summary.failed += 1;
            continue;
          }
        }

        if (!workingJob.stagedPath) continue;
        try {
          await patchRecordingSyncJob(params.userId, workingJob.callId, {
            status: 'uploading',
            attempts: (workingJob.attempts || 0) + 1,
            lastError: undefined,
          });
          emit({ progressText: `Uploading call #${workingJob.callId} (${processedIndex}/${actionableJobs.length})...` });

          const uploadRes = await uploadStagedRecordingFile({
            callId: workingJob.callId,
            localPath: workingJob.stagedPath,
            durationSeconds: workingJob.probedDurationSeconds || workingJob.durationSeconds || 0,
            token: params.token,
            sourceType: workingJob.sourceType || 'OEM_AUTO_SYNC',
            originalFilename: workingJob.originalFilename || workingJob.stagedFileName,
          });

          await patchRecordingSyncJob(
            params.userId,
            workingJob.callId,
            {
              status: 'uploaded',
              uploadedAt: new Date().toISOString(),
              lastError: undefined,
              stagedPath: undefined,
            },
            uploadRes.sourceSha256 ? `sha256:${uploadRes.sourceSha256}` : undefined
          );
          safeDeleteStagedRecording(workingJob.stagedPath);
          summary.uploaded += 1;
        } catch (uploadErr) {
          const msg = uploadErr instanceof Error ? uploadErr.message : 'Upload failed.';
          if (msg.includes('HTTP 409') && msg.toLowerCase().includes('already has')) {
            safeDeleteStagedRecording(workingJob.stagedPath);
            await patchRecordingSyncJob(params.userId, workingJob.callId, {
              status: 'uploaded',
              uploadedAt: new Date().toISOString(),
              stagedPath: undefined,
              lastError: undefined,
            });
            summary.alreadyUploaded += 1;
            continue;
          }
          const missingLocal = msg.toLowerCase().includes('missing or empty');
          const backoffMs = Math.min(5 * 60 * 1000, 15_000 * Math.max(1, workingJob.attempts + 1));
          await patchRecordingSyncJob(params.userId, workingJob.callId, {
            status: missingLocal ? 'waiting_file' : 'error',
            stagedPath: missingLocal ? undefined : workingJob.stagedPath,
            nextAttemptAt: Date.now() + backoffMs,
            lastError: msg,
          });
          summary.failed += 1;
        }
      }

      const finalJobs = await listRecordingSyncJobs(params.userId);
      const summaryParts: string[] = [];
      if (summary.incomingSynced > 0) summaryParts.push(`${summary.incomingSynced} incoming`);
      if (summary.uploaded > 0) summaryParts.push(`Synced ${summary.uploaded}`);
      if (summary.alreadyUploaded > 0) summaryParts.push(`${summary.alreadyUploaded} already synced`);
      if (summary.unmatched > 0) summaryParts.push(`${summary.unmatched} not found`);
      if (summary.failed > 0) summaryParts.push(`${summary.failed} failed`);
      const summaryText = summaryParts.length > 0 ? summaryParts.join(' • ') : 'Up to date';

      const updatedConfig = await saveRecordingSyncConfig(params.userId, {
        lastSyncAt: new Date().toISOString(),
        lastSyncSummary: summaryText,
      });
      emit({
        audioPermissionGranted: audioPerm,
        allFilesAccessGranted: allFilesPerm,
        callLogPermissionGranted: callLogPerm,
        syncReady: hasAnyStoragePerm || Boolean(updatedConfig.folderUri),
        config: updatedConfig,
        jobs: finalJobs,
        ...summarizeJobs(finalJobs),
      });
      return summary;
    } finally {
      emit({ busy: false, progressText: null });
    }
  })();

  activeRun = run;
  try {
    return await run;
  } finally {
    if (activeRun === run) activeRun = null;
  }
}

export async function syncAllRecordingsNow(params: {
  userId: number;
  token: string;
}): Promise<SyncSummary> {
  return processPendingRecordingSync({
    userId: params.userId,
    token: params.token,
    manual: true,
    backfillFromServer: true,
    includeIncoming: true,
  });
}

/** Manual 2-tap attach (or Share -> Vaani fallback) for any specific Call ID. */
export async function attachManualRecordingToCall(params: {
  userId: number;
  token: string;
  callId: number;
  phone: string;
  leadName?: string;
  startedAt: string;
  durationSeconds?: number;
  contentUri: string;
  displayName?: string;
  size?: number;
  lastModified?: number;
}): Promise<void> {
  emit({ busy: true, progressText: `Preparing audio for call #${params.callId}...` });
  try {
    await upsertRecordingSyncJob(params.userId, {
      callId: params.callId,
      phone: params.phone,
      leadName: params.leadName,
      startedAt: params.startedAt,
      durationSeconds: params.durationSeconds,
      sourceType: 'MANUAL_ATTACH',
    });

    const staged = await stageRecordingFile(params.contentUri, `manual_${params.callId}`);
    const fingerprint = makeFileFingerprint({
      uri: params.contentUri,
      size: params.size || staged.size,
      lastModified: params.lastModified || Date.now(),
    });
    const probedSec =
      typeof staged.durationMs === 'number' && staged.durationMs > 0
        ? Math.max(1, Math.round(staged.durationMs / 1000))
        : params.durationSeconds || 0;

    await patchRecordingSyncJob(
      params.userId,
      params.callId,
      {
        status: 'uploading',
        sourceType: 'MANUAL_ATTACH',
        matchedSourceUri: params.contentUri,
        matchedSourceFingerprint: fingerprint,
        originalFilename: params.displayName || staged.originalName,
        stagedPath: staged.localPath,
        stagedFileName: staged.fileName,
        stagedMimeType: staged.mimeType,
        stagedSize: staged.size,
        stagedSha256: staged.sha256,
        probedDurationSeconds: probedSec,
        lastError: undefined,
      },
      fingerprint
    );

    emit({ progressText: `Uploading recording for call #${params.callId}...` });
    const result = await uploadStagedRecordingFile({
      callId: params.callId,
      localPath: staged.localPath,
      durationSeconds: probedSec,
      token: params.token,
      sourceType: 'MANUAL_ATTACH',
      originalFilename: params.displayName || staged.originalName,
    });

    await patchRecordingSyncJob(
      params.userId,
      params.callId,
      {
        status: 'uploaded',
        uploadedAt: new Date().toISOString(),
        stagedPath: undefined,
        lastError: undefined,
      },
      result.sourceSha256 ? `sha256:${result.sourceSha256}` : undefined
    );
    safeDeleteStagedRecording(staged.localPath);
    await refreshRecordingSyncSnapshot(params.userId);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Manual attachment upload failed.';
    await patchRecordingSyncJob(params.userId, params.callId, {
      status: 'error',
      lastError: msg,
    });
    await refreshRecordingSyncSnapshot(params.userId);
    throw err;
  } finally {
    emit({ busy: false, progressText: null });
  }
}
