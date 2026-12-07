import AsyncStorage from '@react-native-async-storage/async-storage';
import type { BrandFamily, DeviceRecordingProfile } from '../../modules/recording-sync/src';

export type RecordingSyncConfig = {
  folderUri: string | null;
  folderLabel: string;
  detectedFolderPath: string | null;
  autoSyncEnabled: boolean;
  wifiOnly: boolean;
  inAppFallbackRecorderEnabled: boolean;
  inAppFallbackSpeakerphone: boolean;
  lastSyncAt: string | null;
  lastSyncSummary: string | null;
};

export const DEFAULT_RECORDING_SYNC_CONFIG: RecordingSyncConfig = {
  folderUri: null,
  folderLabel: '',
  detectedFolderPath: null,
  autoSyncEnabled: true,
  wifiOnly: false, // Uploads automatically on BOTH mobile data and Wi-Fi by default
  inAppFallbackRecorderEnabled: false, // Opt-in fallback ONLY for phones where OEM/ODialer cannot save files
  inAppFallbackSpeakerphone: false,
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
  needsAllFilesAccess?: boolean;
  recommendFolderPicker?: boolean;
  oDialerIncompatible?: boolean;
  suggestThirdPartyRecorders?: boolean;
  suggestInAppFallback?: boolean;
  zeroExtraApp?: boolean;
};

