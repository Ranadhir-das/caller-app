import { useEffect, useState } from 'react';
import { courseLabel } from '@/services/courses';
import { useAuth } from '@/context/AuthContext';
import { apiDownloadFile, apiRequest, CRM_BASE_URL } from '@/services/api';
import { launchWhatsAppHandoff } from '@/services/whatsapp';
import { useAppStyles, type AppColors } from '@/context/AppThemeContext';
import { router, useLocalSearchParams } from 'expo-router';
import { ActivityIndicator, Alert, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  getNativeAudioPlaybackState,
  isNativeAudioPlayerAvailable,
  isRecordingSyncNativeAvailable,
  pauseNativeAudio,
  pickAudioFile,
  playNativeAudio,
  resumeNativeAudio,
  stopNativeAudio,
  type AudioPlaybackState,
} from '../../modules/recording-sync/src';
import { attachManualRecordingToCall } from '@/services/recordingSyncEngine';

import { AnimatedBackButton } from '@/components/AnimatedBackButton';

import { useLeads } from '@/context/LeadContext';
import { CallHistory } from '@/types';

export default function CallHistoryDetailsScreen() {
  const styles = useAppStyles(createStyles);
  const { id } = useLocalSearchParams<{ id: string }>();
  const { callHistory, refresh } = useLeads();
  const { user, token } = useAuth();
  const [attaching, setAttaching] = useState(false);
  const [audioLoading, setAudioLoading] = useState(false);
  const [audioState, setAudioState] = useState<AudioPlaybackState>({
    active: false,
    playing: false,
    completed: false,
    durationMs: 0,
    positionMs: 0,
  });

  useEffect(() => {
    return () => {
      void stopNativeAudio().catch(() => {});
    };
  }, []);

  useEffect(() => {
    if (!audioState.active && !audioState.playing) return;
    const timer = setInterval(() => {
      setAudioState(getNativeAudioPlaybackState());
    }, 350);
    return () => clearInterval(timer);
  }, [audioState.active, audioState.playing]);

  const call = callHistory.find((item) => item.id === id);

  const handleTogglePlayCallAudio = async () => {
    if (!call || !token) return;
    if (!isNativeAudioPlayerAvailable()) {
      Alert.alert('Audio Player', 'Audio playback requires the updated Android build of Vaani.');
      return;
    }
    if (audioState.active) {
      const next = audioState.playing ? await pauseNativeAudio() : await resumeNativeAudio();
      setAudioState(next);
      return;
    }
    setAudioLoading(true);
    try {
      const remoteUrl = `${CRM_BASE_URL}/api/v1/calls/${call.id}/recording/`;
      try {
        const next = await playNativeAudio(remoteUrl, `Token ${token}`);
        setAudioState(next);
      } catch {
        const FS = await import('expo-file-system/legacy');
        const dest = `${FS.cacheDirectory}call-audio-${call.id}.m4a`;
        await apiDownloadFile(`/calls/${call.id}/recording/`, dest, token);
        const next = await playNativeAudio(dest, null);
        setAudioState(next);
      }
    } catch (err) {
      Alert.alert('Playback Failed', err instanceof Error ? err.message : 'Unable to play recording.');
    } finally {
      setAudioLoading(false);
    }
  };

  const getOutcomeLabel = (
    outcome: CallHistory['outcome']
  ) => {
    switch (outcome) {
      case 'interested':
        return 'Interested';

      case 'not_interested':
        return 'Not Interested';

      case 'no_answer':
        return 'No Answer';

      case 'busy':
        return 'Busy';

      case 'call_back':
        return 'Call Back';

      case 'wrong_number':
        return 'Wrong Number';
      case 'forwarded_calls':
        return 'Forwarded Calls';
      case 'no_candidate':
        return 'No Candidate';
      case 'disconnected':
        return 'Disconnected';
      case 'admission_done':
        return 'Admission Done';
      case 'all_waiting':
        return 'Call Waiting';
      case 'not_reachable':
        return 'Not Reachable';
      case 'ringing':
        return 'Ringing';
      case 'admission_done_by_other_consultancy':
        return 'Admission done by other consultancy';
      case 'b2b':
        return 'B2B';

      default:
        return 'Called';
    }
  };

  const getOutcomeStyle = (
    outcome: CallHistory['outcome']
  ) => {
    switch (outcome) {
      case 'interested':
        return {
          container: styles.interestedBadge,
          text: styles.interestedText,
          icon: '✓',
        };

      case 'not_interested':
        return {
          container: styles.notInterestedBadge,
          text: styles.notInterestedText,
          icon: '✕',
        };

      case 'no_answer':
        return {
          container: styles.noAnswerBadge,
          text: styles.noAnswerText,
          icon: '−',
        };

      case 'busy':
        return {
          container: styles.busyBadge,
          text: styles.busyText,
          icon: '!',
        };

      case 'call_back':
        return {
          container: styles.callBackBadge,
          text: styles.callBackText,
          icon: '↻',
        };

      case 'wrong_number':
        return {
          container: styles.wrongNumberBadge,
          text: styles.wrongNumberText,
          icon: '✕',
        };

      default:
        return {
          container: styles.defaultBadge,
          text: styles.defaultText,
          icon: '✓',
        };
    }
  };

  const formatCallDate = (date: string) => {
    const value = new Date(date);

    return value.toLocaleDateString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  };

  const formatCallTime = (date: string) => {
    const value = new Date(date);

    return value.toLocaleTimeString('en-IN', {
      hour: 'numeric',
      minute: '2-digit',
    });
  };

  const formatFollowUpDate = (date: string) => {
    const value = new Date(date);

    return value.toLocaleDateString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  };

  const handleCallStudent = () => {
    if (!call?.phone) {
      Alert.alert(
        'Phone Number Missing',
        'This student does not have a valid phone number.'
      );
      return;
    }

    router.push({
      pathname: '/direct-dialer',
      params: {
        phone_number: call.phone,
      },
    });
  };

  if (!call) {
    return (
      <SafeAreaView style={styles.container}>
        <View style={styles.notFoundContainer}>
          <Text style={styles.notFoundIcon}>📞</Text>

          <Text style={styles.notFoundTitle}>
            Call record not found
          </Text>

          <Text style={styles.notFoundText}>
            This call record may have been removed.
          </Text>

          <AnimatedBackButton style={styles.backButton} onPress={() => router.replace('/(tabs)/history')} />
        </View>
      </SafeAreaView>
    );
  }

  const outcomeStyle = getOutcomeStyle(call.outcome);

  return (
    <SafeAreaView style={styles.container}>
      <View style={styles.header}>
        <AnimatedBackButton 
          style={styles.backIconButton}
          onPress={() => router.replace('/(tabs)/history')}
        >
          <Text style={styles.backIcon}>‹</Text>
        </AnimatedBackButton >

        <Text style={styles.headerTitle}>
          Call Details
        </Text>

        <View style={styles.headerSpacer} />
      </View>

      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.scrollContent}
      >
        <View style={styles.studentCard}>
          <View style={styles.avatar}>
            <Text style={styles.avatarText}>
              {call.leadName.charAt(0).toUpperCase()}
            </Text>
          </View>

          <Text style={styles.studentName}>
            {call.leadName}
          </Text>

          <Text style={styles.studentPhone}>
            {call.phone}
          </Text>
          <Text style={styles.studentPhone}>
            {call.direction === 'INBOUND' ? '↙ Incoming Callback' : '↗ Outgoing Call'} • {call.isExternal ? 'Direct Call' : 'Lead Call'} • {call.durationSeconds ?? 0}s
          </Text>

          <View
            style={[
              styles.outcomeBadge,
              outcomeStyle.container,
            ]}
          >
            <Text
              style={[
                styles.outcomeIcon,
                outcomeStyle.text,
              ]}
            >
              {outcomeStyle.icon}
            </Text>

            <Text
              style={[
                styles.outcomeText,
                outcomeStyle.text,
              ]}
            >
              {getOutcomeLabel(call.outcome)}
            </Text>
          </View>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>
            Call Information
          </Text>

          <View style={styles.infoCard}>
            <View style={styles.infoRow}>
              <View style={styles.infoIcon}>
                <Text>📅</Text>
              </View>

              <View style={styles.infoContent}>
                <Text style={styles.infoLabel}>
                  Call Date
                </Text>

                <Text style={styles.infoValue}>
                  {formatCallDate(call.calledAt)}
                </Text>
              </View>
            </View>

            <View style={styles.divider} />

            <View style={styles.infoRow}>
              <View style={styles.infoIcon}>
                <Text>🕐</Text>
              </View>

              <View style={styles.infoContent}>
                <Text style={styles.infoLabel}>
                  Call Time
                </Text>

                <Text style={styles.infoValue}>
                  {formatCallTime(call.calledAt)}
                </Text>
              </View>
            </View>
          </View>
        </View>

        {call.selectedCourse && <View style={styles.notesCard}>
          <Text style={styles.notesText}>Interested: {courseLabel(call.selectedCourse, call.customCourse)}{'\n'}
            Admission year: {call.admissionYear || 'Not recorded'}{'\n'}
            {call.courseClassification === 'OWN' ? 'Own course' : call.courseClassification === 'OTHER' ? 'Other course' : 'Preferred course unknown'}
            {' | '}{call.outcomePoints || 0} outcome points
          </Text>
        </View>}
        {!!call.whatsappMessage && <Pressable style={styles.notesCard} onPress={() => { void (async () => {
          try {
            if (!token) return;
            const handoff = await apiRequest<{ phone: string; message: string }>(`/calls/${call.id}/whatsapp/initiate/`, { token, method: 'POST', body: {} });
            const result = await launchWhatsAppHandoff(handoff.phone, handoff.message);
            if (!result.success) Alert.alert('WhatsApp unavailable', result.error);
          } catch (e) { Alert.alert('Could not open WhatsApp', e instanceof Error ? e.message : 'Try again.'); }
        })(); }}><Text style={styles.notesText}>Open prepared WhatsApp message (manual send)</Text></Pressable>}
        {call.notes ? (
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>
              Notes
            </Text>

            <View style={styles.notesCard}>
              <Text style={styles.notesText}>
                {call.notes}
              </Text>
            </View>
          </View>
        ) : null}

        {call.followUpDate ? (
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>
              Follow-up
            </Text>

            <View style={styles.followUpCard}>
              <View style={styles.followUpIconContainer}>
                <Text style={styles.followUpIcon}>
                  📅
                </Text>
              </View>

              <View style={styles.followUpContent}>
                <Text style={styles.followUpLabel}>
                  Follow-up {call.followUpStatus || 'PENDING'}
                </Text>

                <Text style={styles.followUpDate}>
                  {formatFollowUpDate(
                    call.followUpDate
                  )} {formatCallTime(call.followUpDate)}
                </Text>
              </View>
            </View>
          </View>
        ) : null}

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>
            Call Recording
          </Text>
          <View style={styles.notesCard}>
            {call.hasRecording ? (
              <View style={{ gap: 10 }}>
                <Text style={styles.notesText}>
                  🎙️ Recording synced to CRM{call.recordingDurationSeconds ? ` (${call.recordingDurationSeconds}s)` : ''}.
                </Text>
                {Platform.OS === 'android' && isNativeAudioPlayerAvailable() ? (
                  <Pressable
                    disabled={audioLoading}
                    style={[styles.backButton, { marginTop: 0, alignItems: 'center' }]}
                    onPress={() => void handleTogglePlayCallAudio()}
                  >
                    {audioLoading ? (
                      <ActivityIndicator color="#fff" size="small" />
                    ) : (
                      <Text style={styles.backButtonText}>
                        {audioState.active && audioState.playing ? '⏸ Pause Recording' : '▶ Listen to Recording'}
                      </Text>
                    )}
                  </Pressable>
                ) : null}
              </View>
            ) : (
              <View style={{ gap: 10 }}>
                <Text style={styles.notesText}>
                  No recording uploaded for this call yet.
                </Text>
                {Platform.OS === 'android' && isRecordingSyncNativeAvailable() ? (
                  <View style={{ flexDirection: 'row', gap: 10, flexWrap: 'wrap' }}>
                    <Pressable
                      disabled={attaching}
                      style={[styles.backButton, { marginTop: 0, flex: 1, alignItems: 'center' }]}
                      onPress={() => {
                        void (async () => {
                          if (!user || !token) return;
                          try {
                            const picked = await pickAudioFile();
                            if (!picked?.uri) return;
                            setAttaching(true);
                            await attachManualRecordingToCall({
                              userId: user.id,
                              token,
                              callId: Number(call.id),
                              phone: call.phone,
                              leadName: call.leadName,
                              startedAt: call.startedAt || call.calledAt,
                              durationSeconds: call.durationSeconds || 0,
                              contentUri: picked.uri,
                              displayName: picked.name,
                              size: picked.size,
                              lastModified: picked.lastModified,
                            });
                            await refresh().catch(() => {});
                            Alert.alert('Recording Uploaded', 'Audio is now synced to CRM.');
                          } catch (err) {
                            Alert.alert('Upload Failed', err instanceof Error ? err.message : 'Please try again.');
                          } finally {
                            setAttaching(false);
                          }
                        })();
                      }}
                    >
                      {attaching ? (
                        <ActivityIndicator color="#fff" size="small" />
                      ) : (
                        <Text style={styles.backButtonText}>📎 Attach Audio</Text>
                      )}
                    </Pressable>
                    <Pressable
                      style={[styles.backButton, { marginTop: 0, backgroundColor: '#334155', alignItems: 'center' }]}
                      onPress={() => router.push('/recording-sync' as never)}
                    >
                      <Text style={styles.backButtonText}>🔄 Sync Center</Text>
                    </Pressable>
                  </View>
                ) : null}
              </View>
            )}
          </View>
        </View>

        <Pressable
          style={styles.callButton}
          onPress={handleCallStudent}
        >
          <Text style={styles.callButtonIcon}>
            📞
          </Text>

          <Text style={styles.callButtonText}>
            Call Student
          </Text>
        </Pressable>

        <View style={styles.bottomSpace} />
      </ScrollView>
    </SafeAreaView>
  );
}

