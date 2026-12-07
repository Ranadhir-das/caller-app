import { PermissionsAndroid, Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo-modules-core';

export type BrandFamily = 'samsung' | 'oplus' | 'xiaomi' | 'vivo' | 'other';

export type DeviceRecordingProfile = {
  manufacturer: string;
  brand: string;
  model: string;
  androidVersion: string;
  sdkInt: number;
  brandFamily: BrandFamily;
  isOnePlus?: boolean;
  isPoco?: boolean;
  oDialerLikelyIncompatible?: boolean;
  defaultDialerPackage: string;
  hasOplusRecorder: boolean;
  hasODialer: boolean;
  hasOnePlusDialer?: boolean;
  hasSamsungDialer: boolean;
  hasGoogleDialer: boolean;
  hasMiuiRecorder: boolean;
  hasVivoDialer: boolean;
  hasCubeAcr?: boolean;
  hasAcrPhone?: boolean;
  hasTruecaller?: boolean;
  hasAudioPermission?: boolean;
  hasAllFilesAccess?: boolean;
  suggestedRelativePaths: string[];
};

export type FolderDiagnosticSummary = {
  path: string;
  exists: boolean;
  readable: boolean;
  hasNomedia: boolean;
  audioCount: number;
  latestFile?: string | null;
};

export type RecordingStorageDiagnostic = {
  hasAllFilesAccess: boolean;
  hasAudioPermission: boolean;
  hasCallLogPermission: boolean;
  mediaStoreAudioCount: number;
  mediaStoreFilesCount: number;
  directStorageCount: number;
  folderSummaries: FolderDiagnosticSummary[];
};

export type PickedFolderResult = {
  uri: string;
  displayName: string;
  accessible: boolean;
};

export type FolderAccessResult = {
  accessible: boolean;
  displayName?: string;
  reason?: string | null;
};

export type ScannedRecordingFile = {
  uri: string;
  name: string;
  size: number;
  lastModified: number;
  mimeType: string;
  folderName?: string;
  durationMs?: number | null;
};

export type StagedRecordingFile = {
  localPath: string;
  fileName: string;
  originalName: string;
  size: number;
  sha256: string;
  durationMs?: number | null;
  mimeType: string;
};

export type SharedAudioIntent = {
  uri: string;
  name: string;
  size: number;
  lastModified: number;
  mimeType: string;
};

export type DeviceIncomingCall = {
  callLogId: string;
  phoneNumber: string;
  cachedName?: string;
  startedAtMs: number;
  endedAtMs: number;
  durationSeconds: number;
};

export type DeviceIncomingOrMissedCall = DeviceIncomingCall & {
  callType: 'RECEIVED' | 'MISSED';
  rawType?: number;
};

export type AudioPlaybackState = {
  active: boolean;
  playing: boolean;
  completed: boolean;
  durationMs: number;
  positionMs: number;
  source?: string | null;
  error?: string | null;
};

type RecordingSyncNative = {
  hasAudioReadPermission(): boolean;
  hasCallLogPermission?(): boolean;
  hasAllFilesAccess?(): boolean;
  openAllFilesAccessSettings?(): Promise<boolean>;
  diagnoseRecordingStorage?(): Promise<RecordingStorageDiagnostic>;
  getRequiredAudioPermissionName(): string;
  scanMediaStoreCallRecordings(minModifiedMs: number, maxResults: number): Promise<ScannedRecordingFile[]>;
  scanRecentIncomingCalls?(minDateMs: number, maxResults: number): Promise<DeviceIncomingCall[]>;
  scanAllRecentIncomingAndMissedCalls?(
    minDateMs: number,
    maxResults: number
  ): Promise<DeviceIncomingOrMissedCall[]>;
  playAudio?(source: string, authHeader?: string | null): Promise<AudioPlaybackState>;
  pauseAudio?(): Promise<AudioPlaybackState>;
  resumeAudio?(): Promise<AudioPlaybackState>;
  seekAudio?(positionMs: number): Promise<AudioPlaybackState>;
  stopAudio?(): Promise<AudioPlaybackState>;
  getAudioPlaybackState?(): AudioPlaybackState;
  pickRecordingFolder(initialRelativePath?: string | null): Promise<PickedFolderResult | null>;
  pickAudioFile(): Promise<ScannedRecordingFile | null>;
  checkFolderAccess(treeUri: string): Promise<FolderAccessResult>;
  scanRecordingFolder(
    treeUri: string,
    minModifiedMs: number,
    maxResults: number,
    includeDurations: boolean
  ): Promise<ScannedRecordingFile[]>;
  stageRecordingFile(contentUri: string, targetBaseName?: string | null): Promise<StagedRecordingFile>;
  getDeviceRecordingProfile(): Promise<DeviceRecordingProfile>;
  getInitialSharedAudio(): Promise<SharedAudioIntent | null>;
  clearSharedAudio(): Promise<boolean>;
  openPlayStoreApp(packageName: string): Promise<boolean>;
  openCallRecordingSettings(): Promise<boolean>;
  openDefaultDialerSettings(): Promise<boolean>;
  addListener?(eventName: 'onAudioShared', listener: (event: SharedAudioIntent) => void): { remove: () => void };
};

const nativeModule: RecordingSyncNative | null =
  Platform.OS === 'android' ? requireOptionalNativeModule<RecordingSyncNative>('RecordingSync') : null;

export function isRecordingSyncNativeAvailable(): boolean {
  return Platform.OS === 'android' && nativeModule !== null;
}

export function hasAudioReadPermission(): boolean {
  if (!nativeModule || typeof nativeModule.hasAudioReadPermission !== 'function') return false;
  try {
    return nativeModule.hasAudioReadPermission();
  } catch {
    return false;
  }
}

export function hasCallLogPermission(): boolean {
  if (!nativeModule || typeof nativeModule.hasCallLogPermission !== 'function') return false;
  try {
    return nativeModule.hasCallLogPermission();
  } catch {
    return false;
  }
}

export function hasAllFilesAccess(): boolean {
  if (!nativeModule || typeof nativeModule.hasAllFilesAccess !== 'function') return false;
  try {
    return nativeModule.hasAllFilesAccess();
  } catch {
    return false;
  }
}

export async function openAllFilesAccessSettings(): Promise<boolean> {
  if (!nativeModule || typeof nativeModule.openAllFilesAccessSettings !== 'function') return false;
  return nativeModule.openAllFilesAccessSettings();
}

export async function diagnoseRecordingStorage(): Promise<RecordingStorageDiagnostic | null> {
  if (!nativeModule || typeof nativeModule.diagnoseRecordingStorage !== 'function') return null;
  return nativeModule.diagnoseRecordingStorage();
}

export async function requestCallLogPermission(): Promise<boolean> {
  if (Platform.OS !== 'android') return false;
  if (hasCallLogPermission()) return true;
  try {
    const res = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.READ_CALL_LOG, {
      title: 'Sync Incoming Callback Recordings',
      message:
        'Allow Vaani to detect when your CRM leads call you back so incoming call recordings sync automatically. Personal calls are ignored.',
      buttonPositive: 'Allow',
      buttonNegative: 'Not Now',
    });
    return res === PermissionsAndroid.RESULTS.GRANTED;
  } catch {
    return false;
  }
}

