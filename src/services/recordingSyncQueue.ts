import AsyncStorage from '@react-native-async-storage/async-storage';
import { getApiBaseUrl } from './api';

export type RecordingSyncStatus =
  | 'waiting_file'
  | 'staged'
  | 'uploading'
  | 'uploaded'
  | 'unmatched'
  | 'error';

export type RecordingSyncJob = {
  callId: number;
  userId: number;
  phone: string;
  leadName: string;
  direction?: 'OUTBOUND' | 'INBOUND';
  startedAt: string;
  endedAt: string;
  durationSeconds: number;
  status: RecordingSyncStatus;
  attempts: number;
  scanAttempts: number;
  createdAt: string;
  updatedAt: string;
  nextAttemptAt?: number;
  sourceType?: 'OEM_AUTO_SYNC' | 'MANUAL_ATTACH';
  matchedSourceUri?: string;
  matchedSourceFingerprint?: string;
  originalFilename?: string;
  stagedPath?: string;
  stagedFileName?: string;
  stagedMimeType?: string;
  stagedSize?: number;
  stagedSha256?: string;
  probedDurationSeconds?: number;
  lastError?: string;
  uploadedAt?: string;
};

type QueueStore = {
  jobs: RecordingSyncJob[];
  claimedFingerprints: string[];
};

const MAX_RECENT_JOBS = 120;
const MAX_CLAIMED_FINGERPRINTS = 500;

const queueKey = (userId: number) =>
  `@recording-sync-queue:v1:${encodeURIComponent(getApiBaseUrl())}:${userId}`;

let queueWrites: Promise<unknown> = Promise.resolve();
function serializeQueue<T>(action: () => Promise<T>): Promise<T> {
  const next = queueWrites.then(action, action);
  queueWrites = next.catch(() => {});
  return next;
}

async function readStoreRaw(userId: number): Promise<QueueStore> {
  try {
    const raw = await AsyncStorage.getItem(queueKey(userId));
    if (!raw) return { jobs: [], claimedFingerprints: [] };
    const parsed = JSON.parse(raw) as Partial<QueueStore>;
    return {
      jobs: Array.isArray(parsed.jobs) ? parsed.jobs : [],
      claimedFingerprints: Array.isArray(parsed.claimedFingerprints) ? parsed.claimedFingerprints : [],
    };
  } catch {
    return { jobs: [], claimedFingerprints: [] };
  }
}

async function writeStoreRaw(userId: number, store: QueueStore): Promise<void> {
  // Prune oldest uploaded/unmatched jobs beyond MAX_RECENT_JOBS while ALWAYS retaining pending/staged/error jobs.
  const activeJobs = store.jobs.filter(
    (j) => j.status === 'waiting_file' || j.status === 'staged' || j.status === 'uploading' || j.status === 'error'
  );
  const completedJobs = store.jobs
    .filter((j) => j.status === 'uploaded' || j.status === 'unmatched')
    .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''))
    .slice(0, Math.max(20, MAX_RECENT_JOBS - activeJobs.length));

  const trimmed: QueueStore = {
    jobs: [...activeJobs, ...completedJobs].sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || '')),
    claimedFingerprints: store.claimedFingerprints.slice(-MAX_CLAIMED_FINGERPRINTS),
  };
  await AsyncStorage.setItem(queueKey(userId), JSON.stringify(trimmed));
}

export async function listRecordingSyncJobs(userId: number): Promise<RecordingSyncJob[]> {
  await queueWrites;
  const store = await readStoreRaw(userId);
  return store.jobs;
}

export async function getClaimedFingerprints(userId: number): Promise<Set<string>> {
  await queueWrites;
  const store = await readStoreRaw(userId);
  return new Set(store.claimedFingerprints);
}

export function upsertRecordingSyncJob(
  userId: number,
  jobInput: {
    callId: number;
    phone: string;
    leadName?: string;
    direction?: 'OUTBOUND' | 'INBOUND';
    startedAt: string;
    endedAt?: string;
    durationSeconds?: number;
    sourceType?: 'OEM_AUTO_SYNC' | 'MANUAL_ATTACH';
  }
): Promise<RecordingSyncJob> {
  return serializeQueue(async () => {
    const store = await readStoreRaw(userId);
    const nowIso = new Date().toISOString();
    const idx = store.jobs.findIndex((j) => j.callId === jobInput.callId);
    if (idx >= 0) {
      const existing = store.jobs[idx];
      if (existing.status === 'uploaded') {
        return existing;
      }
      const updated: RecordingSyncJob = {
        ...existing,
        phone: jobInput.phone || existing.phone,
        leadName: jobInput.leadName || existing.leadName,
        direction: jobInput.direction || existing.direction || 'OUTBOUND',
        startedAt: jobInput.startedAt || existing.startedAt,
        endedAt: jobInput.endedAt || existing.endedAt,
        durationSeconds: jobInput.durationSeconds ?? existing.durationSeconds,
        sourceType: jobInput.sourceType || existing.sourceType,
        updatedAt: nowIso,
      };
      store.jobs[idx] = updated;
      await writeStoreRaw(userId, store);
      return updated;
    }

    const created: RecordingSyncJob = {
      callId: jobInput.callId,
      userId,
      phone: jobInput.phone,
      leadName: jobInput.leadName || jobInput.phone,
      direction: jobInput.direction || 'OUTBOUND',
      startedAt: jobInput.startedAt,
      endedAt: jobInput.endedAt || nowIso,
      durationSeconds: Math.max(0, jobInput.durationSeconds || 0),
      status: 'waiting_file',
      attempts: 0,
      scanAttempts: 0,
      sourceType: jobInput.sourceType || 'OEM_AUTO_SYNC',
      createdAt: nowIso,
      updatedAt: nowIso,
      nextAttemptAt: Date.now() + 3000,
    };
    store.jobs.unshift(created);
    await writeStoreRaw(userId, store);
    return created;
  });
}

export function patchRecordingSyncJob(
  userId: number,
  callId: number,
  patch: Partial<RecordingSyncJob>,
  claimFingerprint?: string
): Promise<RecordingSyncJob | null> {
  return serializeQueue(async () => {
    const store = await readStoreRaw(userId);
    const idx = store.jobs.findIndex((j) => j.callId === callId);
    if (idx < 0) return null;
    const updated: RecordingSyncJob = {
      ...store.jobs[idx],
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    store.jobs[idx] = updated;
    if (claimFingerprint && !store.claimedFingerprints.includes(claimFingerprint)) {
      store.claimedFingerprints.push(claimFingerprint);
    }
    await writeStoreRaw(userId, store);
    return updated;
  });
}

export function removeRecordingSyncJob(userId: number, callId: number): Promise<void> {
  return serializeQueue(async () => {
    const store = await readStoreRaw(userId);
    store.jobs = store.jobs.filter((j) => j.callId !== callId);
    await writeStoreRaw(userId, store);
  });
}