const createStyles = (colors: AppColors) => StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },

  header: {
    height: 60,
    paddingHorizontal: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },

  backIconButton: {
    width: 42,
    height: 42,
    borderRadius: 21,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },

  backIcon: {
    fontSize: 34,
    lineHeight: 36,
    color: colors.text,
    marginTop: -3,
  },

  headerTitle: {
    fontSize: 19,
    fontWeight: '700',
    color: colors.text,
  },

  headerSpacer: {
    width: 42,
  },

  scrollContent: {
    paddingHorizontal: 20,
    paddingTop: 10,
  },

  studentCard: {
    backgroundColor: colors.surface,
    borderRadius: 18,
    padding: 24,
    alignItems: 'center',
  },

  avatar: {
    width: 72,
    height: 72,
    borderRadius: 36,
    backgroundColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },

  avatarText: {
    fontSize: 28,
    fontWeight: '700',
    color: colors.secondary,
  },

  studentName: {
    marginTop: 14,
    fontSize: 22,
    fontWeight: '700',
    color: colors.text,
    textAlign: 'center',
  },

  studentPhone: {
    marginTop: 5,
    fontSize: 14,
    color: colors.muted,
  },

  outcomeBadge: {
    marginTop: 16,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 8,
    flexDirection: 'row',
    alignItems: 'center',
  },

  outcomeIcon: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '700',
    marginRight: 6,
  },

  outcomeText: {
    color: colors.text,
    fontSize: 13,
    fontWeight: '700',
  },

  interestedBadge: {
    backgroundColor: colors.successSoft,
  },

  interestedText: {
    color: colors.success,
  },

  notInterestedBadge: {
    backgroundColor: colors.dangerSoft,
  },

  notInterestedText: {
    color: colors.danger,
  },

  noAnswerBadge: {
    backgroundColor: colors.surfaceMuted,
  },

  noAnswerText: {
    color: colors.secondary,
  },

  busyBadge: {
    backgroundColor: colors.orangeSoft,
  },

  busyText: {
    color: colors.orange,
  },

  callBackBadge: {
    backgroundColor: colors.accentSoft,
  },

  callBackText: {
    color: colors.accent,
  },

  wrongNumberBadge: {
    backgroundColor: colors.dangerSoft,
  },

  wrongNumberText: {
    color: colors.danger,
  },

  defaultBadge: {
    backgroundColor: colors.surfaceMuted,
  },

  defaultText: {
    color: colors.secondary,
  },

  section: {
    marginTop: 20,
  },

  sectionTitle: {
    marginBottom: 10,
    fontSize: 15,
    fontWeight: '700',
    color: colors.secondary,
  },

  infoCard: {
    backgroundColor: colors.surface,
    borderRadius: 16,
    paddingHorizontal: 16,
  },

  infoRow: {
    minHeight: 68,
    flexDirection: 'row',
    alignItems: 'center',
  },

  infoIcon: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: colors.surfaceMuted,
    alignItems: 'center',
    justifyContent: 'center',
  },

  infoContent: {
    marginLeft: 12,
  },

  infoLabel: {
    fontSize: 12,
    color: colors.muted,
  },

  infoValue: {
    marginTop: 3,
    fontSize: 15,
    fontWeight: '600',
    color: colors.text,
  },

  divider: {
    height: 1,
    backgroundColor: colors.surfaceMuted,
  },

  notesCard: {
    backgroundColor: colors.surface,
    borderRadius: 16,
    padding: 16,
  },

  notesText: {
    fontSize: 14,
    lineHeight: 21,
    color: colors.secondary,
  },

  followUpCard: {
    backgroundColor: colors.orangeSoft,
    borderRadius: 16,
    padding: 14,
    flexDirection: 'row',
    alignItems: 'center',
  },

  followUpIconContainer: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: colors.orangeSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },

  followUpIcon: {
    color: colors.text,
    fontSize: 20,
  },

  followUpContent: {
    marginLeft: 12,
  },

  followUpLabel: {
    fontSize: 12,
    fontWeight: '600',
    color: colors.orange,
  },

  followUpDate: {
    marginTop: 3,
    fontSize: 15,
    fontWeight: '700',
    color: colors.orange,
  },

  callButton: {
    marginTop: 24,
    height: 54,
    borderRadius: 14,
    backgroundColor: colors.primary,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
  },

  callButtonIcon: {
    color: colors.text,
    fontSize: 18,
    marginRight: 8,
  },

  callButtonText: {
    fontSize: 16,
    fontWeight: '700',
    color: colors.onPrimary,
  },

  bottomSpace: {
    height: 30,
  },

  notFoundContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 30,
  },

  notFoundIcon: {
    color: colors.text,
    fontSize: 42,
    marginBottom: 14,
  },

  notFoundTitle: {
    fontSize: 20,
    fontWeight: '700',
    color: colors.text,
  },

  notFoundText: {
    marginTop: 6,
    fontSize: 14,
    color: colors.muted,
    textAlign: 'center',
  },

  backButton: {
    marginTop: 20,
    paddingHorizontal: 22,
    paddingVertical: 12,
    borderRadius: 10,
    backgroundColor: colors.primary,
  },

  backButtonText: {
    color: colors.onPrimary,
    fontSize: 14,
    fontWeight: '700',
  },
});
