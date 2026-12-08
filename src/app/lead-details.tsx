import { courseLabel } from '@/services/courses';
import { useAppStyles, useAppTheme, type AppColors } from '@/context/AppThemeContext';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import { apiRequest, ApiError } from '@/services/api';
import {
  Alert,
  Pressable,
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { AnimatedBackButton } from '@/components/AnimatedBackButton';
import { WhatsAppModal } from '@/components/WhatsAppModal';
import { ForwardCounselorModal } from '@/components/ForwardCounselorModal';
import {
  counselorApi,
  COUNSELOR_TEAL,
  formatContactTime,
  formatDuration,
  type LeadCounselorState,
} from '@/services/counselor';
import { relativeDate } from '@/components/counselor/ui';

import { useLeads, mapApiLead, type ApiLead } from '@/context/LeadContext';
import { Lead } from '@/types';

export default function LeadDetailsScreen() {
  const { colors, mode } = useAppTheme();
  const styles = useAppStyles(createStyles);
  const { id, fromNotification } = useLocalSearchParams<{ id: string; fromNotification?: string }>();
  const { leads, callHistory, refresh } = useLeads();
  const { token } = useAuth();
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  const [notificationLead, setNotificationLead] = useState<Lead | null>(null);
  const [checking, setChecking] = useState(fromNotification === '1');
  const [notificationError, setNotificationError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [showWhatsApp, setShowWhatsApp] = useState(false);
  const navLockRef = useRef(false);

  useEffect(() => {
    if (fromNotification !== '1' || !token) return;
    const controller = new AbortController();
    setChecking(true); setNotificationLead(null); setNotificationError(null);
    // A persisted event is not proof of current ownership. Recheck the existing API.
    void apiRequest<ApiLead>(`/mobile/leads/${encodeURIComponent(id)}/`, { token, signal: controller.signal })
      .then(result => {
        if (!controller.signal.aborted) {
          setNotificationLead(mapApiLead(result));
          void refreshRef.current();
        }
      }).catch(error => {
        if (!controller.signal.aborted) setNotificationError(error instanceof ApiError && [403, 404].includes(error.status)
          ? 'This lead is no longer assigned to you.' : 'Could not load this lead. Check your connection and try again.');
      }).finally(() => { if (!controller.signal.aborted) setChecking(false); });
    return () => controller.abort();
  }, [id, fromNotification, token, attempt]);

  const cachedLead = leads.find((item) => item.id === id);
  const lead = fromNotification === '1'
    ? (notificationLead?.id === id ? { ...notificationLead, followUpDate: cachedLead?.followUpDate } : null)
    : cachedLead;

  const [showForward, setShowForward] = useState(false);
  const [counselorState, setCounselorState] = useState<LeadCounselorState | null>(null);
  const [counselorReload, setCounselorReload] = useState(0);
  const leadStatus = lead?.status;
  const hasLead = Boolean(lead);

  const leadCalls = useMemo(() => {
    if (!lead) return [];
    const leadDigits = (lead.phone || '').replace(/[^0-9]/g, '').slice(-10);
    return callHistory
      .filter((c) => {
        if (c.leadId && String(c.leadId) === String(lead.id)) return true;
        if (leadDigits.length >= 10) {
          const cDigits = (c.phone || '').replace(/[^0-9]/g, '').slice(-10);
          return cDigits === leadDigits;
        }
        return false;
      })
      .sort((a, b) => new Date(b.calledAt).getTime() - new Date(a.calledAt).getTime());
  }, [callHistory, lead]);
  const connectedLeadCalls = useMemo(
    () => leadCalls.filter((c) => (c.durationSeconds || 0) > 0).length,
    [leadCalls]
  );
  const recordedLeadCalls = useMemo(
    () => leadCalls.filter((c) => Boolean(c.hasRecording)).length,
    [leadCalls]
  );

  const loadCounselorState = useCallback(() => {
    if (!token || !id || !hasLead) {
      setCounselorState(null);
      return () => {};
    }
    let active = true;
    counselorApi.leadState(token, id)
      .then(result => { if (active) setCounselorState(result); })
      .catch(() => { if (active) setCounselorState(null); });
    return () => { active = false; };
  }, [token, id, hasLead]);

  useEffect(() => {
    return loadCounselorState();
  }, [loadCounselorState, leadStatus, counselorReload]);

  useFocusEffect(
    useCallback(() => {
      return loadCounselorState();
    }, [loadCounselorState])
  );

  const getStatusLabel = (status: Lead['status']) => {
    switch (status) {
      case 'pending':
        return 'Pending';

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

  const getStatusStyle = (status: Lead['status']) => {
    switch (status) {
      case 'pending':
        return {
          container: styles.pendingStatus,
          text: styles.pendingStatusText,
        };

      case 'interested':
        return {
          container: styles.interestedStatus,
          text: styles.interestedStatusText,
        };

      case 'not_interested':
        return {
          container: styles.notInterestedStatus,
          text: styles.notInterestedStatusText,
        };

      case 'no_answer':
        return {
          container: styles.noAnswerStatus,
          text: styles.noAnswerStatusText,
        };

      case 'busy':
        return {
          container: styles.busyStatus,
          text: styles.busyStatusText,
        };

      case 'call_back':
        return {
          container: styles.callBackStatus,
          text: styles.callBackStatusText,
        };

      case 'wrong_number':
        return {
          container: styles.wrongNumberStatus,
          text: styles.wrongNumberStatusText,
        };

      default:
        return {
          container: styles.defaultStatus,
          text: styles.defaultStatusText,
        };
    }
  };

  if (checking) return <SafeAreaView style={styles.container}><ActivityIndicator size="large" /></SafeAreaView>;

  if (!lead) {
    return (
      <SafeAreaView style={styles.container}>
        <View style={styles.errorContainer}>
          <Text style={styles.errorIcon}>⚠️</Text>

          <Text style={styles.errorTitle}>
            Student not found
          </Text>

          <Text style={styles.errorText}>
            {notificationError || 'This student may no longer be available.'}
          </Text>

          {notificationError && <Pressable accessibilityRole="button" onPress={() => setAttempt(value => value + 1)}><Text style={styles.errorText}>Try again</Text></Pressable>}

          <AnimatedBackButton
            style={styles.backButton}
            onPress={() => router.replace('/(tabs)/leads')}
          />
        </View>
      </SafeAreaView>
    );
  }

  const statusStyle = getStatusStyle(lead.status);

  return (
    <SafeAreaView style={styles.container}>
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.content}
      >
        {/* Header */}

        <View style={styles.header}>
          <AnimatedBackButton
            style={styles.backCircle}
            onPress={() => router.replace('/(tabs)/leads')}
          />

          <Text style={styles.headerTitle}>
            Student Details
          </Text>

          <View style={styles.headerSpace} />
        </View>

        {/* Profile */}

        <View style={styles.profileCard}>
          <View style={styles.avatar}>
            <Text style={styles.avatarText}>
              {lead.name.charAt(0).toUpperCase()}
            </Text>
          </View>

          <Text style={styles.name}>
            {lead.name}
          </Text>

          <View
            style={[
              styles.statusBadge,
              statusStyle.container,
            ]}
          >
            <Text
              style={[
                styles.statusText,
                statusStyle.text,
              ]}
            >
              {getStatusLabel(lead.status)}
            </Text>
          </View>
        </View>

        {/* Contact Information */}

        <Text style={styles.sectionTitle}>
          Contact Information
        </Text>

        <View style={styles.infoCard}>
          <View style={styles.infoRow}>
            <Text style={styles.infoIcon}>
              📞
            </Text>

            <View style={styles.infoContent}>
              <Text style={styles.infoLabel}>
                Phone
              </Text>

              <Text style={styles.infoValue}>
                {lead.phone}
              </Text>
            </View>
          </View>
        </View>

        {/* Notes */}

        <Text style={styles.sectionTitle}>
          Notes
        </Text>

        <View style={styles.notesCard}>
          <Text style={styles.notesText}>Preferred course: {courseLabel(lead.preferredCourse, lead.preferredCourseCustom)}</Text>
          {lead.interestedDetails && <Text style={styles.notesText}>
            Interested course: {lead.interestedDetails.course_label || 'Not recorded'}{'\n'}
            Admission year: {lead.interestedDetails.expected_admission_year || 'Not recorded'}{'\n'}
            {lead.interestedDetails.course_classification === 'OWN' ? 'Own course' : lead.interestedDetails.course_classification === 'OTHER' ? 'Other course' : 'Preferred course unknown'}
            {' | '}{lead.interestedDetails.outcome_points || 0} outcome points
          </Text>}
        </View>
        <View style={styles.notesCard}>
          <Text style={styles.notesText}>
            {lead.notes || 'No notes added yet.'}
          </Text>
        </View>

        {/* Counselling Progress & Given Notes (Visible to Assigned Caller) */}
        {counselorState && (
          Boolean(counselorState.assignment) ||
          (counselorState.counselor_notes && counselorState.counselor_notes.length > 0) ||
          (counselorState.admission_requests && counselorState.admission_requests.length > 0)
        ) ? (
          <>
            <Text style={styles.sectionTitle}>
              Counselling Progress &amp; Notes
            </Text>

            <View style={styles.counselorProgressCard}>
              <View style={styles.counselorHeaderRow}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.counselorEyebrow}>ASSIGNED COUNSELOR</Text>
                  <Text style={styles.counselorNameText}>
                    {counselorState.assignment?.counselor_name ||
                      counselorState.counselor_notes?.[0]?.counselor_name ||
                      'Counselor'}
                  </Text>
                  {counselorState.assignment?.forwarded_at ? (
                    <Text style={styles.counselorMetaText}>
                      Forwarded {relativeDate(counselorState.assignment.forwarded_at)}
                    </Text>
                  ) : null}
                </View>

                <View
                  style={[
                    styles.counselorStatusPill,
                    counselorState.counselor_contact_status === 'CONTACTED'
                      ? { backgroundColor: mode === 'dark' ? '#0B2A27' : '#E6F4F1', borderColor: COUNSELOR_TEAL }
                      : counselorState.counselor_contact_status === 'CONTACTED_BY_MESSAGE'
                      ? { backgroundColor: mode === 'dark' ? '#1E1B4B' : '#EEF2FF', borderColor: '#6366F1' }
                      : { backgroundColor: colors.warningSoft, borderColor: colors.warning },
                  ]}
                >
                  <Text
                    style={[
                      styles.counselorStatusPillText,
                      counselorState.counselor_contact_status === 'CONTACTED'
                        ? { color: COUNSELOR_TEAL }
                        : counselorState.counselor_contact_status === 'CONTACTED_BY_MESSAGE'
                        ? { color: '#6366F1' }
                        : { color: colors.warning },
                    ]}
                  >
                    {counselorState.counselor_contact_status_display ||
                      (counselorState.counselor_contact_status === 'CONTACTED'
                        ? 'Contacted by Call'
                        : counselorState.counselor_contact_status === 'CONTACTED_BY_MESSAGE'
                        ? 'Contacted via Message'
                        : 'Pending Counselling')}
                  </Text>
                </View>
              </View>

              <View style={styles.counselorMetricsRow}>
                <View style={styles.counselorMetricBox}>
                  <Text style={styles.counselorMetricVal}>
                    {counselorState.counselor_call_count ?? 0}
                  </Text>
                  <Text style={styles.counselorMetricLabel}>Calls</Text>
                </View>
                <View style={styles.counselorMetricBox}>
                  <Text style={styles.counselorMetricVal}>
                    {counselorState.counselor_message_count ?? 0}
                  </Text>
                  <Text style={styles.counselorMetricLabel}>Messages</Text>
                </View>
                <View style={styles.counselorMetricBox}>
                  <Text style={styles.counselorMetricVal}>
                    {counselorState.counselor_notes?.length ?? 0}
                  </Text>
                  <Text style={styles.counselorMetricLabel}>Notes</Text>
                </View>
              </View>

              {counselorState.last_contacted_at ? (
                <Text style={styles.counselorMetaText}>
                  Last contacted: {formatContactTime(counselorState.last_contacted_at)}
                  {counselorState.last_call_duration != null && counselorState.last_call_duration > 0
                    ? ` • Duration: ${formatDuration(counselorState.last_call_duration)}`
                    : ''}
                </Text>
              ) : null}

              {(lead.status === 'admission_done' ||
                (counselorState.admission_requests && counselorState.admission_requests.length > 0)) ? (
                <View style={styles.admissionStatusBox}>
                  <Text style={styles.counselorEyebrow}>ADMISSION PROGRESS</Text>
                  {lead.status === 'admission_done' ? (
                    <Text style={[styles.admissionStatusTitle, { color: colors.success }]}>
                      ✓ Admission Done
                    </Text>
                  ) : counselorState.admission_requests?.[0] ? (
                    <View style={{ gap: 3, marginTop: 2 }}>
                      <Text
                        style={[
                          styles.admissionStatusTitle,
                          {
                            color:
                              counselorState.admission_requests[0].status === 'APPROVED'
                                ? colors.success
                                : counselorState.admission_requests[0].status === 'REJECTED'
                                ? colors.danger
                                : colors.warning,
                          },
                        ]}
                      >
                        Admission Request: {counselorState.admission_requests[0].status_display}
                      </Text>
                      {counselorState.admission_requests[0].message ? (
                        <Text style={styles.counselorNoteBody}>
                          {counselorState.admission_requests[0].message}
                        </Text>
                      ) : null}
                    </View>
                  ) : null}
                </View>
              ) : null}

              <View style={styles.counselorNotesDivider} />

              <Text style={styles.counselorNotesHeading}>
                Counselor Given Notes ({counselorState.counselor_notes?.length ?? 0})
              </Text>

              {counselorState.counselor_notes && counselorState.counselor_notes.length > 0 ? (
                counselorState.counselor_notes.map((note) => {
                  const isCall = note.kind === 'CALL';
                  const isMessage = note.kind === 'MESSAGE';
                  return (
                    <View key={note.id} style={styles.counselorNoteItem}>
                      <View style={styles.counselorNoteTopRow}>
                        <View style={styles.counselorNoteBadgeRow}>
                          <View
                            style={[
                              styles.counselorNoteKindBadge,
                              isCall
                                ? { backgroundColor: mode === 'dark' ? '#0B2A27' : '#E6F4F1' }
                                : isMessage
                                ? { backgroundColor: mode === 'dark' ? '#1E1B4B' : '#EEF2FF' }
                                : { backgroundColor: colors.accentSoft },
                            ]}
                          >
                            <Text
                              style={[
                                styles.counselorNoteKindText,
                                isCall
                                  ? { color: COUNSELOR_TEAL }
                                  : isMessage
                                  ? { color: '#6366F1' }
                                  : { color: colors.accent },
                              ]}
                            >
                              {isCall ? '📞 ' : isMessage ? '✉️ ' : '📝 '}
                              {note.kind_display}
                            </Text>
                          </View>
                          {note.duration_seconds > 0 ? (
                            <Text style={styles.counselorMetaText}>
                              ({formatDuration(note.duration_seconds)})
                            </Text>
                          ) : null}
                        </View>
                        <Text style={styles.counselorMetaText}>
                          {relativeDate(note.created_at)}
                        </Text>
                      </View>
                      <Text style={styles.counselorNoteAuthor}>
                        By {note.counselor_name || note.author_name || 'Counselor'}
                      </Text>
                      <Text style={styles.counselorNoteBody}>
                        {note.body || note.content}
                      </Text>
                    </View>
                  );
                })
              ) : (
                <Text style={styles.notesText}>
                  No counselor notes recorded yet. Progress will appear here once the counselor contacts or adds notes for this student.
                </Text>
              )}
            </View>
          </>
        ) : null}

        {/* Follow-up */}

        <Text style={styles.sectionTitle}>
          Follow-up
        </Text>

        <View style={styles.followUpCard}>
          <Text style={styles.followUpIcon}>
            📅
          </Text>

          <View style={styles.followUpContent}>
            <Text style={styles.infoLabel}>
              Follow-up Date
            </Text>

            <Text style={styles.infoValue}>
              {lead.followUpDate
                ? lead.followUpDate
                : 'No follow-up scheduled'}
            </Text>
          </View>
        </View>

        {/* Call History & Recordings for this Lead */}
        {leadCalls.length > 0 ? (
          <>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 18, marginBottom: 8 }}>
              <Text style={[styles.sectionTitle, { marginTop: 0, marginBottom: 0 }]}>
                Call History ({leadCalls.length})
              </Text>
              <Text style={{ fontSize: 12, fontWeight: '700', color: colors.muted }}>
                {connectedLeadCalls} connected · {recordedLeadCalls} 🎙️
              </Text>
            </View>
            <View style={styles.notesCard}>
              {leadCalls.slice(0, 10).map((c, idx) => (
                <Pressable
                  key={c.id}
                  onPress={() =>
                    router.push({
                      pathname: '/call-history-details',
                      params: { id: c.id },
                    })
                  }
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    paddingVertical: 8,
                    borderTopWidth: idx === 0 ? 0 : 1,
                    borderTopColor: colors.border,
                    gap: 8,
                  }}
                >
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontSize: 13.5, fontWeight: '700', color: colors.text }}>
                      {c.direction === 'INBOUND' ? '↙ Incoming' : '↗ Outgoing'} · {c.durationSeconds ?? 0}s
                      {c.hasRecording ? ' · 🎙️' : ''}
                    </Text>
                    <Text style={{ fontSize: 12, color: colors.muted, marginTop: 2 }}>
                      {new Date(c.calledAt).toLocaleString('en-IN', {
                        day: '2-digit',
                        month: 'short',
                        hour: 'numeric',
                        minute: '2-digit',
                      })}{' '}
                      · {getStatusLabel(c.outcome as Lead['status'])}
                    </Text>
                  </View>
                  <Text style={{ fontSize: 18, color: colors.muted }}>›</Text>
                </Pressable>
              ))}
            </View>
          </>
        ) : null}

        {/* Call Student */}

        {fromNotification === '1' && !cachedLead && (
          <Pressable accessibilityRole="button" onPress={() => void refreshRef.current()}>
            <Text style={styles.errorText}>Updating your lead list before calling. Tap to retry if needed.</Text>
          </Pressable>
        )}

        <Pressable
          disabled={fromNotification === '1' && !cachedLead}
          style={styles.callButton}
          onPress={() => {
            if (navLockRef.current) return;
            navLockRef.current = true;
            setTimeout(() => { navLockRef.current = false; }, 1000);
            router.push({
              pathname: '/dialer',
              params: {
                id: lead.id,
              },
            });
          }}
        >
          <Text style={styles.callIcon}>
            📞
          </Text>

          <Text style={styles.callButtonText}>
            Call Student
          </Text>
        </Pressable>

        {/* Call Outcome */}

        <Pressable
          style={styles.outcomeButton}
          disabled={fromNotification === '1' && !cachedLead}
          onPress={() => {
            if (navLockRef.current) return;
            navLockRef.current = true;
            setTimeout(() => { navLockRef.current = false; }, 1000);
            router.push({
              pathname: '/call-outcome',
              params: {
                id: lead.id,
              },
            });
          }}
        >
          <Text style={styles.outcomeButtonText}>
            Record Call Outcome
          </Text>

          <Text style={styles.outcomeChevron}>
            ›
          </Text>
        </Pressable>

        {/* Walk-in Counselling */}
        <Pressable
          style={styles.counsellingButton}
          onPress={() => {
            router.push({
              pathname: '/counselling' as any,
              params: {
                leadId: lead.id,
                leadName: lead.name,
                leadPhone: lead.phone,
                college: lead.college || '',
              },
            });
          }}
        >
          <Text style={styles.counsellingButtonIcon}>📋</Text>
          <Text style={styles.counsellingButtonText}>Counselling</Text>
          <Text style={styles.counsellingChevron}>›</Text>
        </Pressable>

        {/* WhatsApp Student */}
        <Pressable
          style={styles.whatsAppButton}
          onPress={() => setShowWhatsApp(true)}
        >
          <Text style={styles.whatsAppIcon}>💬</Text>
          <Text style={styles.whatsAppButtonText}>WhatsApp Student</Text>
          <Text style={styles.whatsAppChevron}>›</Text>
        </Pressable>

        {/* Forward to Counselor (Interested leads with course + year only) */}
        {counselorState && (counselorState.can_forward || counselorState.assignment) && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={counselorState.assignment ? 'Change Counselor' : 'Forward to Counselor'}
            style={[styles.counsellingButton, { borderColor: COUNSELOR_TEAL, borderWidth: 1 }]}
            disabled={!counselorState.can_forward}
            onPress={() => setShowForward(true)}
          >
            <Text style={styles.counsellingButtonIcon}>🎓</Text>
            <View style={{ flex: 1 }}>
              <Text style={[styles.counsellingButtonText, { color: COUNSELOR_TEAL }]}>
                {counselorState.assignment ? 'Change Counselor' : 'Forward to Counselor'}
              </Text>
              {counselorState.assignment ? (
                <Text style={styles.notesText}>With {counselorState.assignment.counselor_name}</Text>
              ) : null}
            </View>
            <Text style={styles.counsellingChevron}>›</Text>
          </Pressable>
        )}
      </ScrollView>

      <WhatsAppModal
        visible={showWhatsApp}
        onClose={() => setShowWhatsApp(false)}
        leadId={lead.id}
        leadName={lead.name}
        leadPhone={lead.phone}
      />
      <ForwardCounselorModal
        visible={showForward}
        leadId={lead.id}
        leadName={lead.name}
        currentCounselorId={counselorState?.assignment?.counselor_id ?? null}
        onForwarded={name => Alert.alert('Forwarded', `Lead forwarded to ${name}.`)}
        onClose={() => { setShowForward(false); setCounselorReload(value => value + 1); }}
      />
    </SafeAreaView>
  );
}