export function buildBrandSetupGuide(profile: DeviceRecordingProfile | null): BrandSetupGuide {
  const family: BrandFamily = profile?.brandFamily || 'other';
  const deviceName = profile ? `${profile.brand || profile.manufacturer} ${profile.model}`.trim() : 'Android Device';
  const androidVer = profile?.androidVersion ? `Android ${profile.androidVersion}` : '';
  const hasAllFiles = Boolean(profile?.hasAllFilesAccess);

  if (family === 'samsung') {
    return {
      brandTitle: `${deviceName} (Samsung One UI)`,
      recommendedPath: 'Recordings/Call',
      zeroExtraApp: true,
      needsAllFilesAccess: !hasAllFiles,
      summary:
        'No extra app needed! Turn ON built-in Auto-Record once in Samsung Phone Settings and enable Auto-Sync above.',
      steps: [
        'Tap "Open Phone Call Settings" below → Record calls → Turn ON "Auto record calls".',
        'Enable "1-Tap Auto-Sync" above (and Grant All Files Access if Samsung saves outside MediaStore).',
      ],
    };
  }

  if (family === 'xiaomi') {
    const label = profile?.isPoco ? 'Poco (MIUI / HyperOS)' : 'Xiaomi / Redmi / Poco (MIUI / HyperOS)';
    return {
      brandTitle: `${deviceName} (${label})`,
      recommendedPath: 'MIUI/sound_recorder/call_rec',
      zeroExtraApp: true,
      needsAllFilesAccess: !hasAllFiles,
      recommendFolderPicker: !hasAllFiles,
      summary: hasAllFiles
        ? 'All Files Access is active! Vaani reads MIUI/sound_recorder/call_rec directly (even when hidden by .nomedia) — no other dialer needed.'
        : 'No extra dialer needed! Poco/Xiaomi hides MIUI/sound_recorder/call_rec with a .nomedia file so standard audio scans see 0 files. Grant "All Files Access" once below to fetch every recording automatically!',
      steps: [
        'Tap "Open Phone Call Settings" → Call recording → Turn ON "Record calls automatically".',
        'Tap "Grant All Files Access" below and switch ON "Allow access to manage all files" for Vaani (this bypasses Xiaomi’s hidden .nomedia lock!).',
        'Optional: If you prefer folder-only access, tap "Select MIUI/sound_recorder/call_rec Folder" below. Also set Vaani Battery to "No restrictions" in App Info.',
      ],
    };
  }

  if (family === 'vivo') {
    return {
      brandTitle: `${deviceName} (Vivo / iQOO)`,
      recommendedPath: 'Record/Call',
      zeroExtraApp: true,
      needsAllFilesAccess: !hasAllFiles,
      summary:
        'No extra app needed! Vivo includes a built-in dialer with automatic call recording in Record/Call.',
      steps: [
        'Open Phone Settings → Record Settings → Select "Record all calls automatically" (if using Google Dialer, enable Vivo Alternate Phone in Settings → Apps or dial *#*#556688#*#*).',
        'Enable "1-Tap Auto-Sync" above (and Grant All Files Access if files are hidden from MediaStore).',
      ],
    };
  }

  if (family === 'oplus') {
    const isOnePlus = Boolean(profile?.isOnePlus);
    const sdkInt = profile?.sdkInt || 0;
    const usingGoogleDialer = profile?.defaultDialerPackage === 'com.google.android.dialer';
    const hasAccessibleThirdParty = Boolean(profile?.hasCubeAcr || profile?.hasAcrPhone);
    const hasBuiltinOplusDialer = Boolean(profile?.hasODialer || profile?.hasOnePlusDialer);
    const oDialerIncompatible = Boolean(
      profile?.oDialerLikelyIncompatible || (isOnePlus && sdkInt >= 35 && !hasBuiltinOplusDialer)
    );

    if (oDialerIncompatible) {
      return {
        brandTitle: `${deviceName} (OnePlus ${androidVer || 'Android 15'})`,
        recommendedPath: hasAccessibleThirdParty ? 'CubeCallRecorder/All' : 'Music/Recordings/Call Recordings',
        zeroExtraApp: !hasAccessibleThirdParty,
        oDialerIncompatible: true,
        needsODialerInstall: false,
        needsAllFilesAccess: !hasAllFiles,
        suggestThirdPartyRecorders: true,
        suggestInAppFallback: true,
        summary: hasAccessibleThirdParty
          ? 'Play Store blocks ODialer on OnePlus Android 15, so Vaani will auto-sync directly from your installed call recorder (Cube ACR / ACR Phone) once All Files Access is granted!'
          : 'Google Play blocks ODialer on OnePlus Android 15 (OxygenOS 15), and Google Phone hides recordings in private app storage. Pick any of the 3 working options below:',
        steps: [
          'Option 1 (Fastest, zero extra apps — Google Phone): Enable Call Recording in Google Phone Settings, then after any call tap Share → Vaani. Vaani auto-matches the call in 1 tap!',
          'Option 2 (Hands-free auto-sync): Install Cube ACR or ACR Phone below + grant "All Files Access" in Vaani — recordings upload automatically in the background.',
          'Option 3 (Built-in Vaani Fallback): Turn ON "Built-In Vaani Fallback Recorder" below (best with speakerphone assist on Android 15) — no external dialer needed.',
        ],
      };
    }

    const needsODialer = !hasBuiltinOplusDialer;
    const readyDialer = !needsODialer && !usingGoogleDialer;
    return {
      brandTitle: `${deviceName} (Realme / Oppo / OnePlus)`,
      recommendedPath: 'Music/Recordings/Call Recordings',
      zeroExtraApp: readyDialer,
      needsAllFilesAccess: !hasAllFiles,
      summary: readyDialer
        ? 'Your ColorOS/OnePlus call recorder is ready — Vaani detects Music/Recordings/Call Recordings automatically.'
        : 'Google Phone hides recordings in private Android storage. Switch once to ODialer (if supported on your Android version) OR use Share → Vaani / Cube ACR / Built-In Fallback below.',
      needsODialerInstall: needsODialer,
      needsDefaultDialerSwitch:
        usingGoogleDialer || (profile?.hasODialer && profile?.defaultDialerPackage !== 'com.oplus.dialer'),
      suggestThirdPartyRecorders: usingGoogleDialer,
      suggestInAppFallback: usingGoogleDialer,
      steps: readyDialer
        ? [
            'Ensure "Record all calls" is ON inside Phone → ⋮ Settings → Call recording.',
            'Grant All Files Access / Audio access above — recordings sync automatically after every call.',
          ]
        : [
            needsODialer
              ? 'Try "Install Official ODialer" below and set as Default Phone App. (If Play Store says "not compatible", use Cube ACR / Share → Vaani / Built-In Fallback below!)'
              : 'Tap "Default Phone Settings" below and set ODialer as Default Phone App.',
            'In ODialer → ⋮ Settings → Call recording → Turn ON "Record all calls". Grant All Files Access above so Vaani syncs every call automatically.',
          ],
    };
  }

  return {
    brandTitle: `${deviceName} (${androidVer || 'Android'})`,
    recommendedPath: 'Recordings/Call',
    zeroExtraApp: true,
    needsAllFilesAccess: !hasAllFiles,
    suggestThirdPartyRecorders: profile?.defaultDialerPackage === 'com.google.android.dialer',
    suggestInAppFallback: profile?.defaultDialerPackage === 'com.google.android.dialer',
    summary:
      profile?.defaultDialerPackage === 'com.google.android.dialer'
        ? 'Your phone uses Google Phone, which keeps recordings inside private storage. Use Share → Vaani (auto-matches the call!), install Cube ACR / ACR Phone, or enable Built-In Vaani Fallback Recorder below.'
        : 'Turn ON automatic call recording in your Phone app and grant All Files Access / Audio permission above.',
    steps: [
      'Tap "Open Phone Call Settings" below → Call Recording → Turn ON automatic recording.',
      'Grant "All Files Access" (or 1-Tap Auto-Sync) above so Vaani scans every recording folder automatically.',
    ],
  };
}
