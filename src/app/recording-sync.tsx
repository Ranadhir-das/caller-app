import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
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
  getDeviceRecordingProfile,
  getInitialSharedAudio,
  isRecordingSyncNativeAvailable,
  openDefaultDialerSettings,
  openPlayStoreApp,
  pickAudioFile,
  pickRecordingFolder,
  scanRecordingFolder,
  type DeviceRecordingProfile,
  type ScannedRecordingFile,
  type SharedAudioIntent,
} from '../../modules/recording-sync/src';
import {
  buildBrandSetupGuide,
  saveRecordingSyncConfig,
} from '@/services/recordingSyncConfig';
import {
  attachManualRecordingToCall,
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
  const [folderAccessible, setFolderAccessible] = useState<boolean | null>(null);
  const [folderError, setFolderError] = useState<string | null>(null);
  const [previewFiles, setPreviewFiles] = useState<ScannedRecordingFile[] | null>(null);
  const [scanningPreview, setScanningPreview] = useState(false);
  const [sharedAudio, setSharedAudio] = useState<SharedAudioIntent | null>(null);
  const [attachingCallId, setAttachingCallId] = useState<number | null>(null);
  const [refreshing, setRefreshing] = useState(false);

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
      if (nextSnap.config.folderUri) {
        const access = await checkFolderAccess(nextSnap.config.folderUri).catch(() => ({
          accessible: false,
          reason: 'Unable to verify folder permission.',
        }));
        setFolderAccessible(access.accessible);
        setFolderError(access.accessible ? null : access.reason || 'Folder access lost.');
      } else {
        setFolderAccessible(false);
        setFolderError(null);
      }
    }
  }, [user, nativeReady]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const guide = useMemo(() => buildBrandSetupGuide(profile), [profile]);

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await Promise.all([loadAll(), refreshLeads().catch(() => {})]);
    } finally {
      setRefreshing(false);
    }
  };

  const handleSelectFolder = async () => {
    if (!user || !nativeReady) return;
    try {
      const hint = profile?.suggestedRelativePaths?.[0] || guide.recommendedPath;
      const picked = await pickRecordingFolder(hint);
      if (!picked?.uri) return;
      await saveRecordingSyncConfig(user.id, {
        folderUri: picked.uri,
        folderLabel: picked.displayName || 'Call Recordings Folder',
      });
      setFolderAccessible(true);
      setFolderError(null);
      await refreshRecordingSyncSnapshot(user.id);

      // Immediately scan last 7 days so the caller gets instant visual confirmation
      setScanningPreview(true);
      try {
        const files = await scanRecordingFolder(picked.uri, Date.now() - 7 * 24 * 3600 * 1000, 15, true);
        setPreviewFiles(files);
        Alert.alert(
          'Recording Folder Connected',
          files.length > 0
            ? `Connected "${picked.displayName}". Found ${files.length} audio file(s) from the last 7 days. Recordings will now auto-sync after every call.`
            : `Connected "${picked.displayName}". No audio files found from the last 7 days yet — make one recorded call and tap Sync All Recordings Now to verify.`
        );
      } finally {
        setScanningPreview(false);
      }
    } catch (err) {
      Alert.alert('Could Not Connect Folder', err instanceof Error ? err.message : 'Try selecting the folder again.');
    }
  };

  const handleTestFolderScan = async () => {
    if (!snap.config.folderUri || !nativeReady) {
      Alert.alert('No Folder Connected', 'First tap "Select Recording Folder" to connect your phone’s call recordings folder.');
      return;
    }
    setScanningPreview(true);
    try {
      const access = await checkFolderAccess(snap.config.folderUri);
      setFolderAccessible(access.accessible);
      if (!access.accessible) {
        setFolderError(access.reason || 'Folder permission expired.');
        Alert.alert('Permission Needed', 'Please tap "Change Folder" to re-grant access.');
        return;
      }
      const files = await scanRecordingFolder(snap.config.folderUri, Date.now() - 7 * 24 * 3600 * 1000, 15, true);
      setPreviewFiles(files);
      setFolderError(null);
    } catch (err) {
      Alert.alert('Scan Failed', err instanceof Error ? err.message : 'Unable to scan recording folder.');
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
    if (!snap.config.folderUri && snap.pendingCount === 0) {
      Alert.alert(
        'Connect Folder First',
        'Select your phone’s Call Recordings folder once so Vaani can automatically find and upload your call recordings.'
      );
      return;
    }
    try {
      const result = await syncAllRecordingsNow({ userId: user.id, token });
      void refreshLeads().catch(() => {});
      if (result.skippedReason) {
        Alert.alert('Sync Paused', result.skippedReason);
        return;
      }
      const lines: string[] = [];
      if (result.uploaded > 0) lines.push(`Uploaded: ${result.uploaded}`);
      if (result.alreadyUploaded > 0) lines.push(`Already on CRM: ${result.alreadyUploaded}`);
      if (result.unmatched > 0) lines.push(`Not found in folder: ${result.unmatched}`);
      if (result.failed > 0) lines.push(`Failed (will retry): ${result.failed}`);
      Alert.alert(
        'Recording Sync Complete',
        lines.length > 0 ? lines.join('\n') : 'All recent calls are already up to date.'
      );
    } catch (err) {
      Alert.alert('Sync Failed', err instanceof Error ? err.message : 'Please check your internet connection and retry.');
    }
  };

  const handleAttachToCall = async (target: {
    callId: number;
    phone: string;
    leadName: string;
    startedAt: string;
    durationSeconds: number;
  }, presetAudio?: SharedAudioIntent) => {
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
      Alert.alert('Recording Uploaded', `Call #${target.callId} (${target.leadName}) is now available for Admin playback in CRM.`);
    } catch (err) {
      Alert.alert('Upload Failed', err instanceof Error ? err.message : 'Could not upload the selected audio file.');
    } finally {
      setAttachingCallId(null);
    }
  };

  const recentCallsMissingRecording = useMemo(
    () => callHistory.filter((c) => !c.hasRecording).slice(0, 12),
    [callHistory]
  );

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

  return (
    <SafeAreaView style={styles.container}>
      {/* Header */}
      <View style={styles.header}>
        <AnimatedBackButton style={styles.backBtn}>
          <Text style={styles.backIcon}>‹</Text>
        </AnimatedBackButton>
        <View style={styles.headerTextWrap}>
          <Text style={styles.headerTitle} numberOfLines={1}>
            Call Recording &amp; Sync
          </Text>
          <Text style={styles.headerSubtitle} numberOfLines={1}>
            Zero-lag OEM auto-recording + CRM upload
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
              Automatic call recording folder sync is available on Android devices running the latest Vaani APK.
            </Text>
          </View>
        ) : null}

        {/* Shared Audio Attach Banner (Share -> Vaani fallback for any phone brand) */}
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
            <Text style={styles.mutedText}>Tap the matching recent call below to upload directly to CRM:</Text>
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

        {/* 1. Sync Status & Manual Sync All Button */}
        <View style={styles.card}>
          <View style={styles.rowBetween}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={styles.eyebrow}>SYNC STATUS</Text>
              <Text style={styles.cardTitle}>
                {snap.config.folderUri && folderAccessible !== false
                  ? 'Auto-Sync Connected'
                  : 'Folder Setup Required'}
              </Text>
            </View>
            <View
              style={[
                styles.statusBadge,
                {
                  backgroundColor:
                    snap.config.folderUri && folderAccessible !== false
                      ? colors.successSoft
                      : colors.warningSoft,
                },
              ]}
            >
              <Text
                style={[
                  styles.statusBadgeText,
                  {
                    color:
                      snap.config.folderUri && folderAccessible !== false
                        ? colors.success
                        : colors.warning,
                  },
                ]}
              >
                {snap.config.folderUri && folderAccessible !== false ? '● Ready' : '● Setup Needed'}
              </Text>
            </View>
          </View>

          {snap.config.folderUri ? (
            <View style={styles.folderPill}>
              <Text style={styles.folderPillLabel}>Connected Folder:</Text>
              <Text style={styles.folderPillPath} numberOfLines={2}>
                {snap.config.folderLabel || snap.config.folderUri}
              </Text>
            </View>
          ) : null}

          {folderError ? <Text style={styles.errorText}>{folderError}</Text> : null}

          {/* Counters */}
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

          {/* Primary Manual Sync All Button */}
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

          {/* Auto-Sync Toggle */}
          <View style={styles.toggleRow}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={styles.toggleTitle}>Auto-Sync After Every Call</Text>
              <Text style={styles.mutedSmall}>
                Uploads silently over mobile data or Wi-Fi after each call ends — zero lag while calling.
              </Text>
            </View>
            <Switch
              value={snap.config.autoSyncEnabled}
              onValueChange={(v) => void handleToggleAutoSync(v)}
              trackColor={{ false: colors.border, true: colors.primary }}
            />
          </View>
        </View>

        {/* 2. Brand-Specific 3-Step Setup Card */}
        <View style={styles.card}>
          <Text style={styles.eyebrow}>ONE-TIME DEVICE SETUP</Text>
          <Text style={styles.cardTitle}>{guide.brandTitle}</Text>
          {profile ? (
            <Text style={styles.mutedSmall}>
              Android {profile.androidVersion} (API {profile.sdkInt}) • Recommended folder:{' '}
              <Text style={{ fontWeight: '700', color: colors.text }}>{guide.recommendedPath}</Text>
            </Text>
          ) : null}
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

          {guide.needsODialerInstall ? (
            <Pressable
              accessibilityRole="button"
              style={styles.secondaryBtn}
              onPress={() => void openPlayStoreApp('com.oplus.dialer')}
            >
              <Text style={styles.secondaryBtnText}>📲 Install Official ODialer (Free on Play Store)</Text>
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

          <View style={styles.folderBtnsRow}>
            <Pressable
              accessibilityRole="button"
              style={[styles.primaryBtn, { flex: 1 }]}
              disabled={!nativeReady}
              onPress={() => void handleSelectFolder()}
            >
              <Text style={styles.primaryBtnText} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>
                📁 {snap.config.folderUri ? 'Change Folder' : 'Select Recording Folder'}
              </Text>
            </Pressable>

            {snap.config.folderUri ? (
              <Pressable
                accessibilityRole="button"
                style={[styles.secondaryBtn, { paddingHorizontal: 14 }]}
                disabled={scanningPreview || !nativeReady}
                onPress={() => void handleTestFolderScan()}
              >
                {scanningPreview ? (
                  <ActivityIndicator size="small" color={colors.primary} />
                ) : (
                  <Text style={styles.secondaryBtnText}>🔍 Test</Text>
                )}
              </Pressable>
            ) : null}
          </View>

          {previewFiles !== null ? (
            <View style={styles.previewBox}>
              <Text style={styles.previewTitle}>
                Recent files detected in folder ({previewFiles.length})
              </Text>
              {previewFiles.length === 0 ? (
                <Text style={styles.mutedSmall}>
                  No audio files found in the last 7 days. Make sure automatic call recording is turned ON in your Phone app, then make a short test call.
                </Text>
              ) : (
                previewFiles.slice(0, 5).map((f) => (
                  <View key={f.uri} style={styles.previewFileRow}>
                    <Text style={styles.previewFileName} numberOfLines={1}>
                      🎵 {f.name}
                    </Text>
                    <Text style={styles.mutedSmall}>
                      {formatBytes(f.size)}
                      {f.durationMs ? ` • ${formatDurationSec(f.durationMs / 1000)}` : ''}
                    </Text>
                  </View>
                ))
              )}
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
                          {job.leadName || job.phone}
                        </Text>
                        <Text style={styles.mutedSmall}>
                          Call #{job.callId} • {job.phone} • {formatDurationSec(job.probedDurationSeconds || job.durationSeconds)}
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
    folderBtnsRow: { flexDirection: 'row', gap: 8, alignItems: 'center' },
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