const createStyles = (colors: AppColors) => StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },

  content: {
    paddingHorizontal: 20,
    paddingBottom: 30,
  },

  header: {
    height: 60,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },

  backCircle: {
    width: 42,
    height: 42,
    borderRadius: 21,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },

  backIcon: {
    fontSize: 32,
    color: colors.text,
    marginTop: -4,
  },

  headerTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: colors.text,
  },

  headerSpace: {
    width: 42,
  },

  profileCard: {
    marginTop: 10,
    backgroundColor: colors.surface,
    borderRadius: 18,
    padding: 24,
    alignItems: 'center',
  },

  avatar: {
    width: 76,
    height: 76,
    borderRadius: 38,
    backgroundColor: colors.accentSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },

  avatarText: {
    fontSize: 30,
    fontWeight: '700',
    color: colors.accent,
  },

  name: {
    marginTop: 14,
    fontSize: 22,
    fontWeight: '700',
    color: colors.text,
    textAlign: 'center',
  },

  statusBadge: {
    marginTop: 12,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 10,
  },

  statusText: {
    color: colors.text,
    fontSize: 12,
    fontWeight: '600',
  },

  pendingStatus: {
    backgroundColor: colors.warningSoft,
  },

  pendingStatusText: {
    color: colors.warning,
  },

  interestedStatus: {
    backgroundColor: colors.successSoft,
  },

  interestedStatusText: {
    color: colors.success,
  },

  notInterestedStatus: {
    backgroundColor: colors.dangerSoft,
  },

  notInterestedStatusText: {
    color: colors.danger,
  },

  noAnswerStatus: {
    backgroundColor: colors.surfaceMuted,
  },

  noAnswerStatusText: {
    color: colors.secondary,
  },

  busyStatus: {
    backgroundColor: colors.orangeSoft,
  },

  busyStatusText: {
    color: colors.orange,
  },

  callBackStatus: {
    backgroundColor: colors.accentSoft,
  },

  callBackStatusText: {
    color: colors.accent,
  },

  wrongNumberStatus: {
    backgroundColor: colors.dangerSoft,
  },

  wrongNumberStatusText: {
    color: colors.danger,
  },

  defaultStatus: {
    backgroundColor: colors.surfaceMuted,
  },

  defaultStatusText: {
    color: colors.secondary,
  },

  sectionTitle: {
    marginTop: 24,
    marginBottom: 10,
    fontSize: 16,
    fontWeight: '700',
    color: colors.text,
  },

  infoCard: {
    backgroundColor: colors.surface,
    borderRadius: 16,
    paddingHorizontal: 16,
  },

  infoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 16,
  },

  infoIcon: {
    color: colors.text,
    width: 40,
    fontSize: 20,
  },

  infoContent: {
    flex: 1,
  },

  infoLabel: {
    fontSize: 12,
    color: colors.placeholder,
  },

  infoValue: {
    marginTop: 3,
    fontSize: 15,
    fontWeight: '600',
    color: colors.secondary,
  },

  notesCard: {
    backgroundColor: colors.surface,
    borderRadius: 16,
    padding: 16,
    minHeight: 70,
  },

  notesText: {
    fontSize: 14,
    color: colors.muted,
    lineHeight: 20,
  },

  counselorProgressCard: {
    backgroundColor: colors.surface,
    borderRadius: 16,
    padding: 16,
    borderWidth: 1,
    borderColor: COUNSELOR_TEAL,
    gap: 12,
  },
  counselorHeaderRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 10,
  },
  counselorEyebrow: {
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.8,
    color: COUNSELOR_TEAL,
  },
  counselorNameText: {
    fontSize: 17,
    fontWeight: '800',
    color: colors.text,
    marginTop: 2,
  },
  counselorMetaText: {
    fontSize: 12,
    color: colors.muted,
    marginTop: 2,
  },
  counselorStatusPill: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 12,
    borderWidth: 1,
  },
  counselorStatusPillText: {
    fontSize: 11.5,
    fontWeight: '800',
  },
  counselorMetricsRow: {
    flexDirection: 'row',
    gap: 8,
  },
  counselorMetricBox: {
    flex: 1,
    backgroundColor: colors.surfaceMuted,
    borderRadius: 12,
    paddingVertical: 8,
    alignItems: 'center',
  },
  counselorMetricVal: {
    fontSize: 16,
    fontWeight: '800',
    color: colors.text,
  },
  counselorMetricLabel: {
    fontSize: 11,
    fontWeight: '600',
    color: colors.muted,
    marginTop: 1,
  },
  admissionStatusBox: {
    backgroundColor: colors.surfaceMuted,
    borderRadius: 12,
    padding: 12,
    gap: 2,
  },
  admissionStatusTitle: {
    fontSize: 13.5,
    fontWeight: '700',
  },
  counselorNotesDivider: {
    height: 1,
    backgroundColor: colors.border,
  },
  counselorNotesHeading: {
    fontSize: 14,
    fontWeight: '700',
    color: colors.text,
  },
  counselorNoteItem: {
    backgroundColor: colors.surfaceMuted,
    borderRadius: 12,
    padding: 12,
    gap: 4,
    borderWidth: 1,
    borderColor: colors.border,
  },
  counselorNoteTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 6,
  },
  counselorNoteBadgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  counselorNoteKindBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 8,
  },
  counselorNoteKindText: {
    fontSize: 11,
    fontWeight: '800',
  },
  counselorNoteAuthor: {
    fontSize: 11.5,
    fontWeight: '600',
    color: colors.secondary,
  },
  counselorNoteBody: {
    fontSize: 13.5,
    color: colors.text,
    lineHeight: 19,
    marginTop: 2,
  },

  followUpCard: {
    backgroundColor: colors.surface,
    borderRadius: 16,
    padding: 16,
    flexDirection: 'row',
    alignItems: 'center',
  },

  followUpIcon: {
    color: colors.text,
    width: 40,
    fontSize: 20,
  },

  followUpContent: {
    flex: 1,
  },

  callButton: {
    marginTop: 25,
    height: 56,
    borderRadius: 16,
    backgroundColor: colors.primary,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
  },

  callIcon: {
    color: colors.text,
    fontSize: 20,
    marginRight: 8,
  },

  callButtonText: {
    color: colors.onPrimary,
    fontSize: 16,
    fontWeight: '700',
  },

  outcomeButton: {
    marginTop: 12,
    height: 52,
    borderRadius: 16,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.accent,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
  },

  outcomeButtonText: {
    color: colors.accent,
    fontSize: 15,
    fontWeight: '700',
  },

  outcomeChevron: {
    position: 'absolute',
    right: 16,
    fontSize: 24,
    color: colors.accent,
  },

  counsellingButton: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.accent,
    borderRadius: 14,
    paddingVertical: 14,
    paddingHorizontal: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 10,
    gap: 8,
  },
  counsellingButtonIcon: {
    fontSize: 18,
  },
  counsellingButtonText: {
    color: colors.accent,
    fontSize: 15,
    fontWeight: '700',
    flex: 1,
  },
  counsellingChevron: {
    fontSize: 20,
    color: colors.accent,
  },
  whatsAppButton: {
    backgroundColor: '#25D366',
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 14,
    paddingHorizontal: 16,
    borderRadius: 14,
    marginTop: 12,
  },
  whatsAppIcon: {
    fontSize: 18,
    marginRight: 10,
  },
  whatsAppButtonText: {
    color: '#ffffff',
    fontSize: 15,
    fontWeight: '700',
    flex: 1,
  },
  whatsAppChevron: {
    fontSize: 20,
    color: '#ffffff',
  },

  errorContainer: {
    flex: 1,
    paddingHorizontal: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },

  errorIcon: {
    color: colors.text,
    fontSize: 42,
    marginBottom: 12,
  },

  errorTitle: {
    fontSize: 20,
    fontWeight: '700',
    color: colors.text,
  },

  errorText: {
    marginTop: 6,
    fontSize: 14,
    color: colors.muted,
    textAlign: 'center',
  },

  backButton: {
    marginTop: 20,
    backgroundColor: colors.primary,
    paddingHorizontal: 28,
    paddingVertical: 14,
    borderRadius: 12,
  },

  backButtonText: {
    color: colors.onPrimary,
    fontWeight: '700',
  },
});