export async function scanRecentIncomingCalls(
  minDateMs: number,
  maxResults = 60
): Promise<DeviceIncomingCall[]> {
  if (!nativeModule || typeof nativeModule.scanRecentIncomingCalls !== 'function') return [];
  return nativeModule.scanRecentIncomingCalls(minDateMs, maxResults);
}

export async function scanAllRecentIncomingAndMissedCalls(
  minDateMs: number,
  maxResults = 100
): Promise<DeviceIncomingOrMissedCall[]> {
  if (!nativeModule || typeof nativeModule.scanAllRecentIncomingAndMissedCalls !== 'function') return [];
  return nativeModule.scanAllRecentIncomingAndMissedCalls(minDateMs, maxResults);
}

const EMPTY_PLAYBACK_STATE: AudioPlaybackState = {
  active: false,
  playing: false,
  completed: false,
  durationMs: 0,
  positionMs: 0,
  source: null,
  error: null,
};

export function isNativeAudioPlayerAvailable(): boolean {
  return Boolean(nativeModule && typeof nativeModule.playAudio === 'function');
}

export async function playNativeAudio(source: string, authHeader?: string | null): Promise<AudioPlaybackState> {
  if (!nativeModule || typeof nativeModule.playAudio !== 'function') {
    throw new Error('Audio playback requires the latest Android app build.');
  }
  return nativeModule.playAudio(source, authHeader ?? null);
}

export async function pauseNativeAudio(): Promise<AudioPlaybackState> {
  if (!nativeModule || typeof nativeModule.pauseAudio !== 'function') return EMPTY_PLAYBACK_STATE;
  return nativeModule.pauseAudio();
}

export async function resumeNativeAudio(): Promise<AudioPlaybackState> {
  if (!nativeModule || typeof nativeModule.resumeAudio !== 'function') return EMPTY_PLAYBACK_STATE;
  return nativeModule.resumeAudio();
}

