import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Linking,
  Platform,
  Pressable,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import DateTimePicker from '@react-native-community/datetimepicker';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import {
  getNativeAudioPlaybackState,
  isNativeAudioPlayerAvailable,
  pauseNativeAudio,
  pickAudioFile,
  playNativeAudio,
  resumeNativeAudio,
  seekNativeAudio,
  stageRecordingFile,
  stopNativeAudio,
  type AudioPlaybackState,
  type ScannedRecordingFile,
} from '../../modules/recording-sync/src';
import { AnimatedBackButton } from '@/components/AnimatedBackButton';
import { KeyboardAwareContainer } from '@/components/KeyboardAwareContainer';
import { NoteInputWithVoice } from '@/components/NoteInputWithVoice';
import { useAppStyles, useAppTheme, type AppColors } from '@/context/AppThemeContext';
import { useAuth } from '@/context/AuthContext';
import { useLeads } from '@/context/LeadContext';
import { apiDownloadFile } from '@/services/api';
import { allowsContact, COURSES, validCourse, validYear } from '@/services/courses';
import {
  findLocalRecordingForCallWindow,
  findLocalRecordingForEnquiry,
  formatAudioTimeMs,
  formatEnquiryDuration,
  getEnquiryDetail,
  recordEnquiryCallbackAttempt,
  resolveEnquiryRecordingUrl,
  saveEnquiryOutcome,
  updateEnquiryStatus,
  uploadStagedEnquiryRecording,
  type EnquiryCallDetail,
  type EnquiryTimelineItem,
} from '@/services/enquiryCalls';
import { clearIgnoredIncomingPhone } from '@/services/incomingCallSync';
import { attachManualRecordingToCall } from '@/services/recordingSyncEngine';
import { safeDeleteStagedRecording } from '@/services/recordingUploads';

const OUTCOME_OPTIONS = [
  { code: 'INTERESTED', label: 'Interested', icon: '👍' },
  { code: 'CALL_BACK', label: 'Call Back', icon: '🔄' },
  { code: 'NOT_INTERESTED', label: 'Not Interested', icon: '👎' },
  { code: 'NO_ANSWER', label: 'No Answer', icon: '📵' },
  { code: 'BUSY', label: 'Busy', icon: '📞' },
  { code: 'RINGING', label: 'Ringing', icon: '🔔' },
  { code: 'NOT_REACHABLE', label: 'Not Reachable', icon: '📴' },
  { code: 'DISCONNECTED', label: 'Disconnected', icon: '🔇' },
  { code: 'WRONG_NUMBER', label: 'Wrong Number', icon: '❌' },
  { code: 'NO_CANDIDATE', label: 'No Candidate', icon: '👤' },
  { code: 'FORWARDED_CALLS', label: 'Forwarded', icon: '↗️' },
  { code: 'ALL_WAITING', label: 'Call Waiting', icon: '⏳' },
  { code: 'B2B', label: 'B2B', icon: '💼' },
];

function formatFullDateTime(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '—';
  return `${d.toLocaleDateString([], { day: '2-digit', month: 'short', year: 'numeric' })} · ${d.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  })}`;
}

