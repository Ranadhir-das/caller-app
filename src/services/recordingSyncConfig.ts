import AsyncStorage from '@react-native-async-storage/async-storage';
import type { BrandFamily, DeviceRecordingProfile } from '../../modules/recording-sync/src';

export type RecordingSyncConfig = {
  folderUri: string | null;
  folderLabel: string;
  detectedFolderPath: string | null;
  autoSyncEnabled: boolean;
  wifiOnly: boolean;
  lastSyncAt: string | null;
  lastSyncSummary: string | null;
};

export const DEFAULT_RECORDING_SYNC_CONFIG: RecordingSyncConfig = {
  folderUri: null,
  folderLabel: '',
  detectedFolderPath: null,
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
  zeroExtraApp?: boolean;
};

export function buildBrandSetupGuide(profile: DeviceRecordingProfile | null): BrandSetupGuide {
  const family: BrandFamily = profile?.brandFamily || 'other';
  const deviceName = profile ? `${profile.brand || profile.manufacturer} ${profile.model}`.trim() : 'Android Device';

  if (family === 'samsung') {
    return {
      brandTitle: `${deviceName} (Samsung One UI)`,
      recommendedPath: 'Recordings/Call',
      zeroExtraApp: true,
      summary:
        'No extra app or folder selection needed! Just turn ON built-in Auto-Record once in Samsung Phone Settings and tap "Enable 1-Tap Auto-Sync" above.',
      steps: [
        'Tap "Open Phone Call Settings" below → Record calls → Turn ON "Auto record calls".',
        'Tap "Enable 1-Tap Auto-Sync" above and tap Allow — Vaani finds your recordings automatically.',
      ],
    };
  }

  if (family === 'xiaomi') {
    return {
      brandTitle: `${deviceName} (Xiaomi / Redmi / Poco)`,
      recommendedPath: 'MIUI/sound_recorder/call_rec',
      zeroExtraApp: true,
      summary:
        'No folder selection needed! Turn ON built-in Auto Call Recording in Phone Settings and tap "Enable 1-Tap Auto-Sync" above.',
      steps: [
        'Tap "Open Phone Call Settings" below → Call recording → Turn ON "Record calls automatically".',
        'Tap "Enable 1-Tap Auto-Sync" above and tap Allow — Vaani detects MIUI/HyperOS recordings automatically.',
      ],
    };
  }

  if (family === 'vivo') {
    return {
      brandTitle: `${deviceName} (Vivo / iQOO)`,
      recommendedPath: 'Record/Call',
      zeroExtraApp: true,
      summary:
        'No extra app or folder selection needed! Vivo includes a built-in dialer with automatic call recording.',
      steps: [
        'Open Phone Settings → Record Settings → Select "Record all calls automatically" (if using Google Dialer, enable Vivo Alternate Phone in Settings → Apps or dial *#*#556688#*#*).',
        'Tap "Enable 1-Tap Auto-Sync" above and tap Allow — Vaani finds Record/Call automatically.',
      ],
    };
  }

  if (family === 'oplus') {
    const usingGoogleDialer = profile?.defaultDialerPackage === 'com.google.android.dialer';
    const needsODialer = !profile?.hasODialer;
    const readyDialer = !needsODialer && !usingGoogleDialer;
    return {
      brandTitle: `${deviceName} (Realme / Oppo / OnePlus)`,
      recommendedPath: 'Music/Recordings/Call Recordings',
      zeroExtraApp: readyDialer,
      summary: readyDialer
        ? 'No folder selection needed! Your built-in ColorOS/Realme call recorder is ready — Vaani detects Music/Recordings/Call Recordings automatically.'
        : 'No folder selection needed! Google Phone hides recordings in private Android storage, so switching once to ColorOS’s free built-in ODialer unlocks silent 2-way auto-recording.',
      needsODialerInstall: needsODialer,
      needsDefaultDialerSwitch: usingGoogleDialer || (profile?.hasODialer && profile?.defaultDialerPackage !== 'com.oplus.dialer'),
      steps: readyDialer
        ? [
            'Ensure "Record all calls" is ON inside Phone → ⋮ Settings → Call recording.',
            'Tap "Enable 1-Tap Auto-Sync" above and tap Allow — recordings sync automatically after every call.',
          ]
        : [
            needsODialer
              ? 'One-time only: tap "Install Official ODialer" below (ColorOS built-in dialer) and set as Default Phone App.'
              : 'Tap "Default Phone Settings" below and set ODialer as Default Phone App.',
            'In ODialer → ⋮ Settings → Call recording → Turn ON "Record all calls". Vaani will auto-detect the folder with zero manual file picking.',
          ],
    };
  }

  return {
    brandTitle: `${deviceName} (Android)`,
    recommendedPath: 'Recordings/Call',
    zeroExtraApp: true,
    summary:
      'No folder selection needed! Turn ON automatic call recording in your Phone app and tap "Enable 1-Tap Auto-Sync" above.',
    steps: [
      'Tap "Open Phone Call Settings" below → Call Recording → Turn ON automatic recording.',
      'Tap "Enable 1-Tap Auto-Sync" above and tap Allow — Vaani auto-discovers your phone’s call recordings.',
    ],
  };
}
