import { Platform } from 'react-native';
import CallstateModule from '../../modules/callstate/src/CallstateModule';
import {
  checkFolderAccess,
  isRecordingSyncNativeAvailable,
  scanRecordingFolder,
  stageRecordingFile,
  type ScannedRecordingFile,
} from '../../modules/recording-sync/src';
import { apiRequest } from './api';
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
  emit({ config, jobs, ...summarizeJobs(jobs) });
  return snapshot;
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
  skippedReason?: string;
};

/**
 * Fire-and-forget post-call hook called immediately after POST /api/v1/calls/ succeeds.
 * NEVER blocks the dialer or CallOutcomeScreen; schedules non-blocking background sync attempts.
 */
export async function enqueueCallForRecordingSync(params: {
  userId: number;
  token: string;
  callId: number;
  phone: string;
  leadName?: string;
  startedAt: string;
  endedAt?: string;
  durationSeconds?: number;
}): Promise<void> {
  if (Platform.OS !== 'android' || !isRecordingSyncNativeAvailable()) return;
  const config = await readRecordingSyncConfig(params.userId);
  await upsertRecordingSyncJob(params.userId, {
    callId: params.callId,
    phone: params.phone,
    leadName: params.leadName,
    startedAt: params.startedAt,
    endedAt: params.endedAt,
    durationSeconds: params.durationSeconds,
    sourceType: 'OEM_AUTO_SYNC',
  });
  await refreshRecordingSyncSnapshot(params.userId);

  if (!config.autoSyncEnabled || !config.folderUri) return;

  // Schedule non-blocking background probes at +4s, +15s, +45s so OEM recorders finish closing the file.
  const delays = [4000, 15000, 45000];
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

type ServerCallRecord = {
  id: number;
  lead: number | null;
  lead_name: string | null;
  lead_phone: string | null;
  phone_number: string;
  duration_seconds: number;
  started_at: string;
  ended_at: string | null;
  has_recording?: boolean;
};

/**
 * Core background sync processor.
 * - Never runs while an active call is in progress (when manual=false).
 * - Scans the SAF recording folder on a background Kotlin I/O thread.
 * - Matches each pending call deterministically, stages a private copy, uploads, confirms, cleans up.
 */
export async function processPendingRecordingSync(params: {
  userId: number;
  token: string;
  manual?: boolean;
  backfillFromServer?: boolean;
}): Promise<SyncSummary> {
  if (Platform.OS !== 'android' || !isRecordingSyncNativeAvailable()) {
    return { uploaded: 0, alreadyUploaded: 0, unmatched: 0, failed: 0, skippedReason: 'Android recording sync module unavailable' };
  }
  if (!params.manual && isCallBusyRightNow()) {
    return { uploaded: 0, alreadyUploaded: 0, unmatched: 0, failed: 0, skippedReason: 'Active call in progress' };
  }
  if (activeRun) {
    return activeRun;
  }

  const run = (async (): Promise<SyncSummary> => {
    const summary: SyncSummary = { uploaded: 0, alreadyUploaded: 0, unmatched: 0, failed: 0 };
    try {
      const config = await readRecordingSyncConfig(params.userId);
      if (!params.manual && !config.autoSyncEnabled) {
        summary.skippedReason = 'Auto-sync disabled';
        return summary;
      }

      emit({ busy: true, progressText: 'Checking recording folder...' });

      // Optional manual backfill: pull recent calls from the last 72h missing a recording on CRM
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
              // Mark already-uploaded jobs cleanly
              await patchRecordingSyncJob(params.userId, sc.id, {
                status: 'uploaded',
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

      const allJobs = await listRecordingSyncJobs(params.userId);
      const actionableJobs = allJobs.filter((j) => {
        if (j.status === 'uploaded') return false;
        if (params.manual) return true;
        if (j.status === 'unmatched') return false;
        if (j.nextAttemptAt && Date.now() < j.nextAttemptAt) return false;
        return true;
      });

      if (actionableJobs.length === 0) {
        const updatedConfig = params.manual
          ? await saveRecordingSyncConfig(params.userId, {
              lastSyncAt: new Date().toISOString(),
              lastSyncSummary: 'All calls are up to date.',
            })
          : config;
        emit({ config: updatedConfig, jobs: allJobs, ...summarizeJobs(allJobs) });
        return summary;
      }

      // First upload any already-staged jobs even if folder isn't currently configured
      const needsFolderScan = actionableJobs.some((j) => !j.stagedPath);
      let scannedFiles: ScannedRecordingFile[] = [];

      if (needsFolderScan && config.folderUri) {
        const access = await checkFolderAccess(config.folderUri);
        if (!access.accessible) {
          summary.skippedReason = access.reason || 'Recording folder access expired. Re-select your folder.';
          emit({ progressText: null });
          return summary;
        }
        emit({ progressText: 'Scanning device call recordings...' });
        const earliestJobMs = actionableJobs.reduce((min, j) => {
          const ts = new Date(j.startedAt).getTime();
          return !isNaN(ts) && ts < min ? ts : min;
        }, Date.now() - 24 * 3600 * 1000);
        const scanSinceMs = Math.max(0, earliestJobMs - 10 * 60 * 1000);
        scannedFiles = await scanRecordingFolder(config.folderUri, scanSinceMs, 100, true);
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

        // Step A: If not staged yet, find best matching OEM file and stage a safe private copy
        if (!workingJob.stagedPath) {
          if (!config.folderUri) {
            summary.unmatched += 1;
            continue;
          }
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
            // After 5 scans and > 3 minutes post-call, mark as unmatched (manual Sync All or Attach still works anytime).
            const isUnmatched = params.manual || (nextScans >= 5 && callAgeMs > 3 * 60 * 1000);
            await patchRecordingSyncJob(params.userId, workingJob.callId, {
              status: isUnmatched ? 'unmatched' : 'waiting_file',
              scanAttempts: nextScans,
              nextAttemptAt: isUnmatched ? undefined : Date.now() + 20_000,
              lastError: isUnmatched
                ? 'No matching audio file found in the selected Call Recordings folder.'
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

        // Step B: Upload staged file to CRM & verify server confirmation before cleaning up staged copy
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

          // Persist server confirmation BEFORE deleting Vaani's staged copy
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
          // If server says HTTP 409 because call already has a recording, mark uploaded & clean up temp copy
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
          // If staged file disappeared, allow re-matching from folder on next run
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
      if (summary.uploaded > 0) summaryParts.push(`Synced ${summary.uploaded}`);
      if (summary.alreadyUploaded > 0) summaryParts.push(`${summary.alreadyUploaded} already synced`);
      if (summary.unmatched > 0) summaryParts.push(`${summary.unmatched} not found`);
      if (summary.failed > 0) summaryParts.push(`${summary.failed} failed`);
      const summaryText =
        summaryParts.length > 0 ? summaryParts.join(' • ') : 'Up to date';

      const updatedConfig = await saveRecordingSyncConfig(params.userId, {
        lastSyncAt: new Date().toISOString(),
        lastSyncSummary: summaryText,
      });
      emit({ config: updatedConfig, jobs: finalJobs, ...summarizeJobs(finalJobs) });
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
