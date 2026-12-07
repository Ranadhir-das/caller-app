import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  AppState,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AnimatedBackButton } from '@/components/AnimatedBackButton';
import { useAppStyles, useAppTheme, type AppColors } from '@/context/AppThemeContext';
import { useAuth } from '@/context/AuthContext';
import { useLeads } from '@/context/LeadContext';
import {
  checkFolderAccess,
  clearSharedAudio,
  diagnoseRecordingStorage,
  getDeviceRecordingProfile,
  getInitialSharedAudio,
  hasAllFilesAccess,
  hasAudioReadPermission,
  isRecordingSyncNativeAvailable,
  openAllFilesAccessSettings,
  openCallRecordingSettings,
  openDefaultDialerSettings,
  openPlayStoreApp,
  pickAudioFile,
  pickRecordingFolder,
  scanMediaStoreCallRecordings,
  scanRecordingFolder,
  type DeviceRecordingProfile,
  type RecordingStorageDiagnostic,
  type ScannedRecordingFile,
  type SharedAudioIntent,
} from '../../modules/recording-sync/src';
import { findBestCallForSharedAudio } from '@/services/recordingMatcher';
import {
  buildBrandSetupGuide,
  saveRecordingSyncConfig,
} from '@/services/recordingSyncConfig';
import {
  attachManualRecordingToCall,
  enableIncomingCallLogSync,
  enableZeroFolderAutoSync,
  getRecordingSyncSnapshot,
  refreshRecordingSyncSnapshot,
  subscribeRecordingSync,
  syncAllRecordingsNow,
  type RecordingSyncSnapshot,
} from '@/services/recordingSyncEngine';
import type { RecordingSyncJob } from '@/services/recordingSyncQueue';

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDurationSec(sec?: number | null): string {
  if (!sec || sec <= 0) return '00:00';
  const s = Math.round(sec);
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

function formatShortTime(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
}

export default function RecordingSyncScreen() {
  const styles = useAppStyles(createStyles);
  const { colors } = useAppTheme();
  const { user, token } = useAuth();
  const { callHistory, refresh: refreshLeads } = useLeads();

  const [snap, setSnap] = useState<RecordingSyncSnapshot>(() => getRecordingSyncSnapshot());
  const [profile, setProfile] = useState<DeviceRecordingProfile | null>(null);
  const [previewFiles, setPreviewFiles] = useState<ScannedRecordingFile[] | null>(null);
  const [scanningPreview, setScanningPreview] = useState(false);
  const [enabling, setEnabling] = useState(false);
  const [showGuide, setShowGuide] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [sharedAudio, setSharedAudio] = useState<SharedAudioIntent | null>(null);
  const [attachingCallId, setAttachingCallId] = useState<number | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [diagnostic, setDiagnostic] = useState<RecordingStorageDiagnostic | null>(null);
  const [runningDiag, setRunningDiag] = useState(false);
  const awaitingAllFilesReturnRef = useRef(false);

  const nativeReady = isRecordingSyncNativeAvailable();

  useEffect(() => {
    return subscribeRecordingSync(() => {
      setSnap(getRecordingSyncSnapshot());
    });
  }, []);

  const loadAll = useCallback(async () => {
    if (!user) return;
    const nextSnap = await refreshRecordingSyncSnapshot(user.id);
    setSnap(nextSnap);
    if (nativeReady) {
      const [devProfile, shared] = await Promise.all([
        getDeviceRecordingProfile().catch(() => null),
        getInitialSharedAudio().catch(() => null),
      ]);
      if (devProfile) setProfile(devProfile);
      if (shared) setSharedAudio(shared);

      if (hasAllFilesAccess() || hasAudioReadPermission()) {
        const recent = await scanMediaStoreCallRecordings(Date.now() - 14 * 24 * 3600 * 1000, 15).catch(() => []);
        setPreviewFiles(recent);
        if (recent[0]?.folderName && recent[0].folderName !== nextSnap.config.detectedFolderPath) {
          await saveRecordingSyncConfig(user.id, { detectedFolderPath: recent[0].folderName });
          await refreshRecordingSyncSnapshot(user.id);
        }
        // Auto-expand brand helper if no recordings were found yet (e.g., Poco .nomedia or OnePlus Android 15)
        if (recent.length === 0 && !nextSnap.config.folderUri) {
          setShowGuide(true);
        }
      } else if (!nextSnap.config.folderUri) {
        setShowGuide(true);
      }
    }
  }, [user, nativeReady]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // Auto-detect when user returns from Android "All Files Access" settings and immediately scan & sync!
  useEffect(() => {
    if (Platform.OS !== 'android' || !nativeReady || !user) return;
    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      if (awaitingAllFilesReturnRef.current) {
        awaitingAllFilesReturnRef.current = false;
        const grantedNow = hasAllFilesAccess();
        void loadAll().then(() => {
          if (grantedNow && token) {
            void syncAllRecordingsNow({ userId: user.id, token }).then((res) => {
              void refreshLeads().catch(() => {});
              if (res.uploaded > 0) {
                Alert.alert('All Files Access Active!', `Found and synced ${res.uploaded} recording(s) to CRM.`);
              }
            });
          }
        });
      }
    });
    return () => sub.remove();
  }, [nativeReady, user, token, loadAll, refreshLeads]);

  const handleOpenAllFilesAccess = async () => {
    if (!nativeReady) return;
    awaitingAllFilesReturnRef.current = true;
    const opened = await openAllFilesAccessSettings().catch(() => false);
    if (!opened) {
      awaitingAllFilesReturnRef.current = false;
      Alert.alert('Settings Unavailable', 'Open Phone Settings → Apps → Vaani → Permissions / Special App Access → All Files Access.');
    }
  };

  const handleRunDiagnostics = async () => {
    if (!nativeReady || runningDiag) return;
    setRunningDiag(true);
    try {
      const result = await diagnoseRecordingStorage();
      setDiagnostic(result);
    } catch (err) {
      Alert.alert('Diagnostic Error', err instanceof Error ? err.message : 'Unable to inspect storage.');
    } finally {
      setRunningDiag(false);
    }
  };

  const handleToggleFallbackRecorder = async (value: boolean) => {
    if (!user) return;
    await saveRecordingSyncConfig(user.id, { inAppFallbackRecorderEnabled: value });
    await refreshRecordingSyncSnapshot(user.id);
    if (value) {
      Alert.alert(
        'Built-In Fallback Recorder Enabled',
        'Vaani will record calls directly during calls placed from Vaani Dialer. Note: on Android 15 devices where the system blocks remote voice capture, turning ON "Auto-Speakerphone" below improves 2-way clarity.'
      );
    }
  };

  const handleToggleFallbackSpeaker = async (value: boolean) => {
    if (!user) return;
    await saveRecordingSyncConfig(user.id, { inAppFallbackSpeakerphone: value });
    await refreshRecordingSyncSnapshot(user.id);
  };

  const guide = useMemo(() => buildBrandSetupGuide(profile), [profile]);

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await Promise.all([loadAll(), refreshLeads().catch(() => {})]);
    } finally {
      setRefreshing(false);
    }
  };

  /** 1-Tap Zero-Folder Enable: asks only Android Audio Permission and auto-detects every OEM folder. */
  const handleOneTapEnable = async () => {
    if (!user || !nativeReady || enabling) return;
    setEnabling(true);
    try {
      const res = await enableZeroFolderAutoSync(user.id);
      if (!res.granted) {
        Alert.alert(
          'Audio Access Needed',
          'Please allow audio access so Vaani can automatically find and sync your call recordings without manual folder selection.'
        );
        return;
      }
      setPreviewFiles(res.detectedFiles);
      if (res.detectedFiles.length > 0) {
        setShowGuide(false);
        // Immediately sync any recent unrecorded calls in the background
        if (token) {
          void syncAllRecordingsNow({ userId: user.id, token }).then(() => refreshLeads().catch(() => {}));
        }
        Alert.alert(
          'Auto-Sync Activated!',
          `Auto-detected "${res.detectedFolder || 'Call Recordings'}" (${res.detectedFiles.length} recording(s) found). All future calls will sync to CRM automatically!`
        );
      } else {
        setShowGuide(true);
        Alert.alert(
          'Audio Access Enabled',
          'Vaani is ready to auto-detect recordings with zero folder selection. Make sure automatic call recording is turned ON in your Phone settings, then make a short test call.'
        );
      }
    } catch (err) {
      Alert.alert('Setup Failed', err instanceof Error ? err.message : 'Please try again.');
    } finally {
      setEnabling(false);
    }
  };

  const handleSelectCustomFolder = async () => {
    if (!user || !nativeReady) return;
    try {
      const hint = profile?.suggestedRelativePaths?.[0] || guide.recommendedPath;
      const picked = await pickRecordingFolder(hint);
      if (!picked?.uri) return;
      await saveRecordingSyncConfig(user.id, {
        folderUri: picked.uri,
        folderLabel: picked.displayName || 'Custom Folder',
      });
      await refreshRecordingSyncSnapshot(user.id);
      setScanningPreview(true);
      try {
        const files = await scanRecordingFolder(picked.uri, Date.now() - 14 * 24 * 3600 * 1000, 15, true);
        setPreviewFiles(files);
        Alert.alert(
          'Custom Folder Connected',
          files.length > 0
            ? `Connected "${picked.displayName}" (${files.length} audio file(s) detected).`
            : `Connected "${picked.displayName}".`
        );
      } finally {
        setScanningPreview(false);
      }
    } catch (err) {
      Alert.alert('Could Not Connect Folder', err instanceof Error ? err.message : 'Try again.');
    }
  };

  const handleQuickScanTest = async () => {
    if (!nativeReady) return;
    setScanningPreview(true);
    try {
      let files: ScannedRecordingFile[] = [];
      if (hasAllFilesAccess() || hasAudioReadPermission()) {
        files = await scanMediaStoreCallRecordings(Date.now() - 14 * 24 * 3600 * 1000, 15);
      }
      if (files.length === 0 && snap.config.folderUri) {
        const access = await checkFolderAccess(snap.config.folderUri);
        if (access.accessible) {
          files = await scanRecordingFolder(snap.config.folderUri, Date.now() - 14 * 24 * 3600 * 1000, 15, true);
        }
      }
      setPreviewFiles(files);
    } catch (err) {
      Alert.alert('Scan Failed', err instanceof Error ? err.message : 'Unable to scan recordings.');
    } finally {
      setScanningPreview(false);
    }
  };

  const handleToggleAutoSync = async (value: boolean) => {
    if (!user) return;
    await saveRecordingSyncConfig(user.id, { autoSyncEnabled: value });
    await refreshRecordingSyncSnapshot(user.id);
  };

  const handleSyncAllNow = async () => {
    if (!user || !token) return;
    if (!snap.syncReady) {
      await handleOneTapEnable();
      return;
    }
    try {
      const result = await syncAllRecordingsNow({ userId: user.id, token });
      void refreshLeads().catch(() => {});
      if (result.skippedReason) {
        Alert.alert('Sync Notice', result.skippedReason);
        return;
      }
      const lines: string[] = [];
      if (result.incomingSynced > 0) lines.push(`Incoming callbacks found: ${result.incomingSynced}`);
      if (result.uploaded > 0) lines.push(`Uploaded: ${result.uploaded}`);
      if (result.alreadyUploaded > 0) lines.push(`Already on CRM: ${result.alreadyUploaded}`);
      if (result.unmatched > 0) lines.push(`Not found on device: ${result.unmatched}`);
      if (result.failed > 0) lines.push(`Failed (will retry): ${result.failed}`);
      Alert.alert(
        'Recording Sync Complete',
        lines.length > 0 ? lines.join('\n') : 'All recent calls are already up to date.'
      );
    } catch (err) {
      Alert.alert('Sync Failed', err instanceof Error ? err.message : 'Check your internet connection and retry.');
    }
  };

  const handleAttachToCall = async (
    target: {
      callId: number;
      phone: string;
      leadName: string;
      startedAt: string;
      durationSeconds: number;
    },
    presetAudio?: SharedAudioIntent
  ) => {
    if (!user || !token || !nativeReady) return;
    try {
      const picked = presetAudio || (await pickAudioFile());
      if (!picked?.uri) return;
      setAttachingCallId(target.callId);
      await attachManualRecordingToCall({
        userId: user.id,
        token,
        callId: target.callId,
        phone: target.phone,
        leadName: target.leadName,
        startedAt: target.startedAt,
        durationSeconds: target.durationSeconds,
        contentUri: picked.uri,
        displayName: picked.name,
        size: picked.size,
        lastModified: picked.lastModified,
      });
      if (presetAudio) {
        await clearSharedAudio();
        setSharedAudio(null);
      }
      void refreshLeads().catch(() => {});
      Alert.alert('Recording Uploaded', `Call #${target.callId} (${target.leadName}) is now available in CRM.`);
    } catch (err) {
      Alert.alert('Upload Failed', err instanceof Error ? err.message : 'Could not upload audio file.');
    } finally {
      setAttachingCallId(null);
    }
  };

  const recentCallsMissingRecording = useMemo(
    () => callHistory.filter((c) => !c.hasRecording).slice(0, 12),
    [callHistory]
  );

  const bestSharedMatchCall = useMemo(() => {
    if (!sharedAudio || recentCallsMissingRecording.length === 0) return null;
    const ranked = findBestCallForSharedAudio(
      { name: sharedAudio.name, lastModified: sharedAudio.lastModified },
      recentCallsMissingRecording.map((c) => ({
        callId: Number(c.id),
        phone: c.phone,
        leadName: c.leadName,
        startedAt: c.startedAt || c.calledAt,
        endedAt: c.calledAt,
        durationSeconds: c.durationSeconds || 0,
        raw: c,
      }))
    );
    return ranked?.call?.raw ?? null;
  }, [sharedAudio, recentCallsMissingRecording]);

  const renderStatusPill = (status: RecordingSyncJob['status']) => {
    switch (status) {
      case 'uploaded':
        return { label: 'Synced', bg: colors.successSoft, fg: colors.success };
      case 'uploading':
        return { label: 'Uploading…', bg: colors.accentSoft, fg: colors.primary };
      case 'staged':
        return { label: 'Queued', bg: colors.accentSoft, fg: colors.primary };
      case 'waiting_file':
        return { label: 'Waiting for file', bg: colors.warningSoft, fg: colors.warning };
      case 'unmatched':
        return { label: 'Not Found', bg: colors.surfaceMuted, fg: colors.muted };
      case 'error':
      default:
        return { label: 'Retry Needed', bg: colors.dangerSoft, fg: colors.danger };
    }
  };

  const detectedSourceLabel = snap.allFilesAccessGranted
    ? snap.config.detectedFolderPath
      ? `All Files Access Active • ${snap.config.detectedFolderPath}`
      : 'All Files Access Active (Direct scan — beats hidden .nomedia folders)'
    : snap.audioPermissionGranted
    ? snap.config.detectedFolderPath
      ? `Auto-detected: ${snap.config.detectedFolderPath}`
      : 'Audio Media Access Active (Grant All Files Access for Poco/MIUI hidden folders)'
    : snap.config.folderLabel
    ? `Custom Folder: ${snap.config.folderLabel}`
    : null;

  return (
    <SafeAreaView style={styles.container}>
      <View style={styles.header}>
        <AnimatedBackButton style={styles.backBtn}>
          <Text style={styles.backIcon}>‹</Text>
        </AnimatedBackButton>
        <View style={styles.headerTextWrap}>
          <Text style={styles.headerTitle} numberOfLines={1}>
            Call Recording &amp; Sync
          </Text>
          <Text style={styles.headerSubtitle} numberOfLines={1}>
            Zero-folder auto-discovery • Instant background sync
          </Text>
        </View>
      </View>

      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={handleRefresh} tintColor={colors.accent} />
        }
      >
        {Platform.OS !== 'android' || !nativeReady ? (
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Android Recording Sync Required</Text>
            <Text style={styles.mutedText}>
              Automatic call recording sync is available on Android devices running the latest Vaani APK.
            </Text>
          </View>
        ) : null}

        {/* Shared Audio Attach Banner (Share -> Vaani fallback) */}
        {sharedAudio ? (
          <View style={[styles.card, { borderColor: colors.primary, backgroundColor: colors.accentSoft }]}>
            <View style={styles.rowBetween}>
              <Text style={[styles.cardTitle, { color: colors.primary, flex: 1 }]}>
                📎 Shared Recording Ready
              </Text>
              <Pressable
                onPress={() => {
                  void clearSharedAudio();
                  setSharedAudio(null);
                }}
              >
                <Text style={{ color: colors.danger, fontWeight: '700', fontSize: 12 }}>Dismiss</Text>
              </Pressable>
            </View>
            <Text style={styles.bodyText}>
              {sharedAudio.name} {sharedAudio.size > 0 ? `(${formatBytes(sharedAudio.size)})` : ''}
            </Text>
            {bestSharedMatchCall ? (
              <Pressable
                disabled={attachingCallId === Number(bestSharedMatchCall.id) || snap.busy}
                style={[styles.primaryBtn, { marginVertical: 4 }]}
                onPress={() =>
                  void handleAttachToCall(
                    {
                      callId: Number(bestSharedMatchCall.id),
                      phone: bestSharedMatchCall.phone,
                      leadName: bestSharedMatchCall.leadName,
                      startedAt: bestSharedMatchCall.startedAt || bestSharedMatchCall.calledAt,
                      durationSeconds: bestSharedMatchCall.durationSeconds || 0,
                    },
                    sharedAudio
                  )
                }
              >
                <Text style={styles.primaryBtnText}>
                  ★ 1-Tap Upload to Best Match: {bestSharedMatchCall.leadName} ({bestSharedMatchCall.phone})
                </Text>
              </Pressable>
            ) : null}
            <Text style={styles.mutedText}>Or pick any recent call to upload to CRM:</Text>
            <View style={{ gap: 8, marginTop: 4 }}>
              {recentCallsMissingRecording.slice(0, 6).map((c) => {
                const cid = Number(c.id);
                const busyThis = attachingCallId === cid;
                return (
                  <Pressable
                    key={c.id}
                    disabled={busyThis || snap.busy}
                    style={styles.attachCallRow}
                    onPress={() =>
                      void handleAttachToCall(
                        {
                          callId: cid,
                          phone: c.phone,
                          leadName: c.leadName,
                          startedAt: c.startedAt || c.calledAt,
                          durationSeconds: c.durationSeconds || 0,
                        },
                        sharedAudio
                      )
                    }
                  >
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text style={styles.jobTitle} numberOfLines={1}>
                        {c.leadName} ({c.phone})
                      </Text>
                      <Text style={styles.mutedSmall}>
                        {formatShortTime(c.calledAt)} • {formatDurationSec(c.durationSeconds)}
                      </Text>
                    </View>
                    {busyThis ? (
                      <ActivityIndicator size="small" color={colors.primary} />
                    ) : (
                      <Text style={[styles.linkText, { color: colors.primary }]}>Attach ›</Text>
                    )}
                  </Pressable>
                );
              })}
            </View>
          </View>
        ) : null}

        {/* 1. Primary 1-Tap Auto-Sync Card */}
        <View style={styles.card}>
          <View style={styles.rowBetween}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={styles.eyebrow}>RECORDING SYNC</Text>
              <Text style={styles.cardTitle}>
                {snap.syncReady ? 'Auto-Sync Active' : '1-Tap Setup'}
              </Text>
            </View>
            <View
              style={[
                styles.statusBadge,
                {
                  backgroundColor: snap.syncReady ? colors.successSoft : colors.warningSoft,
                },
              ]}
            >
              <Text
                style={[
                  styles.statusBadgeText,
                  { color: snap.syncReady ? colors.success : colors.warning },
                ]}
              >
                {snap.syncReady ? '● Ready' : '● Tap to Enable'}
              </Text>
            </View>
          </View>

          {!snap.syncReady ? (
            <>
              <Text style={styles.bodyText}>
                No folder selection needed! Tap once to allow audio access — Vaani automatically finds call recordings on Samsung, Oppo, Realme, OnePlus, Xiaomi, Redmi, Poco, Vivo, and more.
              </Text>
              <Pressable
                accessibilityRole="button"
                disabled={enabling || !nativeReady}
                onPress={() => void handleOneTapEnable()}
                style={[styles.primaryBtn, (enabling || !nativeReady) && { opacity: 0.6 }]}
              >
                {enabling ? (
                  <ActivityIndicator color={colors.onPrimary} size="small" />
                ) : (
                  <Text style={styles.primaryBtnText}>⚡ Enable 1-Tap Auto-Sync</Text>
                )}
              </Pressable>
            </>
          ) : (
            <>
              {detectedSourceLabel ? (
                <View style={styles.folderPill}>
                  <Text style={styles.folderPillLabel}>Storage Access Mode</Text>
                  <Text style={styles.folderPillPath} numberOfLines={2}>
                    {detectedSourceLabel}
                  </Text>
                </View>
              ) : null}

              {/* All Files Access Tile — critical fix for Poco / Xiaomi / HyperOS .nomedia folders */}
              {!snap.allFilesAccessGranted ? (
                <View
                  style={[
                    styles.folderPill,
                    { backgroundColor: colors.warningSoft, borderColor: colors.warning },
                  ]}
                >
                  <View style={styles.rowBetween}>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text style={[styles.folderPillLabel, { color: colors.warning }]}>
                        RECOMMENDED FOR POCO / XIAOMI / HIDDEN FOLDERS
                      </Text>
                      <Text style={styles.folderPillPath}>
                        Grant “All Files Access” so Vaani can fetch recordings inside MIUI/sound_recorder/call_rec and other .nomedia folders automatically.
                      </Text>
                    </View>
                    <Pressable
                      accessibilityRole="button"
                      style={[styles.smallActionBtn, { marginLeft: 8, backgroundColor: colors.primary, borderColor: colors.primary }]}
                      onPress={() => void handleOpenAllFilesAccess()}
                    >
                      <Text style={[styles.smallActionText, { color: colors.onPrimary }]}>Grant</Text>
                    </Pressable>
                  </View>
                </View>
              ) : null}

              <View style={styles.folderPill}>
                <View style={styles.rowBetween}>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={styles.folderPillLabel}>Incoming Lead Callbacks</Text>
                    <Text style={styles.folderPillPath}>
                      {snap.callLogPermissionGranted
                        ? '● Active — Incoming CRM callbacks & recordings auto-sync (personal calls ignored)'
                        : 'Optional: Allow Call Log access for 100% instant incoming callback detection'}
                    </Text>
                  </View>
                  {!snap.callLogPermissionGranted ? (
                    <Pressable
                      accessibilityRole="button"
                      style={[styles.smallActionBtn, { marginLeft: 8 }]}
                      onPress={() => {
                        if (!user) return;
                        void enableIncomingCallLogSync(user.id).then((ok) => {
                          if (ok && token) {
                            void syncAllRecordingsNow({ userId: user.id, token }).then(() =>
                              refreshLeads().catch(() => {})
                            );
                            Alert.alert(
                              'Incoming Sync Enabled',
                              'Incoming callbacks from your CRM leads and their recordings will now sync automatically. Personal numbers are never uploaded.'
                            );
                          }
                        });
                      }}
                    >
                      <Text style={styles.smallActionText}>Enable</Text>
                    </Pressable>
                  ) : null}
                </View>
              </View>

              <View style={styles.statsRow}>
                <View style={styles.statTile}>
                  <Text style={[styles.statVal, { color: colors.primary }]}>{snap.pendingCount}</Text>
                  <Text style={styles.statLabel}>Pending</Text>
                </View>
                <View style={styles.statTile}>
                  <Text style={[styles.statVal, { color: colors.success }]}>{snap.uploadedCount}</Text>
                  <Text style={styles.statLabel}>Synced</Text>
                </View>
                <View style={styles.statTile}>
                  <Text style={[styles.statVal, { color: colors.muted }]}>{snap.unmatchedCount}</Text>
                  <Text style={styles.statLabel}>Not Found</Text>
                </View>
              </View>

              {snap.progressText ? (
                <View style={styles.progressBanner}>
                  <ActivityIndicator size="small" color={colors.primary} />
                  <Text style={styles.progressText}>{snap.progressText}</Text>
                </View>
              ) : null}

              <Pressable
                accessibilityRole="button"
                disabled={snap.busy || !nativeReady}
                onPress={() => void handleSyncAllNow()}
                style={[styles.primaryBtn, (snap.busy || !nativeReady) && { opacity: 0.6 }]}
              >
                {snap.busy ? (
                  <ActivityIndicator color={colors.onPrimary} size="small" />
                ) : (
                  <Text style={styles.primaryBtnText}>🔄 Sync All Recordings Now</Text>
                )}
              </Pressable>

              {snap.config.lastSyncAt ? (
                <Text style={styles.lastSyncCaption}>
                  Last sync: {formatShortTime(snap.config.lastSyncAt)}
                  {snap.config.lastSyncSummary ? ` • ${snap.config.lastSyncSummary}` : ''}
                </Text>
              ) : null}

              <View style={styles.toggleRow}>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={styles.toggleTitle}>Auto-Sync After Every Call</Text>
                  <Text style={styles.mutedSmall}>
                    Uploads silently on mobile data or Wi-Fi after hang-up — zero calling lag.
                  </Text>
                </View>
                <Switch
                  value={snap.config.autoSyncEnabled}
                  onValueChange={(v) => void handleToggleAutoSync(v)}
                  trackColor={{ false: colors.border, true: colors.primary }}
                />
              </View>
            </>
          )}
        </View>

        {/* 2. Collapsible Brand Call-Recording Helper (only auto-expanded if needed) */}
        <View style={styles.card}>
          <Pressable
            accessibilityRole="button"
            style={styles.rowBetween}
            onPress={() => setShowGuide((v) => !v)}
          >
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={styles.eyebrow}>DEVICE AUTO-RECORD HELPER</Text>
              <Text style={styles.cardTitle} numberOfLines={2}>
                {guide.brandTitle}
              </Text>
            </View>
            <Text style={[styles.linkText, { color: colors.primary }]}>
              {showGuide ? 'Hide ▴' : 'Setup Tips ▾'}
            </Text>
          </Pressable>

          {showGuide ? (
            <View style={{ gap: 10 }}>
              <Text style={styles.bodyText}>{guide.summary}</Text>

              <View style={styles.stepsList}>
                {guide.steps.map((step, idx) => (
                  <View key={idx} style={styles.stepRow}>
                    <View style={styles.stepNum}>
                      <Text style={styles.stepNumText}>{idx + 1}</Text>
                    </View>
                    <Text style={styles.stepText}>{step}</Text>
                  </View>
                ))}
              </View>

              <View style={{ gap: 8 }}>
                {guide.needsAllFilesAccess ? (
                  <Pressable
                    accessibilityRole="button"
                    style={styles.primaryBtn}
                    onPress={() => void handleOpenAllFilesAccess()}
                  >
                    <Text style={styles.primaryBtnText}>
                      🔓 Grant All Files Access (Fixes Poco / Hidden Folders)
                    </Text>
                  </Pressable>
                ) : null}

                {guide.recommendFolderPicker ? (
                  <Pressable
                    accessibilityRole="button"
                    style={styles.secondaryBtn}
                    onPress={() => void handleSelectCustomFolder()}
                  >
                    <Text style={styles.secondaryBtnText}>
                      📁 Select {guide.recommendedPath} Folder
                    </Text>
                  </Pressable>
                ) : null}

                <Pressable
                  accessibilityRole="button"
                  style={styles.secondaryBtn}
                  onPress={() => void openCallRecordingSettings()}
                >
                  <Text style={styles.secondaryBtnText}>📞 Open Phone Call Settings</Text>
                </Pressable>

                {guide.needsODialerInstall ? (
                  <Pressable
                    accessibilityRole="button"
                    style={styles.secondaryBtn}
                    onPress={() => void openPlayStoreApp('com.oplus.dialer')}
                  >
                    <Text style={styles.secondaryBtnText}>📲 Install Official ODialer (ColorOS)</Text>
                  </Pressable>
                ) : null}

                {guide.needsDefaultDialerSwitch ? (
                  <Pressable
                    accessibilityRole="button"
                    style={styles.secondaryBtn}
                    onPress={() => void openDefaultDialerSettings()}
                  >
                    <Text style={styles.secondaryBtnText}>⚙️ Open Default Phone App Settings</Text>
                  </Pressable>
                ) : null}

                {guide.suggestThirdPartyRecorders ? (
                  <View style={{ flexDirection: 'row', gap: 8 }}>
                    <Pressable
                      accessibilityRole="button"
                      style={[styles.secondaryBtn, { flex: 1 }]}
                      onPress={() => void openPlayStoreApp('com.catalinagroup.callrecorder')}
                    >
                      <Text style={styles.secondaryBtnText}>📲 Cube ACR</Text>
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      style={[styles.secondaryBtn, { flex: 1 }]}
                      onPress={() => void openPlayStoreApp('com.nll.cb')}
                    >
                      <Text style={styles.secondaryBtnText}>📲 ACR Phone</Text>
                    </Pressable>
                  </View>
                ) : null}
              </View>
            </View>
          ) : null}

          {/* Quick Live Preview of Detected Files */}
          {snap.syncReady ? (
            <View style={styles.previewBox}>
              <View style={styles.rowBetween}>
                <Text style={styles.previewTitle}>
                  Detected on device ({previewFiles?.length ?? 0})
                </Text>
                <Pressable disabled={scanningPreview} onPress={() => void handleQuickScanTest()}>
                  <Text style={[styles.linkText, { color: colors.primary, fontSize: 12 }]}>
                    {scanningPreview ? 'Scanning…' : '🔍 Refresh Scan'}
                  </Text>
                </Pressable>
              </View>
              {previewFiles && previewFiles.length > 0 ? (
                previewFiles.slice(0, 4).map((f) => (
                  <View key={f.uri} style={styles.previewFileRow}>
                    <Text style={styles.previewFileName} numberOfLines={1}>
                      🎵 {f.name}
                    </Text>
                    <Text style={styles.mutedSmall}>
                      {f.folderName ? `${f.folderName} • ` : ''}
                      {formatBytes(f.size)}
                      {f.durationMs ? ` • ${formatDurationSec(f.durationMs / 1000)}` : ''}
                    </Text>
                  </View>
                ))
              ) : (
                <Text style={styles.mutedSmall}>
                  No call recordings found from the last 14 days yet. Ensure built-in Auto-Record is enabled in Phone Settings.
                </Text>
              )}
            </View>
          ) : null}

          {/* Optional Built-In Fallback Recorder & Advanced Folder/Diagnostics */}
          <Pressable
            accessibilityRole="button"
            onPress={() => setShowAdvanced((v) => !v)}
            style={{ paddingTop: 4 }}
          >
            <Text style={[styles.mutedSmall, { fontWeight: '700', color: colors.primary }]}>
              {showAdvanced
                ? '▾ Hide Fallback Recorder, Custom Folder & Storage Diagnostics'
                : '▸ Advanced: Built-In Fallback Recorder, Custom Folder & Diagnostics'}
            </Text>
          </Pressable>

          {showAdvanced || guide.suggestInAppFallback ? (
            <View style={{ gap: 10 }}>
              {/* Built-In Vaani Fallback Recorder (specifically for OnePlus Android 15 / Google Dialer-only phones) */}
              <View style={styles.folderPill}>
                <View style={styles.rowBetween}>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={styles.folderPillLabel}>BUILT-IN FALLBACK (FOR ONEPLUS ANDROID 15 / GOOGLE PHONE)</Text>
                    <Text style={styles.toggleTitle}>Built-In Vaani Call Recorder</Text>
                    <Text style={styles.mutedSmall}>
                      Use only if your phone cannot install ODialer or save accessible recording files. Leave OFF on Poco / Samsung / Realme / Vivo.
                    </Text>
                  </View>
                  <Switch
                    value={Boolean(snap.config.inAppFallbackRecorderEnabled)}
                    onValueChange={(v) => void handleToggleFallbackRecorder(v)}
                    trackColor={{ false: colors.border, true: colors.primary }}
                  />
                </View>

                {snap.config.inAppFallbackRecorderEnabled ? (
                  <View style={[styles.toggleRow, { marginTop: 8, paddingTop: 8 }]}>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text style={[styles.toggleTitle, { fontSize: 13 }]}>Auto-Speakerphone for 2-Way Clarity</Text>
                      <Text style={styles.mutedSmall}>
                        Recommended on Android 15 when system blocks remote voice on earpiece.
                      </Text>
                    </View>
                    <Switch
                      value={Boolean(snap.config.inAppFallbackSpeakerphone)}
                      onValueChange={(v) => void handleToggleFallbackSpeaker(v)}
                      trackColor={{ false: colors.border, true: colors.primary }}
                    />
                  </View>
                ) : null}
              </View>

              {showAdvanced ? (
                <>
                  <Pressable
                    accessibilityRole="button"
                    style={styles.secondaryBtn}
                    disabled={!nativeReady}
                    onPress={() => void handleSelectCustomFolder()}
                  >
                    <Text style={styles.secondaryBtnText}>
                      📁 {snap.config.folderUri ? `Change Folder (${snap.config.folderLabel})` : 'Choose Custom Folder'}
                    </Text>
                  </Pressable>

                  <Pressable
                    accessibilityRole="button"
                    style={styles.secondaryBtn}
                    disabled={!nativeReady || runningDiag}
                    onPress={() => void handleRunDiagnostics()}
                  >
                    <Text style={styles.secondaryBtnText}>
                      {runningDiag ? 'Inspecting device storage…' : '🩺 Run Live Storage Diagnostics'}
                    </Text>
                  </Pressable>

                  {diagnostic ? (
                    <View style={styles.previewBox}>
                      <Text style={styles.previewTitle}>Storage Diagnostics</Text>
                      <Text style={styles.mutedSmall}>
                        All Files Access: {diagnostic.hasAllFilesAccess ? 'YES' : 'NO'} • Audio Perm: {diagnostic.hasAudioPermission ? 'YES' : 'NO'} • Call Log: {diagnostic.hasCallLogPermission ? 'YES' : 'NO'}
                      </Text>
                      <Text style={styles.mutedSmall}>
                        Direct Disk Files: {diagnostic.directStorageCount} • MediaStore Audio: {diagnostic.mediaStoreAudioCount} • MediaStore Files: {diagnostic.mediaStoreFilesCount}
                      </Text>
                      {diagnostic.folderSummaries.length > 0 ? (
                        diagnostic.folderSummaries.map((f) => (
                          <View key={f.path} style={styles.previewFileRow}>
                            <Text style={styles.previewFileName}>
                              📁 {f.path} ({f.audioCount} audio{f.hasNomedia ? ' • .nomedia detected' : ''})
                            </Text>
                            <Text style={styles.mutedSmall}>
                              {f.readable ? (f.latestFile ? `Latest: ${f.latestFile}` : 'Readable (empty)') : 'Blocked — Grant All Files Access'}
                            </Text>
                          </View>
                        ))
                      ) : (
                        <Text style={styles.mutedSmall}>
                          No known OEM recording folders exist on disk yet (phone may be using Google Phone private storage or auto-record is OFF).
                        </Text>
                      )}
                    </View>
                  ) : null}
                </>
              ) : null}
            </View>
          ) : null}
        </View>

        {/* 3. Sync Queue & Manual Attach Fallback */}
        <View style={styles.card}>
          <View style={styles.rowBetween}>
            <Text style={styles.cardTitle}>Recent Sync Activity</Text>
            <Text style={styles.mutedSmall}>{snap.jobs.length} tracked</Text>
          </View>

          {snap.jobs.length === 0 ? (
            <Text style={styles.mutedText}>
              After you finish a call and save the outcome, its recording will appear here and upload automatically in the background.
            </Text>
          ) : (
            <View style={{ gap: 10 }}>
              {snap.jobs.slice(0, 25).map((job) => {
                const pill = renderStatusPill(job.status);
                const busyThis = attachingCallId === job.callId;
                return (
                  <View key={job.callId} style={styles.jobCard}>
                    <View style={styles.rowBetween}>
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <Text style={styles.jobTitle} numberOfLines={1}>
                          {job.direction === 'INBOUND' ? '↙ ' : '↗ '}
                          {job.leadName || job.phone}
                        </Text>
                        <Text style={styles.mutedSmall}>
                          {job.direction === 'INBOUND' ? 'Incoming' : 'Outgoing'} • Call #{job.callId} • {job.phone} • {formatDurationSec(job.probedDurationSeconds || job.durationSeconds)}
                        </Text>
                      </View>
                      <View style={[styles.statusBadge, { backgroundColor: pill.bg }]}>
                        <Text style={[styles.statusBadgeText, { color: pill.fg }]}>{pill.label}</Text>
                      </View>
                    </View>

                    {job.originalFilename ? (
                      <Text style={styles.mutedSmall} numberOfLines={1}>
                        File: {job.originalFilename}
                      </Text>
                    ) : null}
                    {job.lastError ? <Text style={styles.errorText}>{job.lastError}</Text> : null}

                    {job.status !== 'uploaded' ? (
                      <View style={styles.jobActionsRow}>
                        <Pressable
                          accessibilityRole="button"
                          disabled={busyThis || snap.busy}
                          style={styles.smallActionBtn}
                          onPress={() =>
                            void handleAttachToCall({
                              callId: job.callId,
                              phone: job.phone,
                              leadName: job.leadName,
                              startedAt: job.startedAt,
                              durationSeconds: job.durationSeconds,
                            })
                          }
                        >
                          {busyThis ? (
                            <ActivityIndicator size="small" color={colors.primary} />
                          ) : (
                            <Text style={styles.smallActionText}>📎 Attach Audio File</Text>
                          )}
                        </Pressable>
                      </View>
                    ) : null}
                  </View>
                );
              })}
            </View>
          )}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const createStyles = (c: AppColors) =>
  StyleSheet.create({
    container: { flex: 1, backgroundColor: c.background },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: 16,
      paddingVertical: 12,
      gap: 12,
      borderBottomWidth: 1,
      borderBottomColor: c.border,
      backgroundColor: c.surface,
    },
    backBtn: {
      width: 40,
      height: 40,
      borderRadius: 20,
      backgroundColor: c.surfaceMuted,
      alignItems: 'center',
      justifyContent: 'center',
    },
    backIcon: { fontSize: 30, lineHeight: 32, color: c.text, marginTop: -2 },
    headerTextWrap: { flex: 1, minWidth: 0 },
    headerTitle: { fontSize: 18, fontWeight: '800', color: c.text },
    headerSubtitle: { fontSize: 12, color: c.muted, marginTop: 1 },
    content: { padding: 16, gap: 14, paddingBottom: 48 },
    card: {
      backgroundColor: c.surface,
      borderRadius: 16,
      padding: 16,
      borderWidth: 1,
      borderColor: c.border,
      gap: 12,
    },
    rowBetween: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      flexWrap: 'wrap',
      gap: 8,
    },
    eyebrow: {
      fontSize: 10.5,
      fontWeight: '800',
      letterSpacing: 0.8,
      color: c.muted,
    },
    cardTitle: { fontSize: 16.5, fontWeight: '800', color: c.text },
    bodyText: { fontSize: 13.5, color: c.text, lineHeight: 19 },
    mutedText: { fontSize: 13, color: c.muted, lineHeight: 18 },
    mutedSmall: { fontSize: 11.5, color: c.muted, lineHeight: 16 },
    errorText: { fontSize: 12, color: c.danger, fontWeight: '600', lineHeight: 17 },
    statusBadge: {
      paddingHorizontal: 10,
      paddingVertical: 4,
      borderRadius: 12,
      flexShrink: 0,
    },
    statusBadgeText: { fontSize: 11.5, fontWeight: '700' },
    folderPill: {
      backgroundColor: c.surfaceMuted,
      borderRadius: 10,
      padding: 10,
      borderWidth: 1,
      borderColor: c.border,
      gap: 2,
    },
    folderPillLabel: { fontSize: 10.5, fontWeight: '700', color: c.muted },
    folderPillPath: { fontSize: 12.5, fontWeight: '700', color: c.text },
    statsRow: { flexDirection: 'row', gap: 8 },
    statTile: {
      flex: 1,
      minWidth: 0,
      backgroundColor: c.surfaceMuted,
      borderRadius: 12,
      paddingVertical: 10,
      paddingHorizontal: 6,
      alignItems: 'center',
      borderWidth: 1,
      borderColor: c.border,
    },
    statVal: { fontSize: 20, fontWeight: '800' },
    statLabel: { fontSize: 11, fontWeight: '700', color: c.muted, marginTop: 2 },
    progressBanner: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      backgroundColor: c.accentSoft,
      paddingHorizontal: 12,
      paddingVertical: 8,
      borderRadius: 10,
    },
    progressText: { fontSize: 12.5, fontWeight: '700', color: c.primary, flex: 1 },
    primaryBtn: {
      backgroundColor: c.primary,
      borderRadius: 12,
      paddingVertical: 13,
      paddingHorizontal: 14,
      alignItems: 'center',
      justifyContent: 'center',
      minHeight: 46,
    },
    primaryBtnText: { color: c.onPrimary, fontSize: 14, fontWeight: '800', textAlign: 'center' },
    secondaryBtn: {
      backgroundColor: c.surfaceMuted,
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: 12,
      paddingVertical: 11,
      paddingHorizontal: 12,
      alignItems: 'center',
      justifyContent: 'center',
      minHeight: 44,
    },
    secondaryBtnText: { color: c.text, fontSize: 13, fontWeight: '700', textAlign: 'center' },
    lastSyncCaption: { fontSize: 11.5, color: c.muted, textAlign: 'center' },
    toggleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 12,
      borderTopWidth: 1,
      borderTopColor: c.border,
      paddingTop: 12,
    },
    toggleTitle: { fontSize: 14, fontWeight: '700', color: c.text },
    stepsList: { gap: 10 },
    stepRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
    stepNum: {
      width: 24,
      height: 24,
      borderRadius: 12,
      backgroundColor: c.accentSoft,
      alignItems: 'center',
      justifyContent: 'center',
      marginTop: 1,
    },
    stepNumText: { fontSize: 12, fontWeight: '800', color: c.primary },
    stepText: { flex: 1, fontSize: 13, color: c.text, lineHeight: 19 },
    previewBox: {
      backgroundColor: c.surfaceMuted,
      borderRadius: 12,
      padding: 12,
      borderWidth: 1,
      borderColor: c.border,
      gap: 6,
    },
    previewTitle: { fontSize: 12, fontWeight: '800', color: c.text },
    previewFileRow: {
      borderTopWidth: 1,
      borderTopColor: c.border,
      paddingTop: 6,
      gap: 2,
    },
    previewFileName: { fontSize: 12.5, fontWeight: '600', color: c.text },
    jobCard: {
      backgroundColor: c.surfaceMuted,
      borderRadius: 12,
      padding: 12,
      borderWidth: 1,
      borderColor: c.border,
      gap: 6,
    },
    jobTitle: { fontSize: 14, fontWeight: '700', color: c.text },
    jobActionsRow: { flexDirection: 'row', justifyContent: 'flex-end', marginTop: 2 },
    smallActionBtn: {
      backgroundColor: c.surface,
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: 8,
      paddingHorizontal: 10,
      paddingVertical: 6,
    },
    smallActionText: { fontSize: 12, fontWeight: '700', color: c.primary },
    attachCallRow: {
      backgroundColor: c.surface,
      borderRadius: 10,
      padding: 10,
      borderWidth: 1,
      borderColor: c.border,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
    },
    linkText: { fontSize: 13, fontWeight: '800' },
  });