export async function seekNativeAudio(positionMs: number): Promise<AudioPlaybackState> {
  if (!nativeModule || typeof nativeModule.seekAudio !== 'function') return EMPTY_PLAYBACK_STATE;
  return nativeModule.seekAudio(Math.max(0, Math.round(positionMs)));
}

export async function stopNativeAudio(): Promise<AudioPlaybackState> {
  if (!nativeModule || typeof nativeModule.stopAudio !== 'function') return EMPTY_PLAYBACK_STATE;
  return nativeModule.stopAudio();
}

export function getNativeAudioPlaybackState(): AudioPlaybackState {
  if (!nativeModule || typeof nativeModule.getAudioPlaybackState !== 'function') return EMPTY_PLAYBACK_STATE;
  try {
    return nativeModule.getAudioPlaybackState();
  } catch {
    return EMPTY_PLAYBACK_STATE;
  }
}

/** 1-tap standard Android audio permission (eliminates manual folder picking on all brands). */
export async function requestAudioReadPermission(): Promise<boolean> {
  if (Platform.OS !== 'android') return false;
  if (hasAudioReadPermission()) return true;
  const perm =
    nativeModule?.getRequiredAudioPermissionName?.() ||
    (Number(Platform.Version) >= 33
      ? 'android.permission.READ_MEDIA_AUDIO'
      : 'android.permission.READ_EXTERNAL_STORAGE');
  try {
    const res = await PermissionsAndroid.request(perm as Parameters<typeof PermissionsAndroid.request>[0], {
      title: 'Enable Auto Call Recording Sync',
      message:
        'Allow Vaani to automatically find and sync your phone’s call recordings to CRM — no manual folder selection needed.',
      buttonPositive: 'Allow',
      buttonNegative: 'Cancel',
    });
    return res === PermissionsAndroid.RESULTS.GRANTED;
  } catch {
    return false;
  }
}

export async function scanMediaStoreCallRecordings(
  minModifiedMs: number,
  maxResults = 80
): Promise<ScannedRecordingFile[]> {
  if (!nativeModule || typeof nativeModule.scanMediaStoreCallRecordings !== 'function') return [];
  return nativeModule.scanMediaStoreCallRecordings(minModifiedMs, maxResults);
}

export async function pickRecordingFolder(initialRelativePath?: string | null): Promise<PickedFolderResult | null> {
  if (!nativeModule) return null;
  return nativeModule.pickRecordingFolder(initialRelativePath ?? null);
}

export async function pickAudioFile(): Promise<ScannedRecordingFile | null> {
  if (!nativeModule) return null;
  return nativeModule.pickAudioFile();
}

export async function checkFolderAccess(treeUri: string): Promise<FolderAccessResult> {
  if (!nativeModule) return { accessible: false, reason: 'Available on Android only.' };
  return nativeModule.checkFolderAccess(treeUri);
}

export async function scanRecordingFolder(
  treeUri: string,
  minModifiedMs: number,
  maxResults = 60,
  includeDurations = true
): Promise<ScannedRecordingFile[]> {
  if (!nativeModule) return [];
  return nativeModule.scanRecordingFolder(treeUri, minModifiedMs, maxResults, includeDurations);
}

export async function stageRecordingFile(
  contentUri: string,
  targetBaseName?: string | null
): Promise<StagedRecordingFile> {
  if (!nativeModule) throw new Error('Recording sync requires the updated Android app build.');
  return nativeModule.stageRecordingFile(contentUri, targetBaseName ?? null);
}

export async function getDeviceRecordingProfile(): Promise<DeviceRecordingProfile | null> {
  if (!nativeModule) return null;
  return nativeModule.getDeviceRecordingProfile();
}

export async function getInitialSharedAudio(): Promise<SharedAudioIntent | null> {
  if (!nativeModule) return null;
  return nativeModule.getInitialSharedAudio();
}

export async function clearSharedAudio(): Promise<void> {
  if (!nativeModule) return;
  await nativeModule.clearSharedAudio();
}

export async function openPlayStoreApp(packageName: string): Promise<void> {
  if (!nativeModule) return;
  await nativeModule.openPlayStoreApp(packageName);
}

export async function openCallRecordingSettings(): Promise<void> {
  if (!nativeModule || typeof nativeModule.openCallRecordingSettings !== 'function') return;
  await nativeModule.openCallRecordingSettings();
}

export async function openDefaultDialerSettings(): Promise<void> {
  if (!nativeModule) return;
  await nativeModule.openDefaultDialerSettings();
}

export function addSharedAudioListener(listener: (event: SharedAudioIntent) => void): { remove: () => void } {
  if (!nativeModule || typeof nativeModule.addListener !== 'function') {
    return { remove: () => {} };
  }
  return nativeModule.addListener('onAudioShared', listener);
}