export default function EnquiryDetailsScreen() {
  const styles = useAppStyles(createStyles);
  const { colors } = useAppTheme();
  const { user, token } = useAuth();
  const { refresh: refreshLeads } = useLeads();
  const params = useLocalSearchParams<{
    id?: string;
    after_call?: string;
    callback_duration?: string;
    callback_call_id?: string;
    callback_started_at?: string;
    callback_ended_at?: string;
    callback_event_id?: string;
  }>();
  const enquiryId = Number(params.id || 0);
  const activeCallbackCallId = params.callback_call_id ? Number(params.callback_call_id) : null;

  const [enquiry, setEnquiry] = useState<EnquiryCallDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Audio player state
  const [localRecordingFile, setLocalRecordingFile] = useState<ScannedRecordingFile | null>(null);
  const [audioLoading, setAudioLoading] = useState(false);
  const [audioUploading, setAudioUploading] = useState(false);
  const [playingTimelineKey, setPlayingTimelineKey] = useState<string | null>(null);
  const [attachingCallId, setAttachingCallId] = useState<number | null>(null);
  const [audioState, setAudioState] = useState<AudioPlaybackState>({
    active: false,
    playing: false,
    completed: false,
    durationMs: 0,
    positionMs: 0,
  });
  const [audioError, setAudioError] = useState<string | null>(null);
  const [barWidth, setBarWidth] = useState(1);

  // Outcome & Notes form state
  const [studentName, setStudentName] = useState('');
  const [outcome, setOutcome] = useState('');
  const [selectedCourse, setSelectedCourse] = useState('');
  const [customCourse, setCustomCourse] = useState('');
  const [admissionYear, setAdmissionYear] = useState(String(new Date().getFullYear()));
  const [notes, setNotes] = useState('');
  const [createLead, setCreateLead] = useState(false);
  const [callbackDate, setCallbackDate] = useState<Date | null>(null);
  const [pickerMode, setPickerMode] = useState<'date' | 'time' | null>(null);
  const [saving, setSaving] = useState(false);
  const [togglingStatus, setTogglingStatus] = useState(false);
  const [afterCallNotice, setAfterCallNotice] = useState<string | null>(null);
  const hydratedFormRef = useRef(false);

  const loadDetail = useCallback(async () => {
    if (!token || !enquiryId) return;
    setLoading(true);
    setErrorMsg(null);
    try {
      const detail = await getEnquiryDetail(token, enquiryId);
      setEnquiry(detail);

      if (!hydratedFormRef.current) {
        hydratedFormRef.current = true;
        setStudentName(detail.student_name || detail.caller_contact_name || '');
        setOutcome(detail.outcome || '');
        setSelectedCourse(detail.selected_course || '');
        setCustomCourse(detail.selected_course_custom || '');
        setAdmissionYear(String(detail.expected_admission_year || new Date().getFullYear()));
        setNotes(detail.notes || '');
        setCreateLead(Boolean(detail.created_lead || detail.outcome === 'INTERESTED'));
        if (detail.callback_at) {
          const parsed = new Date(detail.callback_at);
          if (!isNaN(parsed.getTime())) setCallbackDate(parsed);
        }
      }

      // If no recording on CRM yet for a RECEIVED call, check device recordings immediately
      if (!detail.has_recording && detail.call_type === 'RECEIVED' && user && Platform.OS === 'android') {
        const localMatch = await findLocalRecordingForEnquiry(user.id, detail).catch(() => null);
        setLocalRecordingFile(localMatch);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load enquiry details.');
    } finally {
      setLoading(false);
    }
  }, [token, enquiryId, user]);

  useEffect(() => {
    if (params.after_call === '1') {
      const sec = Number(params.callback_duration || 0);
      setAfterCallNotice(
        sec > 0
          ? `Callback ended (${formatEnquiryDuration(sec, 'RECEIVED')}). Select an outcome & save, or call again if needed.`
          : 'Returned from callback. Select an outcome & save, or call again.'
      );
    }
  }, [params.after_call, params.callback_duration]);

  useFocusEffect(
    useCallback(() => {
      void loadDetail();
      return () => {
        void stopNativeAudio().catch(() => {});
      };
    }, [loadDetail])
  );

  // Poll native MediaPlayer progress while playing
  useEffect(() => {
    if (!audioState.active && !audioState.playing) return;
    const timer = setInterval(() => {
      const snap = getNativeAudioPlaybackState();
      setAudioState(snap);
      if (snap.completed || !snap.active) {
        setPlayingTimelineKey(null);
      }
      if (snap.error) setAudioError(snap.error);
    }, 350);
    return () => clearInterval(timer);
  }, [audioState.active, audioState.playing]);

  const handleTogglePlayTimelineEntry = useCallback(
    async (entry: EnquiryTimelineItem) => {
      if (!token || !entry.recording_url) return;
      if (!isNativeAudioPlayerAvailable()) {
        Alert.alert('Audio Player', 'Audio playback requires the updated Android build of Vaani.');
        return;
      }
      const key = `${entry.kind}-${entry.id}`;
      setAudioError(null);

      if (playingTimelineKey === key && audioState.active) {
        const next = audioState.playing ? await pauseNativeAudio() : await resumeNativeAudio();
        setAudioState(next);
        return;
      }

      setAudioLoading(true);
      try {
        const remoteUrl = resolveEnquiryRecordingUrl(entry.recording_url);
        if (!remoteUrl) return;
        try {
          const next = await playNativeAudio(remoteUrl, `Token ${token}`);
          setPlayingTimelineKey(key);
          setAudioState(next);
        } catch {
          const FS = await import('expo-file-system/legacy');
          const dest = `${FS.cacheDirectory}timeline-audio-${entry.kind.toLowerCase()}-${entry.id}.m4a`;
          const apiPath =
            entry.kind === 'CALL'
              ? `/calls/${entry.id}/recording/`
              : `/calls/enquiries/${entry.id}/recording/`;
          await apiDownloadFile(apiPath, dest, token);
          const next = await playNativeAudio(dest, null);
          setPlayingTimelineKey(key);
          setAudioState(next);
        }
      } catch (err) {
        setAudioError(err instanceof Error ? err.message : 'Unable to play this call recording.');
      } finally {
        setAudioLoading(false);
      }
    },
    [token, playingTimelineKey, audioState.active, audioState.playing]
  );

  const handleAttachCallbackRecording = useCallback(
    async (entry: EnquiryTimelineItem, mode: 'scan' | 'pick') => {
      if (!user || !token || !enquiry || entry.kind !== 'CALL') return;
      setAttachingCallId(entry.id);
      setAudioError(null);
      try {
        let picked: ScannedRecordingFile | null = null;
        if (mode === 'scan') {
          const startedMs = new Date(entry.started_at).getTime();
          const endedIso = !isNaN(startedMs)
            ? new Date(startedMs + Math.max(0, entry.duration_seconds || 0) * 1000).toISOString()
            : entry.started_at;
          picked = await findLocalRecordingForCallWindow(user.id, {
            callId: entry.id,
            phone: enquiry.phone_number,
            leadName: enquiry.display_name,
            cachedContactName: enquiry.caller_contact_name || undefined,
            startedAt: entry.started_at,
            endedAt: endedIso,
            durationSeconds: entry.duration_seconds || 0,
          });
          if (!picked) {
            Alert.alert(
              'Recording Not Found Automatically',
              'No matching audio file was found for this callback yet. Tap Attach to pick the file manually.'
            );
            return;
          }
        } else {
          picked = await pickAudioFile().catch(() => null);
          if (!picked) return;
        }

        await attachManualRecordingToCall({
          userId: user.id,
          token,
          callId: entry.id,
          phone: enquiry.phone_number,
          leadName: enquiry.display_name,
          startedAt: entry.started_at,
          durationSeconds: entry.duration_seconds || 0,
          contentUri: picked.uri,
          displayName: picked.name,
          size: picked.size,
          lastModified: picked.lastModified,
        });
        await loadDetail();
        void refreshLeads().catch(() => {});
        Alert.alert('Recording Synced', 'Callback recording uploaded to CRM.');
      } catch (err) {
        Alert.alert('Upload Failed', err instanceof Error ? err.message : 'Could not attach callback recording.');
      } finally {
        setAttachingCallId(null);
      }
    },
    [user, token, enquiry, loadDetail, refreshLeads]
  );

  const hasPlayableAudio = Boolean(enquiry?.has_recording || localRecordingFile?.uri);

  const handleTogglePlayAudio = useCallback(async () => {
    if (!enquiry || !token) return;
    setAudioError(null);

    if (!isNativeAudioPlayerAvailable()) {
      Alert.alert('Audio Player', 'Audio playback requires the updated Android build of Vaani.');
      return;
    }

    // Toggle pause / resume if already prepared
    if (audioState.active) {
      if (audioState.playing) {
        const next = await pauseNativeAudio();
        setAudioState(next);
      } else {
        const next = await resumeNativeAudio();
        setAudioState(next);
      }
      return;
    }

    setAudioLoading(true);
    try {
      // Prefer local device content:// URI when available for zero-latency playback,
      // otherwise stream authenticated CRM URL (with automatic local download fallback).
      if (localRecordingFile?.uri) {
        const next = await playNativeAudio(localRecordingFile.uri, null);
        setAudioState(next);
        return;
      }

      const remoteUrl = resolveEnquiryRecordingUrl(enquiry.recording_url);
      if (!remoteUrl) {
        setAudioError('No audio recording found for this enquiry.');
        return;
      }

      try {
        const next = await playNativeAudio(remoteUrl, `Token ${token}`);
        setAudioState(next);
      } catch {
        // Fallback: download authenticated audio into private cache and play locally
        const FS = await import('expo-file-system/legacy');
        const dest = `${FS.cacheDirectory}enquiry-audio-${enquiry.id}.m4a`;
        const apiPath = `/calls/enquiries/${enquiry.id}/recording/`;
        await apiDownloadFile(apiPath, dest, token);
        const next = await playNativeAudio(dest, null);
        setAudioState(next);
      }
    } catch (err) {
      setAudioError(err instanceof Error ? err.message : 'Unable to play recording.');
    } finally {
      setAudioLoading(false);
    }
  }, [enquiry, token, audioState.active, audioState.playing, localRecordingFile]);

  const handleSeekRelative = useCallback(
    async (deltaMs: number) => {
      if (!audioState.active) return;
      const target = Math.max(0, Math.min(audioState.durationMs, audioState.positionMs + deltaMs));
      const next = await seekNativeAudio(target);
      setAudioState(next);
    },
    [audioState]
  );

  const handleUploadMatchedOrPickedAudio = useCallback(
    async (pickedFile: ScannedRecordingFile, sourceType: 'OEM_AUTO_SYNC' | 'MANUAL_ATTACH') => {
      if (!enquiry || !token) return;
      setAudioUploading(true);
      setAudioError(null);
      let stagedPath: string | null = null;
      try {
        const staged = await stageRecordingFile(pickedFile.uri, `enquiry_${enquiry.id}`);
        stagedPath = staged.localPath;
        const durSec =
          typeof staged.durationMs === 'number' && staged.durationMs > 0
            ? Math.max(1, Math.round(staged.durationMs / 1000))
            : enquiry.duration_seconds || 0;
        await uploadStagedEnquiryRecording({
          enquiryId: enquiry.id,
          localPath: staged.localPath,
          durationSeconds: durSec,
          token,
          sourceType,
          originalFilename: staged.originalName || pickedFile.name,
        });
        setLocalRecordingFile(pickedFile);
        await loadDetail();
        Alert.alert('Recording Synced', 'Audio recording is now attached and saved to CRM.');
      } catch (err) {
        setAudioError(err instanceof Error ? err.message : 'Could not attach recording.');
      } finally {
        if (stagedPath) safeDeleteStagedRecording(stagedPath);
        setAudioUploading(false);
      }
    },
    [enquiry, token, loadDetail]
  );

  const handleFindOrAttachRecording = useCallback(
    async (mode: 'scan' | 'pick') => {
      if (!enquiry || !user) return;
      if (mode === 'scan') {
        setAudioUploading(true);
        try {
          const found = await findLocalRecordingForEnquiry(user.id, enquiry);
          if (!found) {
            Alert.alert(
              'Recording Not Found Automatically',
              'No matching call recording file was found in your phone recorder folder. You can tap “Attach Audio” to choose the file manually.'
            );
            return;
          }
          await handleUploadMatchedOrPickedAudio(found, 'OEM_AUTO_SYNC');
        } finally {
          setAudioUploading(false);
        }
        return;
      }

      const picked = await pickAudioFile().catch(() => null);
      if (picked) {
        await handleUploadMatchedOrPickedAudio(picked, 'MANUAL_ATTACH');
      }
    },
    [enquiry, user, handleUploadMatchedOrPickedAudio]
  );

  const handleCallNumber = useCallback(async () => {
    if (!enquiry || !token) return;
    await stopNativeAudio().catch(() => {});
    try {
      const updated = await recordEnquiryCallbackAttempt(token, enquiry.id);
      setEnquiry((prev) => (prev ? { ...prev, ...updated } : prev));
    } catch {
      // proceed with dialer even if attempt counter hits transient network issue
    }
    router.push({
      pathname: '/dialer' as never,
      params: {
        direct: '1',
        phone_number: enquiry.phone_number,
        name: studentName.trim() || enquiry.display_name,
        enquiry_id: String(enquiry.id),
      },
    });
  }, [enquiry, token, studentName]);

  const handleOpenWhatsApp = useCallback(() => {
    if (!enquiry) return;
    const digits = enquiry.phone_number.replace(/[^0-9]/g, '');
    const waPhone = digits.length === 10 ? `91${digits}` : digits;
    void Linking.openURL(`https://wa.me/${waPhone}`).catch(() => {
      Alert.alert('WhatsApp', 'Could not open WhatsApp on this device.');
    });
  }, [enquiry]);

  const setQuickCallback = useCallback((hoursFromNow?: number, tomorrowHour?: number) => {
    const dt = new Date();
    if (typeof hoursFromNow === 'number') {
      dt.setHours(dt.getHours() + hoursFromNow);
      dt.setSeconds(0, 0);
    } else if (typeof tomorrowHour === 'number') {
      dt.setDate(dt.getDate() + 1);
      dt.setHours(tomorrowHour, 0, 0, 0);
    }
    setCallbackDate(dt);
  }, []);

  const canSaveOutcome = useMemo(() => {
    if (!outcome) return false;
    if (outcome === 'CALL_BACK' && !callbackDate) return false;
    if (outcome === 'INTERESTED') {
      if (!validCourse(selectedCourse, customCourse)) return false;
      if (!validYear(admissionYear)) return false;
    }
    return true;
  }, [outcome, callbackDate, selectedCourse, customCourse, admissionYear]);

  const handleSaveOutcome = useCallback(async () => {
    if (!enquiry || !token) return;
    if (!outcome) {
      Alert.alert('Select Outcome', 'Please choose a call outcome before saving.');
      return;
    }
    if (outcome === 'CALL_BACK' && !callbackDate) {
      Alert.alert('Follow-up Needed', 'Please pick a callback date and time for Call Back outcome.');
      return;
    }
    if (outcome === 'INTERESTED') {
      if (!validCourse(selectedCourse, customCourse)) {
        Alert.alert('Course Required', 'Please select a course for an Interested enquiry.');
        return;
      }
      if (!validYear(admissionYear)) {
        Alert.alert('Admission Year Required', 'Enter a valid 4-digit admission year.');
        return;
      }
    }

    setSaving(true);
    try {
      // Upload matched local recording before saving outcome so it mirrors to CallRecording automatically
      if (!enquiry.has_recording && localRecordingFile) {
        await handleUploadMatchedOrPickedAudio(localRecordingFile, 'OEM_AUTO_SYNC').catch(() => {});
      }

      const willCreateLead = createLead || outcome === 'INTERESTED';
      const parsedCbDur = params.callback_duration ? Number(params.callback_duration) : null;
      const res = await saveEnquiryOutcome(token, enquiry.id, {
        outcome,
        notes: notes.trim(),
        student_name: studentName.trim(),
        selected_course: selectedCourse || null,
        selected_course_custom: selectedCourse === 'OTHERS' ? customCourse.trim() : '',
        expected_admission_year: outcome === 'INTERESTED' ? Number(admissionYear) : null,
        callback_at: allowsContact(outcome) && callbackDate ? callbackDate.toISOString() : null,
        create_lead: willCreateLead,
        ...(activeCallbackCallId && Number.isFinite(activeCallbackCallId) ? { call_id: activeCallbackCallId } : {}),
        ...(!activeCallbackCallId && params.callback_started_at
          ? {
              callback_started_at: params.callback_started_at,
              callback_ended_at: params.callback_ended_at || params.callback_started_at,
              callback_duration_seconds: parsedCbDur !== null && Number.isFinite(parsedCbDur) ? Math.max(0, parsedCbDur) : 0,
              callback_client_event_id: params.callback_event_id || null,
            }
          : {}),
        resolve_related_missed: true,
      });

      if (user) {
        void clearIgnoredIncomingPhone(user.id, enquiry.phone_number).catch(() => {});
      }
      setEnquiry((prev) => (prev ? { ...prev, ...res.enquiry } : prev));
      void refreshLeads().catch(() => {});
      await loadDetail();

      const msgParts = ['Enquiry outcome saved.'];
      if (res.lead_created) msgParts.push('New CRM Lead created & assigned to you.');
      if (res.followup_id) msgParts.push('Follow-up scheduled.');
      if (res.resolved_related_count > 0) {
        msgParts.push(`Cleared ${res.resolved_related_count} earlier missed call(s) from this number.`);
      }

      Alert.alert('Saved', msgParts.join('\n'), [
        ...(res.lead_id
          ? [
              {
                text: 'View Lead',
                onPress: () =>
                  router.push({ pathname: '/lead-details' as never, params: { id: String(res.lead_id) } }),
              },
            ]
          : []),
        { text: 'Back to Enquiries', onPress: () => router.back() },
      ]);
    } catch (err) {
      Alert.alert('Could Not Save', err instanceof Error ? err.message : 'Please try again.');
    } finally {
      setSaving(false);
    }
  }, [
    enquiry,
    token,
    outcome,
    callbackDate,
    selectedCourse,
    customCourse,
    admissionYear,
    notes,
    studentName,
    createLead,
    localRecordingFile,
    handleUploadMatchedOrPickedAudio,
    refreshLeads,
    loadDetail,
    user,
    activeCallbackCallId,
    params.callback_started_at,
    params.callback_ended_at,
    params.callback_duration,
    params.callback_event_id,
  ]);

  const handleToggleIgnore = useCallback(async () => {
    if (!enquiry || !token) return;
    const isIgnored = enquiry.status === 'IGNORED';
    setTogglingStatus(true);
    try {
      const updated = await updateEnquiryStatus(
        token,
        enquiry.id,
        isIgnored ? 'PENDING' : 'IGNORED',
        isIgnored ? undefined : 'Personal / Not an enquiry'
      );
      setEnquiry((prev) => (prev ? { ...prev, ...updated } : prev));
      if (!isIgnored) {
        Alert.alert('Ignored', 'Marked as Not an Enquiry. You can restore it anytime from the Ignored filter.');
      }
    } catch (err) {
      Alert.alert('Error', err instanceof Error ? err.message : 'Could not update status.');
    } finally {
      setTogglingStatus(false);
    }
  }, [enquiry, token]);

  if (loading && !enquiry) {
    return (
      <SafeAreaView style={styles.container}>
        <View style={styles.center}>
          <ActivityIndicator size="large" color={colors.primary} />
          <Text style={styles.mutedText}>Loading enquiry details...</Text>
        </View>
      </SafeAreaView>
    );
  }

  if (!enquiry) {
    return (
      <SafeAreaView style={styles.container}>
        <View style={styles.topBar}>
          <AnimatedBackButton onPress={() => router.back()} />
          <Text style={styles.topTitle}>Enquiry Details</Text>
          <View style={{ width: 40 }} />
        </View>
        <View style={styles.center}>
          <Text style={styles.errorText}>{errorMsg || 'Enquiry call not found.'}</Text>
          <Pressable style={styles.primaryBtn} onPress={() => void loadDetail()}>
            <Text style={styles.primaryBtnText}>Retry</Text>
          </Pressable>
        </View>
      </SafeAreaView>
    );
  }

  const isReceived = enquiry.call_type === 'RECEIVED';
  const progressRatio =
    audioState.durationMs > 0 ? Math.min(1, audioState.positionMs / audioState.durationMs) : 0;
  const displayAudioDuration =
    audioState.durationMs > 0
      ? formatAudioTimeMs(audioState.durationMs)
      : enquiry.recording_duration_display || enquiry.duration_display;
  const callBtnLabel =
    enquiry.callback_attempts === 0
      ? '📞 Call Now'
      : enquiry.callback_attempts === 1
      ? '📞 Call Again (2nd Call)'
      : `📞 Call Again (${enquiry.callback_attempts + 1}th Call)`;

  return (
    <SafeAreaView style={styles.container} edges={['top', 'bottom']}>
      {/* Top Bar */}
      <View style={styles.topBar}>
        <AnimatedBackButton onPress={() => router.back()} />
        <Text style={styles.topTitle}>Enquiry Details</Text>
        <View
          style={[
            styles.topStatusPill,
            {
              backgroundColor:
                enquiry.status === 'RESOLVED'
                  ? colors.successSoft
                  : enquiry.status === 'IGNORED'
                  ? colors.surfaceMuted
                  : colors.warningSoft,
            },
          ]}
        >
          <Text
            style={[
              styles.topStatusText,
              {
                color:
                  enquiry.status === 'RESOLVED'
                    ? colors.success
                    : enquiry.status === 'IGNORED'
                    ? colors.muted
                    : colors.warning,
              },
            ]}
          >
            {enquiry.status_display}
          </Text>
        </View>
      </View>

      <KeyboardAwareContainer contentContainerStyle={styles.scrollContent}>
        {/* Returned-from-callback banner */}
        {afterCallNotice ? (
          <View style={styles.afterCallBanner}>
            <Text style={styles.afterCallText}>✅ {afterCallNotice}</Text>
            <Pressable onPress={() => setAfterCallNotice(null)}>
              <Text style={styles.afterCallClose}>✕</Text>
            </Pressable>
          </View>
        ) : null}

        {/* 1. Hero Contact & Call Metadata Card */}
        <View style={styles.card}>
          <View style={styles.heroHeader}>
            <View style={{ flex: 1 }}>
              <Text style={styles.heroName}>{enquiry.display_name}</Text>
              <Text style={styles.heroPhone}>{enquiry.phone_number}</Text>
            </View>
            <View
              style={[
                styles.typeBadge,
                { backgroundColor: isReceived ? colors.successSoft : colors.dangerSoft },
              ]}
            >
              <Text
                style={[
                  styles.typeBadgeText,
                  { color: isReceived ? colors.success : colors.danger },
                ]}
              >
                {isReceived ? '↙ Received' : '📵 Missed'}
              </Text>
            </View>
          </View>

          <View style={styles.metaGrid}>
            <View style={styles.metaTile}>
              <Text style={styles.metaTileLabel}>DATE &amp; TIME</Text>
              <Text style={styles.metaTileValue}>{formatFullDateTime(enquiry.started_at)}</Text>
            </View>
            <View style={styles.metaTile}>
              <Text style={styles.metaTileLabel}>DURATION</Text>
              <Text style={styles.metaTileValue}>
                {formatEnquiryDuration(enquiry.duration_seconds, enquiry.call_type)}
              </Text>
            </View>
            <View style={styles.metaTile}>
              <Text style={styles.metaTileLabel}>CALLBACKS MADE</Text>
              <Text style={styles.metaTileValue}>
                {enquiry.callback_attempts} time{enquiry.callback_attempts === 1 ? '' : 's'}
              </Text>
            </View>
            <View style={styles.metaTile}>
              <Text style={styles.metaTileLabel}>OUTCOME</Text>
              <Text style={styles.metaTileValue}>{enquiry.outcome_display || 'Pending'}</Text>
            </View>
          </View>

          {enquiry.created_lead ? (
            <Pressable
              style={styles.leadLinkBanner}
              onPress={() =>
                router.push({
                  pathname: '/lead-details' as never,
                  params: { id: String(enquiry.created_lead) },
                })
              }
            >
              <Text style={styles.leadLinkText}>
                ★ Saved as CRM Lead #{enquiry.created_lead} ({enquiry.created_lead_name || enquiry.display_name})
              </Text>
              <Text style={styles.leadLinkArrow}>Open ›</Text>
            </Pressable>
          ) : null}

          {/* Call Again & WhatsApp Row */}
          <View style={styles.actionRow}>
            <Pressable style={styles.callPrimaryBtn} onPress={() => void handleCallNumber()}>
              <Text style={styles.callPrimaryBtnText}>{callBtnLabel}</Text>
            </Pressable>
            <Pressable style={styles.waBtn} onPress={handleOpenWhatsApp}>
              <Text style={styles.waBtnText}>💬 WhatsApp</Text>
            </Pressable>
          </View>
        </View>

        {/* 2. Call Recording Player Card */}
        <View style={styles.card}>
          <View style={styles.sectionHeadRow}>
            <Text style={styles.sectionTitle}>🎙️ Call Recording</Text>
            {enquiry.has_recording ? (
              <Text style={styles.syncedTag}>Synced to CRM</Text>
            ) : localRecordingFile ? (
              <Text style={[styles.syncedTag, { color: colors.warning }]}>Found on Phone</Text>
            ) : null}
          </View>

          {hasPlayableAudio ? (
            <View style={styles.playerBox}>
              <View style={styles.playerControls}>
                <Pressable
                  onPress={() => void handleSeekRelative(-10_000)}
                  style={styles.skipBtn}
                  disabled={!audioState.active}
                >
                  <Text style={styles.skipBtnText}>-10s</Text>
                </Pressable>

                <Pressable
                  onPress={() => void handleTogglePlayAudio()}
                  disabled={audioLoading}
                  style={styles.playCircleBtn}
                >
                  {audioLoading ? (
                    <ActivityIndicator size="small" color={colors.onPrimary} />
                  ) : (
                    <Text style={styles.playCircleText}>{audioState.playing ? '⏸' : '▶'}</Text>
                  )}
                </Pressable>

                <Pressable
                  onPress={() => void handleSeekRelative(10_000)}
                  style={styles.skipBtn}
                  disabled={!audioState.active}
                >
                  <Text style={styles.skipBtnText}>+10s</Text>
                </Pressable>
              </View>

              <Pressable
                onLayout={(e) => setBarWidth(Math.max(1, e.nativeEvent.layout.width))}
                onPress={(e) => {
                  if (!audioState.active || audioState.durationMs <= 0) return;
                  const ratio = Math.max(0, Math.min(1, e.nativeEvent.locationX / barWidth));
                  void seekNativeAudio(Math.round(ratio * audioState.durationMs));
                }}
                style={styles.progressTrack}
              >
                <View style={[styles.progressFill, { width: `${Math.round(progressRatio * 100)}%` }]} />
              </Pressable>

              <View style={styles.timerRow}>
                <Text style={styles.timerText}>{formatAudioTimeMs(audioState.positionMs)}</Text>
                <Text style={styles.timerText}>{displayAudioDuration}</Text>
              </View>

              {!enquiry.has_recording && localRecordingFile ? (
                <Pressable
                  disabled={audioUploading}
                  onPress={() => void handleUploadMatchedOrPickedAudio(localRecordingFile, 'OEM_AUTO_SYNC')}
                  style={styles.secondarySmallBtn}
                >
                  <Text style={styles.secondarySmallBtnText}>
                    {audioUploading ? 'Uploading recording...' : '☁ Upload Recording to CRM'}
                  </Text>
                </Pressable>
              ) : null}
            </View>
          ) : (
            <View style={styles.noAudioBox}>
              <Text style={styles.mutedText}>
                {isReceived
                  ? 'No recording attached yet. Auto-find from your phone or attach an audio file manually.'
                  : 'Missed calls have no incoming audio. Call back above, then save the outcome below.'}
              </Text>
              {Platform.OS === 'android' ? (
                <View style={styles.attachRow}>
                  <Pressable
                    disabled={audioUploading}
                    onPress={() => void handleFindOrAttachRecording('scan')}
                    style={styles.secondarySmallBtn}
                  >
                    <Text style={styles.secondarySmallBtnText}>
                      {audioUploading ? 'Searching...' : '🔍 Auto-Find Audio'}
                    </Text>
                  </Pressable>
                  <Pressable
                    disabled={audioUploading}
                    onPress={() => void handleFindOrAttachRecording('pick')}
                    style={styles.secondarySmallBtn}
                  >
                    <Text style={styles.secondarySmallBtnText}>📎 Attach Audio</Text>
                  </Pressable>
                </View>
              ) : null}
            </View>
          )}
          {audioError ? <Text style={styles.errorSmall}>{audioError}</Text> : null}
        </View>

        {/* 3. Call Outcome, Notes & Save Card */}
        <View style={styles.card}>
          <Text style={styles.sectionTitle}>📝 Outcome &amp; Notes</Text>

          <Text style={styles.fieldLabel}>Student / Contact Name</Text>
          <TextInput
            value={studentName}
            onChangeText={setStudentName}
            placeholder="Enter student / caller name (optional)"
            placeholderTextColor={colors.placeholder}
            style={styles.input}
          />

          <Text style={[styles.fieldLabel, { marginTop: 12 }]}>Select Call Outcome *</Text>
          <View style={styles.outcomeGrid}>
            {OUTCOME_OPTIONS.map((opt) => {
              const selected = outcome === opt.code;
              return (
                <Pressable
                  key={opt.code}
                  onPress={() => {
                    setOutcome(opt.code);
                    if (opt.code === 'INTERESTED') {
                      setCreateLead(true);
                    }
                    if (!allowsContact(opt.code)) {
                      setCallbackDate(null);
                    }
                  }}
                  style={[styles.outcomeChip, selected && styles.outcomeChipSelected]}
                >
                  <Text style={styles.outcomeChipIcon}>{opt.icon}</Text>
                  <Text
                    style={[styles.outcomeChipLabel, selected && styles.outcomeChipLabelSelected]}
                    numberOfLines={1}
                  >
                    {opt.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {/* Save as CRM Lead Switch */}
          <View style={styles.switchRow}>
            <View style={{ flex: 1, paddingRight: 10 }}>
              <Text style={styles.switchTitle}>Save as New CRM Lead</Text>
              <Text style={styles.switchSub}>
                {outcome === 'INTERESTED'
                  ? 'Automatically enabled for Interested enquiries'
                  : 'Adds this caller into your assigned CRM Leads directory'}
              </Text>
            </View>
            <Switch
              value={createLead || outcome === 'INTERESTED'}
              disabled={outcome === 'INTERESTED' || Boolean(enquiry.created_lead)}
              onValueChange={setCreateLead}
              trackColor={{ false: colors.border, true: colors.primary }}
            />
          </View>

          {/* Course & Admission Year (shown for Interested or Save as Lead) */}
          {outcome === 'INTERESTED' || createLead ? (
            <View style={styles.subSection}>
              <Text style={styles.fieldLabel}>
                Preferred Course {outcome === 'INTERESTED' ? '*' : '(Optional)'}
              </Text>
              <View style={styles.courseWrap}>
                {COURSES.map(([code, label]) => {
                  const active = selectedCourse === code;
                  return (
                    <Pressable
                      key={code}
                      onPress={() => setSelectedCourse(code)}
                      style={[styles.courseChip, active && styles.courseChipActive]}
                    >
                      <Text style={[styles.courseChipText, active && styles.courseChipTextActive]}>
                        {label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
              {selectedCourse === 'OTHERS' ? (
                <TextInput
                  value={customCourse}
                  onChangeText={setCustomCourse}
                  placeholder="Enter custom course name"
                  placeholderTextColor={colors.placeholder}
                  style={[styles.input, { marginTop: 8 }]}
                />
              ) : null}

              {outcome === 'INTERESTED' ? (
                <>
                  <Text style={[styles.fieldLabel, { marginTop: 10 }]}>Expected Admission Year *</Text>
                  <TextInput
                    value={admissionYear}
                    onChangeText={(t) => setAdmissionYear(t.replace(/[^0-9]/g, '').slice(0, 4))}
                    keyboardType="number-pad"
                    placeholder="e.g. 2026"
                    placeholderTextColor={colors.placeholder}
                    style={styles.input}
                  />
                </>
              ) : null}
            </View>
          ) : null}

          {/* Follow-up / Callback Scheduler */}
          {outcome && allowsContact(outcome) ? (
            <View style={styles.subSection}>
              <Text style={styles.fieldLabel}>
                Callback / Follow-up Schedule {outcome === 'CALL_BACK' ? '*' : '(Optional)'}
              </Text>
              <View style={styles.quickPresetsRow}>
                <Pressable style={styles.presetChip} onPress={() => setQuickCallback(1)}>
                  <Text style={styles.presetChipText}>+1 hr</Text>
                </Pressable>
                <Pressable style={styles.presetChip} onPress={() => setQuickCallback(3)}>
                  <Text style={styles.presetChipText}>+3 hrs</Text>
                </Pressable>
                <Pressable style={styles.presetChip} onPress={() => setQuickCallback(undefined, 10)}>
                  <Text style={styles.presetChipText}>Tmrw 10 AM</Text>
                </Pressable>
                <Pressable style={styles.presetChip} onPress={() => setQuickCallback(undefined, 16)}>
                  <Text style={styles.presetChipText}>Tmrw 4 PM</Text>
                </Pressable>
              </View>

              <View style={styles.pickerRow}>
                <Pressable
                  style={styles.pickerBtn}
                  onPress={() => setPickerMode('date')}
                >
                  <Text style={styles.pickerBtnText}>
                    📅 {callbackDate ? callbackDate.toLocaleDateString() : 'Pick Date'}
                  </Text>
                </Pressable>
                <Pressable
                  style={styles.pickerBtn}
                  onPress={() => setPickerMode('time')}
                >
                  <Text style={styles.pickerBtnText}>
                    🕒{' '}
                    {callbackDate
                      ? callbackDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                      : 'Pick Time'}
                  </Text>
                </Pressable>
                {callbackDate ? (
                  <Pressable style={styles.clearDateBtn} onPress={() => setCallbackDate(null)}>
                    <Text style={styles.clearDateText}>✕</Text>
                  </Pressable>
                ) : null}
              </View>

              {pickerMode ? (
                <DateTimePicker
                  value={callbackDate || new Date(Date.now() + 3600_000)}
                  mode={pickerMode}
                  minimumDate={new Date()}
                  onChange={(_, chosen) => {
                    const currentMode = pickerMode;
                    setPickerMode(null);
                    if (!chosen) return;
                    setCallbackDate((prev) => {
                      const base = prev ? new Date(prev) : new Date(chosen);
                      if (currentMode === 'date') {
                        base.setFullYear(chosen.getFullYear(), chosen.getMonth(), chosen.getDate());
                      } else {
                        base.setHours(chosen.getHours(), chosen.getMinutes(), 0, 0);
                      }
                      return base;
                    });
                  }}
                />
              ) : null}
            </View>
          ) : null}

          {/* Voice-enabled Notes */}
          <View style={{ marginTop: 12 }}>
            <NoteInputWithVoice
              label="Call Notes (Type or Speak)"
              value={notes}
              onChangeText={setNotes}
              placeholder="Write or speak enquiry details, course asked, fees discussed..."
            />
          </View>

          <Pressable
            disabled={saving || !canSaveOutcome}
            onPress={() => void handleSaveOutcome()}
            style={[
              styles.saveBtn,
              (!canSaveOutcome || saving) && { opacity: 0.55 },
            ]}
          >
            {saving ? (
              <ActivityIndicator size="small" color={colors.onPrimary} />
            ) : (
              <Text style={styles.saveBtnText}>💾 Save Outcome</Text>
            )}
          </Pressable>

          <Pressable
            disabled={togglingStatus}
            onPress={() => void handleToggleIgnore()}
            style={styles.ignoreBtn}
          >
            <Text style={styles.ignoreBtnText}>
              {togglingStatus
                ? 'Updating...'
                : enquiry.status === 'IGNORED'
                ? '↩ Restore to Active Enquiries'
                : '🚫 Not an Enquiry (Ignore Personal / Spam)'}
            </Text>
          </Pressable>
        </View>

        {/* 4. Call History Timeline for Same Number */}
        {enquiry.call_history_for_number && enquiry.call_history_for_number.length > 0 ? (
          <View style={styles.card}>
            <View style={styles.sectionHeadRow}>
              <Text style={styles.sectionTitle}>📋 Call History ({enquiry.phone_number})</Text>
              <Text style={styles.syncedTag}>
                {enquiry.total_calls_count ?? enquiry.call_history_for_number.length} calls ·{' '}
                {enquiry.connected_calls_count ?? 0} connected
              </Text>
            </View>
            {enquiry.call_history_for_number.map((entry) => {
              const rowKey = `${entry.kind}-${entry.id}`;
              const isRowPlaying = playingTimelineKey === rowKey && audioState.active && audioState.playing;
              const isAttaching = entry.kind === 'CALL' && attachingCallId === entry.id;
              return (
                <View
                  key={rowKey}
                  style={[styles.timelineRow, entry.is_current && styles.timelineRowCurrent]}
                >
                  <View style={{ flex: 1 }}>
                    <Text style={styles.timelineTitle}>
                      {entry.call_type === 'MISSED'
                        ? '📵 Missed'
                        : entry.call_type === 'RECEIVED' || entry.call_type === 'INBOUND'
                        ? '↙ Incoming'
                        : '↗ Outgoing Callback'}{' '}
                      {entry.is_current ? '(This Call)' : ''}
                    </Text>
                    <Text style={styles.timelineMeta}>
                      {formatFullDateTime(entry.started_at)} · {entry.duration_display}
                      {entry.outcome_display ? ` · ${entry.outcome_display}` : ''}
                    </Text>
                    {entry.notes ? (
                      <Text style={styles.timelineNotes} numberOfLines={2}>
                        {entry.notes}
                      </Text>
                    ) : null}
                  </View>
                  {entry.has_recording && entry.recording_url ? (
                    <Pressable
                      onPress={() => void handleTogglePlayTimelineEntry(entry)}
                      style={styles.timelinePlayBtn}
                      accessibilityRole="button"
                      accessibilityLabel={isRowPlaying ? 'Pause call recording' : 'Play call recording'}
                    >
                      <Text style={styles.timelinePlayText}>{isRowPlaying ? '⏸' : '▶'} 🎙</Text>
                    </Pressable>
                  ) : entry.kind === 'CALL' && Platform.OS === 'android' ? (
                    <View style={{ flexDirection: 'row', gap: 6 }}>
                      <Pressable
                        disabled={isAttaching}
                        onPress={() => void handleAttachCallbackRecording(entry, 'scan')}
                        style={styles.timelineMiniBtn}
                      >
                        {isAttaching ? (
                          <ActivityIndicator size="small" color={colors.primary} />
                        ) : (
                          <Text style={styles.timelineMiniBtnText}>🔍 Find</Text>
                        )}
                      </Pressable>
                      <Pressable
                        disabled={isAttaching}
                        onPress={() => void handleAttachCallbackRecording(entry, 'pick')}
                        style={styles.timelineMiniBtn}
                      >
                        <Text style={styles.timelineMiniBtnText}>📎</Text>
                      </Pressable>
                    </View>
                  ) : null}
                </View>
              );
            })}
          </View>
        ) : null}
      </KeyboardAwareContainer>
    </SafeAreaView>
  );
}

const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    container: { flex: 1, backgroundColor: colors.background },
    center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 12 },
    topBar: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: 14,
      paddingVertical: 10,
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
      backgroundColor: colors.surface,
    },
    topTitle: { fontSize: 17, fontWeight: '800', color: colors.text },
    topStatusPill: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999 },
    topStatusText: { fontSize: 11.5, fontWeight: '700' },
    scrollContent: { padding: 14, paddingBottom: 42 },
    afterCallBanner: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      backgroundColor: colors.successSoft,
      borderColor: colors.success,
      borderWidth: 1,
      borderRadius: 12,
      paddingHorizontal: 12,
      paddingVertical: 10,
      marginBottom: 12,
      gap: 8,
    },
    afterCallText: { flex: 1, fontSize: 12.5, fontWeight: '700', color: colors.success },
    afterCallClose: { fontSize: 14, fontWeight: '800', color: colors.success, paddingHorizontal: 4 },
    card: {
      backgroundColor: colors.surface,
      borderRadius: 16,
      padding: 15,
      marginBottom: 14,
      borderWidth: 1,
      borderColor: colors.border,
    },
    heroHeader: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      justifyContent: 'space-between',
      gap: 10,
      marginBottom: 12,
    },
    heroName: { fontSize: 20, fontWeight: '800', color: colors.text },
    heroPhone: { fontSize: 14, color: colors.muted, marginTop: 2, fontWeight: '600' },
    typeBadge: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999 },
    typeBadgeText: { fontSize: 12, fontWeight: '700' },
    metaGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 12 },
    metaTile: {
      width: '48%',
      backgroundColor: colors.surfaceMuted,
      borderRadius: 11,
      padding: 10,
    },
    metaTileLabel: { fontSize: 10, fontWeight: '700', color: colors.muted, letterSpacing: 0.4 },
    metaTileValue: { fontSize: 13, fontWeight: '700', color: colors.text, marginTop: 3 },
    leadLinkBanner: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      padding: 10,
      borderRadius: 10,
      backgroundColor: colors.successSoft,
      marginBottom: 12,
    },
    leadLinkText: { flex: 1, fontSize: 12.5, fontWeight: '700', color: colors.success },
    leadLinkArrow: { fontSize: 12.5, fontWeight: '800', color: colors.success },
    actionRow: { flexDirection: 'row', gap: 10 },
    callPrimaryBtn: {
      flex: 1.4,
      backgroundColor: colors.primary,
      borderRadius: 12,
      paddingVertical: 13,
      alignItems: 'center',
      justifyContent: 'center',
    },
    callPrimaryBtnText: { color: colors.onPrimary, fontSize: 14, fontWeight: '800' },
    waBtn: {
      flex: 1,
      backgroundColor: colors.successSoft,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: colors.success,
      paddingVertical: 13,
      alignItems: 'center',
      justifyContent: 'center',
    },
    waBtnText: { color: colors.success, fontSize: 13.5, fontWeight: '800' },
    sectionHeadRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginBottom: 10,
    },
    sectionTitle: { fontSize: 15.5, fontWeight: '800', color: colors.text, marginBottom: 10 },
    syncedTag: { fontSize: 11.5, fontWeight: '700', color: colors.success },
    playerBox: {
      backgroundColor: colors.surfaceMuted,
      borderRadius: 13,
      padding: 14,
    },
    playerControls: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 20,
      marginBottom: 12,
    },
    playCircleBtn: {
      width: 54,
      height: 54,
      borderRadius: 27,
      backgroundColor: colors.primary,
      alignItems: 'center',
      justifyContent: 'center',
    },
    playCircleText: { fontSize: 22, color: colors.onPrimary, fontWeight: '800' },
    skipBtn: {
      paddingHorizontal: 13,
      paddingVertical: 8,
      borderRadius: 10,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
    },
    skipBtnText: { fontSize: 12.5, fontWeight: '700', color: colors.text },
    progressTrack: {
      height: 10,
      borderRadius: 999,
      backgroundColor: colors.border,
      overflow: 'hidden',
    },
    progressFill: {
      height: '100%',
      backgroundColor: colors.primary,
      borderRadius: 999,
    },
    timerRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      marginTop: 6,
    },
    timerText: { fontSize: 11.5, fontWeight: '700', color: colors.muted },
    noAudioBox: { gap: 10 },
    attachRow: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
    secondarySmallBtn: {
      paddingHorizontal: 12,
      paddingVertical: 9,
      borderRadius: 10,
      backgroundColor: colors.accentSoft,
      alignItems: 'center',
      marginTop: 8,
    },
    secondarySmallBtnText: { fontSize: 12.5, fontWeight: '700', color: colors.primary },
    errorSmall: { fontSize: 12, color: colors.danger, marginTop: 8, fontWeight: '600' },
    fieldLabel: { fontSize: 12.5, fontWeight: '700', color: colors.secondary, marginBottom: 6 },
    input: {
      backgroundColor: colors.surfaceMuted,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 11,
      paddingHorizontal: 12,
      paddingVertical: 10,
      fontSize: 14,
      color: colors.text,
    },
    outcomeGrid: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 8,
    },
    outcomeChip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      paddingHorizontal: 11,
      paddingVertical: 8,
      borderRadius: 10,
      backgroundColor: colors.surfaceMuted,
      borderWidth: 1,
      borderColor: colors.border,
    },
    outcomeChipSelected: {
      backgroundColor: colors.primary,
      borderColor: colors.primary,
    },
    outcomeChipIcon: { fontSize: 13 },
    outcomeChipLabel: { fontSize: 12.5, fontWeight: '700', color: colors.text },
    outcomeChipLabelSelected: { color: colors.onPrimary },
    switchRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginTop: 14,
      padding: 11,
      borderRadius: 12,
      backgroundColor: colors.surfaceMuted,
    },
    switchTitle: { fontSize: 13.5, fontWeight: '700', color: colors.text },
    switchSub: { fontSize: 11.5, color: colors.muted, marginTop: 2 },
    subSection: {
      marginTop: 12,
      padding: 12,
      borderRadius: 12,
      backgroundColor: colors.surfaceMuted,
      borderWidth: 1,
      borderColor: colors.border,
    },
    courseWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
    courseChip: {
      paddingHorizontal: 10,
      paddingVertical: 6,
      borderRadius: 8,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
    },
    courseChipActive: { backgroundColor: colors.primary, borderColor: colors.primary },
    courseChipText: { fontSize: 12, fontWeight: '700', color: colors.text },
    courseChipTextActive: { color: colors.onPrimary },
    quickPresetsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 8 },
    presetChip: {
      paddingHorizontal: 10,
      paddingVertical: 6,
      borderRadius: 8,
      backgroundColor: colors.accentSoft,
    },
    presetChipText: { fontSize: 11.5, fontWeight: '700', color: colors.primary },
    pickerRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    pickerBtn: {
      flex: 1,
      paddingVertical: 10,
      paddingHorizontal: 10,
      borderRadius: 10,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      alignItems: 'center',
    },
    pickerBtnText: { fontSize: 12.5, fontWeight: '700', color: colors.text },
    clearDateBtn: {
      paddingHorizontal: 10,
      paddingVertical: 10,
      borderRadius: 10,
      backgroundColor: colors.dangerSoft,
    },
    clearDateText: { fontSize: 13, fontWeight: '800', color: colors.danger },
    saveBtn: {
      marginTop: 14,
      backgroundColor: colors.primary,
      borderRadius: 13,
      paddingVertical: 14,
      alignItems: 'center',
      justifyContent: 'center',
    },
    saveBtnText: { fontSize: 15, fontWeight: '800', color: colors.onPrimary },
    ignoreBtn: {
      marginTop: 10,
      paddingVertical: 11,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: colors.border,
      alignItems: 'center',
    },
    ignoreBtnText: { fontSize: 13, fontWeight: '700', color: colors.muted },
    timelineRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      padding: 10,
      borderRadius: 10,
      backgroundColor: colors.surfaceMuted,
      marginBottom: 8,
    },
    timelineRowCurrent: {
      borderWidth: 1,
      borderColor: colors.primary,
      backgroundColor: colors.accentSoft,
    },
    timelineTitle: { fontSize: 13, fontWeight: '700', color: colors.text },
    timelineMeta: { fontSize: 11.5, color: colors.muted, marginTop: 2 },
    timelineNotes: { fontSize: 12, color: colors.secondary, marginTop: 4 },
    timelineAudioIcon: { fontSize: 16 },
    timelinePlayBtn: {
      paddingHorizontal: 10,
      paddingVertical: 6,
      borderRadius: 999,
      backgroundColor: colors.primary,
      alignItems: 'center',
      justifyContent: 'center',
    },
    timelinePlayText: { fontSize: 12, fontWeight: '800', color: colors.onPrimary },
    timelineMiniBtn: {
      paddingHorizontal: 8,
      paddingVertical: 6,
      borderRadius: 8,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      alignItems: 'center',
      justifyContent: 'center',
    },
    timelineMiniBtnText: { fontSize: 11.5, fontWeight: '700', color: colors.primary },
    mutedText: { fontSize: 13, color: colors.muted, lineHeight: 19 },
    errorText: { fontSize: 14, color: colors.danger, textAlign: 'center', fontWeight: '600' },
    primaryBtn: {
      backgroundColor: colors.primary,
      paddingHorizontal: 20,
      paddingVertical: 11,
      borderRadius: 10,
    },
    primaryBtnText: { color: colors.onPrimary, fontWeight: '700' },
  });
