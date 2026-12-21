import { File } from 'expo-file-system';
import { fetch } from 'expo/fetch';
import { apiAuthHeaders, getApiBaseUrl } from './api';
import { patchCallDraft, readCallDraft, removeCallDraft } from './callDrafts';

const active = new Set<string>();

const ALLOWED_LOCAL_RECORDING_RE =
  /^\/data\/(?:user\/\d+|data)\/[^/]+\/no_backup\/call-recordings\/[^/]+\.(?:m4a|mp4|mp3|amr|awb|3gp|3gpp|aac|wav|ogg|oga|opus|webm)$/i;

export function localRecording(path: string) {
  // Only the recorder's private directory is eligible for upload or cleanup.
  const raw = path.replace(/^file:\/\//, '');
  if (!ALLOWED_LOCAL_RECORDING_RE.test(raw) || raw.includes('..')) {
    throw new Error('Unexpected recording path. The local file was kept.');
  }
  return new File(`file://${raw}`);
}

export type StagedUploadResult = {
  callId: number;
  fileSize: number;
  uploadedFileSize: number;
  sha256: string;
  sourceSha256?: string;
  durationSeconds: number;
  transcoded?: boolean;
};

/** Upload a staged private recording file for a saved Call ID, verifying server confirmation. */
export async function uploadStagedRecordingFile(params: {
  callId: number;
  localPath: string;
  durationSeconds: number;
  token: string;
  sourceType?: 'OEM_AUTO_SYNC' | 'MANUAL_ATTACH' | 'DEVICE_MIC';
  originalFilename?: string;
}): Promise<StagedUploadResult> {
  const file = localRecording(params.localPath);
  if (!file.exists || !file.size) {
    throw new Error('Staged recording file is missing or empty.');
  }
  const size = file.size;
  const body = new FormData();
  // Expo fetch accepts File/Blob parts, not React Native's legacy { uri } object.
  body.append('recording', file);
  body.append('duration_seconds', String(Math.max(0, Math.round(params.durationSeconds || 0))));
  if (params.sourceType) {
    body.append('source_type', params.sourceType);
  }
  if (params.originalFilename) {
    body.append('original_filename', params.originalFilename.slice(0, 255));
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 180000);
  try {
    console.log('RECORDING_UPLOAD: uploading staged file for call', params.callId);
    const response = await fetch(`${getApiBaseUrl()}/calls/${params.callId}/recording/`, {
      method: 'POST',
      headers: { ...apiAuthHeaders(params.token), Accept: 'application/json' },
      body,
      signal: controller.signal,
    });
    const result = await response.json().catch(() => null);
    if (!response.ok) {
      const detail = result?.detail || result?.recording?.[0] || result?.duration_seconds?.[0];
      throw new Error(
        `Recording upload failed (HTTP ${response.status}).${typeof detail === 'string' ? ` ${detail}` : ''}`
      );
    }
    const confirmedSize =
      typeof result?.uploaded_file_size === 'number' ? result.uploaded_file_size : result?.file_size;
    if (result?.call_id !== params.callId || confirmedSize !== size || !result?.sha256) {
      throw new Error('Upload confirmation did not match this recording. The file was kept.');
    }
    return {
      callId: result.call_id,
      fileSize: result.file_size,
      uploadedFileSize: confirmedSize,
      sha256: result.sha256,
      sourceSha256: result.source_sha256,
      durationSeconds: result.duration_seconds ?? params.durationSeconds,
      transcoded: Boolean(result.transcoded),
    };
  } finally {
    clearTimeout(timeout);
  }
}

/** Delete ONLY Vaani's temporary private staged copy after durable confirmation. */
export function safeDeleteStagedRecording(localPath?: string | null): void {
  if (!localPath) return;
  try {
    const file = localRecording(localPath);
    if (file.exists) file.delete();
  } catch (err) {
    console.warn('RECORDING_UPLOAD: staged cleanup skipped:', err);
  }
}

/** One explicit attempt; pending recordings are never automatically discarded. */
export async function uploadDraftRecording(userId: number, draftId: string, token: string) {
  const key = `${userId}:${draftId}`;
  if (active.has(key)) throw new Error('This recording is already uploading.');
  active.add(key);
  try {
    const draft = await readCallDraft(userId, draftId);
    if (!draft?.savedCallId || !draft.recordingPath) throw new Error('Saved call or recording path is unavailable.');
    const file = localRecording(draft.recordingPath);
    if (draft.recordingStatus !== 'uploaded') {
      await patchCallDraft(userId, draftId, {
        recordingStatus: 'pending',
        recordingAttempts: (draft.recordingAttempts || 0) + 1,
        recordingQueuedAt: draft.recordingQueuedAt || new Date().toISOString(),
        recordingError: undefined,
      });
      if (!file.exists || !file.size) throw new Error('Local recording is missing or empty. The saved call is unaffected.');
      const size = file.size;
      const body = new FormData();
      // Expo fetch accepts File/Blob parts, not React Native's legacy { uri } object.
      body.append('recording', file);
      body.append('duration_seconds', String(draft.durationSeconds || 0));
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 180000);
      try {
        console.log('RECORDING_UPLOAD: uploading for call', draft.savedCallId);
        const response = await fetch(`${getApiBaseUrl()}/calls/${draft.savedCallId}/recording/`, {
          method: 'POST',
          headers: { ...apiAuthHeaders(token), Accept: 'application/json' },
          body,
          signal: controller.signal,
        });
        const result = await response.json().catch(() => null);
        if (!response.ok) {
          const detail = result?.detail || result?.recording?.[0] || result?.duration_seconds?.[0];
          throw new Error(`Recording upload failed (HTTP ${response.status}).${typeof detail === 'string' ? ` ${detail}` : ''}`);
        }
        const confirmedSize =
          typeof result?.uploaded_file_size === 'number' ? result.uploaded_file_size : result?.file_size;
        if (result?.call_id !== draft.savedCallId || confirmedSize !== size || !result?.sha256) {
          throw new Error('Upload confirmation did not match this recording. The file was kept.');
        }
        // Persist the server confirmation before attempting local cleanup.
        await patchCallDraft(userId, draftId, { recordingStatus: 'uploaded', recordingError: undefined });
      } finally {
        clearTimeout(timeout);
      }
    }
    if (file.exists) file.delete();
    await removeCallDraft(userId, draftId);
    console.log('RECORDING_UPLOAD: confirmed and local file cleaned for call', draft.savedCallId);
  } catch (error) {
    await patchCallDraft(userId, draftId, {
      recordingError: error instanceof Error ? error.message : 'Upload failed.',
    }).catch(console.warn);
    throw error;
  } finally {
    active.delete(key);
  }
}
