import AsyncStorage from '@react-native-async-storage/async-storage';
import type { BrandFamily, DeviceRecordingProfile } from '../../modules/recording-sync/src';

export type RecordingSyncConfig = {
  folderUri: string | null;
  folderLabel: string;
  autoSyncEnabled: boolean;
  wifiOnly: boolean;
  lastSyncAt: string | null;
  lastSyncSummary: string | null;
};

export const DEFAULT_RECORDING_SYNC_CONFIG: RecordingSyncConfig = {
  folderUri: null,
  folderLabel: '',
  autoSyncEnabled: true,
  wifiOnly: false, // Uploads automatically on BOTH mobile data and Wi-Fi by default
  lastSyncAt: null,
  lastSyncSummary: null,
};

const configKey = (userId: number) => `@recording-sync-config:v1:${userId}`;

export async function readRecordingSyncConfig(userId: number): Promise<RecordingSyncConfig> {
  try {
    const raw = await AsyncStorage.getItem(configKey(userId));
    if (!raw) return { ...DEFAULT_RECORDING_SYNC_CONFIG };
    const parsed = JSON.parse(raw) as Partial<RecordingSyncConfig>;
    return {
      ...DEFAULT_RECORDING_SYNC_CONFIG,
      ...parsed,
    };
  } catch {
    return { ...DEFAULT_RECORDING_SYNC_CONFIG };
  }
}

export async function saveRecordingSyncConfig(
  userId: number,
  patch: Partial<RecordingSyncConfig>
): Promise<RecordingSyncConfig> {
  const current = await readRecordingSyncConfig(userId);
  const next: RecordingSyncConfig = { ...current, ...patch };
  await AsyncStorage.setItem(configKey(userId), JSON.stringify(next));
  return next;
}

export type BrandSetupGuide = {
  brandTitle: string;
  recommendedPath: string;
  summary: string;
  steps: string[];
  needsODialerInstall?: boolean;
  needsDefaultDialerSwitch?: boolean;
};

export function buildBrandSetupGuide(profile: DeviceRecordingProfile | null): BrandSetupGuide {
  const family: BrandFamily = profile?.brandFamily || 'other';
  const deviceName = profile ? `${profile.brand || profile.manufacturer} ${profile.model}`.trim() : 'Android Device';

  if (family === 'oplus') {
    const usingGoogleDialer = profile?.defaultDialerPackage === 'com.google.android.dialer';
    const needsODialer = !profile?.hasODialer;
    return {
      brandTitle: `${deviceName} (Realme / Oppo / OnePlus)`,
      recommendedPath: 'Music/Recordings/Call Recordings',
      summary:
        'Your device already includes built-in ColorOS/Realme system call recording. Using official ODialer records both voices clearly with zero lag and saves directly to shared storage.',
      needsODialerInstall: needsODialer,
      needsDefaultDialerSwitch: usingGoogleDialer || profile?.defaultDialerPackage !== 'com.oplus.dialer',
      steps: [
        needsODialer
          ? 'Install official "ODialer" (by ColorOS) free from Google Play Store.'
          : 'ODialer is installed — open Default Phone App settings and set ODialer as default.',
        'Open ODialer → ⋮ Settings → Call recording → Turn ON "Record all calls".',
        'Tap "Select Recording Folder" below and pick Music → Recordings → Call Recordings (or Music → Recordings).',
      ],
    };
  }

  if (family === 'samsung') {
    return {
      brandTitle: `${deviceName} (Samsung One UI)`,
      recommendedPath: 'Recordings/Call',
      summary:
        'Samsung One UI has native two-way auto-recording built directly into the Samsung Phone app.',
      steps: [
        'Open Samsung Phone app → ⋮ (top right) → Settings → Record calls.',
        'Turn ON "Auto record calls" (choose All calls).',
        'Tap "Select Recording Folder" below and pick Recordings → Call (or Recordings).',
      ],
    };
  }

  if (family === 'xiaomi') {
    return {
      brandTitle: `${deviceName} (Xiaomi / Redmi / Poco)`,
      recommendedPath: 'MIUI/sound_recorder/call_rec',
      summary:
        'Xiaomi/Redmi/Poco devices save call recordings to MIUI/sound_recorder/call_rec when MIUI Dialer is active.',
      steps: [
        'Open Phone app → Settings → Call recording → Turn ON "Record calls automatically" (All numbers).',
        'Tap "Select Recording Folder" below and pick MIUI → sound_recorder → call_rec (or Recordings → Call).',
        'If your phone only has Google Dialer, use Share → Vaani or Attach File after important calls.',
      ],
    };
  }

  if (family === 'vivo') {
    return {
      brandTitle: `${deviceName} (Vivo / iQOO)`,
      recommendedPath: 'Record/Call',
      summary:
        'Vivo / iQOO devices include a built-in native Vivo Dialer with automatic two-way recording.',
      steps: [
        'If using Google Dialer, enable Vivo Phone app in Settings → Apps → Enable alternate phone & contacts (or dial *#*#556688#*#*).',
        'Open Vivo Phone → ⋮ Settings → Record Settings → Select "Record all calls automatically".',
        'Tap "Select Recording Folder" below and pick Record → Call.',
      ],
    };
  }

  return {
    brandTitle: `${deviceName} (Android)`,
    recommendedPath: 'Recordings/Call',
    summary:
      'Enable automatic call recording in your Phone app (or preferred OEM recorder) and grant Vaani read access to its recordings folder.',
    steps: [
      'Open your Phone app → Settings → Call Recording → Enable automatic recording for all calls.',
      'Make one quick test call so Android creates your Call Recordings folder.',
      'Tap "Select Recording Folder" below and choose the folder where your phone saves call audio.',
    ],
  };
}
