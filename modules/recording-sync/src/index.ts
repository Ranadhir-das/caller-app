import { Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo-modules-core';

export type BrandFamily = 'samsung' | 'oplus' | 'xiaomi' | 'vivo' | 'other';

export type DeviceRecordingProfile = {
  manufacturer: string;
  brand: string;
  model: string;
  androidVersion: string;
  sdkInt: number;
  brandFamily: BrandFamily;
  defaultDialerPackage: string;
  hasOplusRecorder: boolean;
  hasODialer: boolean;
  hasSamsungDialer: boolean;
  hasGoogleDialer: boolean;
  hasMiuiRecorder: boolean;
  hasVivoDialer: boolean;
  suggestedRelativePaths: string[];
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

type RecordingSyncNative = {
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
  openDefaultDialerSettings(): Promise<boolean>;
  addListener?(eventName: 'onAudioShared', listener: (event: SharedAudioIntent) => void): { remove: () => void };
};

const nativeModule: RecordingSyncNative | null =
  Platform.OS === 'android' ? requireOptionalNativeModule<RecordingSyncNative>('RecordingSync') : null;

export function isRecordingSyncNativeAvailable(): boolean {
  return Platform.OS === 'android' && nativeModule !== null;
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
