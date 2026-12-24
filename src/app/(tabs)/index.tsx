import { followUpCategory, isDueFollowUp } from '@/services/followUps';
import { getStatusLabel } from '@/utils/status';
import { CallerPointsCard } from '@/components/CallerPointsCard';
import { ActivityStatusWidget } from '@/components/ActivityStatusWidget';
import { useAppStyles, useAppTheme, type AppColors } from '@/context/AppThemeContext';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, AppState, Pressable, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { maskPhoneNumber } from '@/utils/phoneMask';

import { useDialerSession } from '@/context/DialerSessionContext';
import { useLeads } from '@/context/LeadContext';
import { useAuth } from '@/context/AuthContext';
import { LeadPieChart } from '@/components/LeadPieChart';
import { CallerAvatar } from '@/components/CallerAvatar';
import {
  getCachedEnquiryCounts,
  listEnquiryCalls,
  subscribeEnquiryCounts,
  type EnquiryCounts,
} from '@/services/enquiryCalls';

function getGreeting() {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  return 'Good evening';
}

export default function HomeScreen() {
  const styles = useAppStyles(createStyles);
  const { colors } = useAppTheme();
  const { user, token } = useAuth();
  const displayName = user?.name?.trim() || user?.username || 'Caller';
  const [clock, setClock] = useState(Date.now);
  const [greeting, setGreeting] = useState(getGreeting);
  const [enquiryCounts, setEnquiryCounts] = useState<EnquiryCounts>(getCachedEnquiryCounts);

  useEffect(() => subscribeEnquiryCounts(setEnquiryCounts), []);

  useEffect(() => {
    const refreshGreeting = () => { setGreeting(getGreeting()); setClock(Date.now()); };
    const timer = setInterval(refreshGreeting, 60_000);
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') refreshGreeting();
    });
    return () => {
      clearInterval(timer);
      subscription.remove();
    };
  }, []);

  const { leads, callHistory, dashboardFollowUps, refresh, getNextPendingLead } = useLeads();
  const dialerNavLockRef = useRef(false);
  useFocusEffect(useCallback(() => {
    dialerNavLockRef.current = false;
    void refresh();
    if (token) {
      void listEnquiryCalls(token, { days: '7', limit: 1 }).catch(() => {});
    }
    const timer = setInterval(() => { if (AppState.currentState === 'active') void refresh(); }, 60_000);
    return () => clearInterval(timer);
  }, [refresh, token]));
  const recentActivity = useMemo(
    () =>
      callHistory
        .slice(0, 25)
        .sort(
          (a, b) =>
            new Date(b.calledAt).getTime() -
            new Date(a.calledAt).getTime()
        )
        .slice(0, 5),
    [callHistory]
  );

  const { session, startSession } = useDialerSession();
  const leadById = useMemo(() => {
    const map = new Map<string, (typeof leads)[number]>();
    for (const l of leads) map.set(l.id, l);
    return map;
  }, [leads]);
  const allFollowUps = useMemo(
    () =>
      dashboardFollowUps
        .filter(item => isDueFollowUp(item, clock))
        .map(item => {
          const matchedLead = item.lead != null ? leadById.get(String(item.lead)) : undefined;
          return {
            id: String(item.id),
            leadId: item.lead == null ? null : String(item.lead),
            name: item.lead_name || matchedLead?.name || item.phone_number || 'Follow-up',
            phone: item.lead_phone || matchedLead?.phone || item.phone_number,
            followUpDate: item.scheduled_at,
            notes: item.notes,
          };
        }),
    [dashboardFollowUps, clock, leadById]
  );
  const overdueFollowUps = useMemo(
    () => allFollowUps.filter(item => followUpCategory(item.followUpDate) === 'Overdue'),
    [allFollowUps]
  );

  const {
    callsAttempted,
    interested,
    notInterested,
    noAnswer,
    busy,
    callBack,
    wrongNumber,
    skipped,
  } = session.stats;

  const completedCalls = useMemo(
    () => leads.filter((lead) => lead.status !== 'pending').length,
    [leads]
  );
  
  const followUps = allFollowUps.length;

  const totalStudents = leads.length;

  const todayCalls = useMemo(() => {
    const todayStr = new Date().toDateString();
    let count = 0;
    for (const call of callHistory) {
      if (new Date(call.calledAt).toDateString() === todayStr) {
        count++;
      }
    }
    return count;
  }, [callHistory]);
  
  const progress =
    totalStudents > 0
      ? Math.min(todayCalls / totalStudents, 1)
      : 0;
  
  const remainingStudents = Math.max(
    totalStudents - todayCalls,
    0
  );

  return (
    <SafeAreaView style={styles.container}>
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.scrollContent}
      >
      {/* Top Profile Area */}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Open my profile"
        onPress={() => router.push('/profile')}
        style={styles.profileHeaderCard}
      >
        <View style={styles.avatarWrap}>
          <CallerAvatar size={48} />
          <View style={styles.onlineBadge} />
        </View>

        <View style={{ flex: 1, marginLeft: 12 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Text style={styles.greetingText}>{greeting},</Text>
            <View style={styles.roleTag}>
              <Text style={styles.roleTagText}>{user?.role || 'CALLER'}</Text>
            </View>
          </View>
          <Text style={styles.displayName} numberOfLines={1}>{displayName}</Text>
        </View>

        <View style={styles.profileActionPill}>
          <Text style={styles.profileActionText}>Profile ›</Text>
        </View>
      </Pressable>

      <CallerPointsCard />
      <ActivityStatusWidget />
      <View style={styles.statsContainer}>
        <View style={styles.statCard}>
          <Text style={styles.statNumber}>
            {todayCalls}
          </Text>
          <Text style={styles.statLabel}>Today's Calls</Text>
        </View>

        <View style={styles.statCard}>
          <Text style={styles.statNumber}>{completedCalls}</Text>
          <Text style={styles.statLabel}>Completed</Text>
        </View>

        <View style={styles.statCard}>
          <Text style={styles.statNumber}>{followUps}</Text>
          <Text style={styles.statLabel}>Follow-ups</Text>
        </View>
      </View>

      <LeadPieChart leads={leads} />
      <View style={styles.section}>
        <Text style={styles.sectionTitle}>Quick Actions</Text>

        <View style={styles.quickActionsRow}>
          <Pressable
            style={styles.startButton}
            onPress={() => {
              if (dialerNavLockRef.current) return;
              const nextStudent = getNextPendingLead() ?? leads.find(
                (lead) => lead.status === 'pending'
              );
            
              if (!nextStudent) {
                Alert.alert(
                  'No Students Pending',
                  'All students have already been processed.'
                );
            
                return;
              }
            
              dialerNavLockRef.current = true;
              setTimeout(() => {
                dialerNavLockRef.current = false;
              }, 1000);

              router.push({
                pathname: '/dialer',
                params: {
                  id: nextStudent.id,
                },
              });

              // Defer session reset to next tick so HomeScreen does not re-render before route push.
              setTimeout(() => {
                startSession();
              }, 0);
            }}
          >
            <Text style={styles.startButtonText}>
              Start Dialer
            </Text>
          </Pressable>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Direct dialer keypad"
            style={styles.directDialerButton}
            onPress={() => router.push('/direct-dialer')}
          >
            <View style={styles.keypadGrid}>
              <View style={styles.keypadRow}>
                <View style={styles.keypadDot} />
                <View style={styles.keypadDot} />
                <View style={styles.keypadDot} />
              </View>
              <View style={styles.keypadRow}>
                <View style={styles.keypadDot} />
                <View style={styles.keypadDot} />
                <View style={styles.keypadDot} />
              </View>
              <View style={styles.keypadRow}>
                <View style={styles.keypadDot} />
                <View style={styles.keypadDot} />
                <View style={styles.keypadDot} />
              </View>
            </View>
          </Pressable>
        </View>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Open incoming and missed enquiry calls"
          style={styles.enquiryWidgetCard}
          onPress={() => router.push('/(tabs)/enquiries' as never)}
        >
          <View style={styles.enquiryWidgetIconWrap}>
            <Text style={styles.enquiryWidgetIcon}>📥</Text>
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.enquiryWidgetTitle}>Incoming &amp; Missed Enquiries</Text>
            <Text style={styles.enquiryWidgetSub}>
              {enquiryCounts.open > 0
                ? `${enquiryCounts.pending_received} received · ${enquiryCounts.pending_missed} missed awaiting outcome`
                : 'Scan incoming & missed calls outside CRM leads'}
            </Text>
          </View>
          <View style={styles.enquiryWidgetRight}>
            {enquiryCounts.open > 0 ? (
              <View style={styles.enquiryWidgetBadge}>
                <Text style={styles.enquiryWidgetBadgeText}>{enquiryCounts.open}</Text>
              </View>
            ) : null}
            <Text style={styles.enquiryWidgetArrow}>›</Text>
          </View>
        </Pressable>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Open institute fee structures directory"
          style={styles.enquiryWidgetCard}
          onPress={() => router.push('/fee-structures' as never)}
        >
          <View style={styles.enquiryWidgetIconWrap}>
            <Text style={styles.enquiryWidgetIcon}>🏛️</Text>
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.enquiryWidgetTitle}>Institute Fee Structures</Text>
            <Text style={styles.enquiryWidgetSub}>
              Country → Institute → Course fee sheets (JPEG &amp; PDF)
            </Text>
          </View>
          <View style={styles.enquiryWidgetRight}>
            <Text style={styles.enquiryWidgetArrow}>›</Text>
          </View>
        </Pressable>
      </View>

      <View style={styles.section}>
        <Text style={styles.sectionTitle}>Today's Progress</Text>
      
        <View style={styles.progressCard}>
          <View style={styles.progressHeader}>
            <Text style={styles.progressText}>
              {todayCalls} / {totalStudents} calls completed
            </Text>
      
            <Text style={styles.progressPercentage}>
              {Math.round(progress * 100)}%
            </Text>
          </View>
      
          <View style={styles.progressBar}>
            <View
              style={[
                styles.progressFill,
                {
                  width: `${progress * 100}%`,
                },
              ]}
            />
          </View>
      
          <Text style={styles.remainingText}>
            {remainingStudents === 0
              ? 'All students completed'
              : `${remainingStudents} students remaining`}
          </Text>
        </View>
      </View>

      {/* ------------------------------------------ */}
      {/* FOLLOW-UPS */}
      {/* ------------------------------------------ */}

      <View style={styles.section}>
        <View style={styles.followUpHeader}>
          <View>
            <Text style={styles.sectionTitle}>
              Follow-ups
            </Text>

            <Text style={styles.followUpSubtitle}>
              {allFollowUps.length === 0
                ? 'No follow-ups scheduled'
                : `${allFollowUps.length} follow-up${
                    allFollowUps.length === 1
                      ? ''
                      : 's'
                  }`}
            </Text>
          </View>

          {overdueFollowUps.length > 0 && (
            <View style={styles.overdueBadge}>
              <Text style={styles.overdueBadgeText}>
                {overdueFollowUps.length} Overdue
              </Text>
            </View>
          )}
        </View>

        {allFollowUps.length === 0 ? (
          <View style={styles.noFollowUpCard}>
            <Text style={styles.noFollowUpIcon}>
              📅
            </Text>

            <Text style={styles.noFollowUpTitle}>
              No follow-ups
            </Text>

            <Text style={styles.noFollowUpText}>
              Students scheduled for a call back
              will appear here.
            </Text>
          </View>
        ) : (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={
              styles.followUpList
            }
          >
            {allFollowUps.map((lead) => {
              const isOverdue =
                overdueFollowUps.some(
                  (item) => item.id === lead.id
                );

              const followUpDate =
                lead.followUpDate
                  ? new Date(
                      lead.followUpDate
                    )
                  : null;

              const formattedDate =
                followUpDate
                  ? followUpDate.toLocaleDateString(
                      'en-IN',
                      {
                        day: '2-digit',
                        month: 'short',
                        year: 'numeric',
                      }
                    )
                  : '';

              return (
                <Pressable
                  key={lead.id}
                  style={styles.followUpCard}
                  onPress={() => {
                    router.push({ pathname: '/follow-up-details', params: { id: lead.leadId || '', followup_id: lead.id } });
                  }}
                >
                  <View
                    style={
                      styles.followUpTopRow
                    }
                  >
                    <View
                      style={
                        styles.followUpAvatar
                      }
                    >
                      <Text
                        style={
                          styles.followUpAvatarText
                        }
                      >
                        {lead.name
                          .charAt(0)
                          .toUpperCase()}
                      </Text>
                    </View>

                    <View
                      style={
                        styles.followUpStudentInfo
                      }
                    >
                      <Text
                        style={
                          styles.followUpStudentName
                        }
                        numberOfLines={1}
                      >
                        {lead.name}
                      </Text>

                      <Text
                        style={
                          styles.followUpPhone
                        }
                      >
                        {maskPhoneNumber(lead.phone)}
                      </Text>
                    </View>
                  </View>

                  <View
                    style={[
                      styles.followUpDateBox,
                      isOverdue &&
                        styles.overdueDateBox,
                    ]}
                  >
                    <Text
                      style={
                        styles.followUpDateIcon
                      }
                    >
                      📅
                    </Text>

                    <View>
                      <Text
                        style={[
                          styles.followUpDateLabel,
                          isOverdue &&
                            styles.overdueDateLabel,
                        ]}
                      >
                        {followUpCategory(lead.followUpDate)}
                      </Text>

                      <Text
                        style={[
                          styles.followUpDateText,
                          isOverdue &&
                            styles.overdueDateText,
                        ]}
                      >
                        {formattedDate} {followUpDate?.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}
                      </Text>
                    </View>
                  </View>

                  <Pressable
                    style={styles.followUpCallButton}
                    disabled={!!lead.leadId && !leads.some(item => item.id === lead.leadId)}
                    onPress={(event) => {
                      event.stopPropagation();

                      router.push(lead.leadId
                        ? { pathname: '/dialer', params: { id: lead.leadId } }
                        : { pathname: '/direct-dialer', params: { phone_number: lead.phone } });
                    }}
                  >
                    <Text
                      style={
                        styles.followUpCallButtonText
                      }
                    >
                      📞 Call Student
                    </Text>
                  </Pressable>
                </Pressable>
              );
            })}
          </ScrollView>
        )}
      </View>

      {/* ------------------------------------------ */}
      {/* RECENT-CALLS */}
      {/* ------------------------------------------ */}

      <View style={styles.section}>
        <View style={styles.sectionHeader}>
          <View>
            <Text style={styles.sectionTitle}>
              Recent Activity
            </Text>
      
            <Text style={styles.sectionSubtitle}>
              Your latest calls
            </Text>
          </View>
      
          <TouchableOpacity
            onPress={() => router.push('/(tabs)/history')}
          >
            <Text style={styles.viewAllText}>
              View All
            </Text>
          </TouchableOpacity>
        </View>
      
        {recentActivity.length === 0 ? (
          <View style={styles.emptyCard}>
            <Text style={styles.emptyCardTitle}>
              No recent activity
            </Text>
      
            <Text style={styles.emptyCardText}>
              Your recent calls will appear here.
            </Text>
          </View>
        ) : (
          <View style={styles.activityList}>
            {recentActivity.map((call) => (
              <TouchableOpacity
                key={call.id}
                style={styles.activityCard}
                activeOpacity={0.8}
                onPress={() =>
                  router.push({
                    pathname: '/call-history-details',
                    params: {
                      id: call.id,
                    },
                  })
                }
              >
                <View style={styles.activityAvatar}>
                  <Text style={styles.activityAvatarText}>
                    {call.leadName
                      .split(' ')
                      .map((word) => word[0])
                      .join('')
                      .slice(0, 2)
                      .toUpperCase()}
                  </Text>
                </View>
      
                <View style={styles.activityContent}>
                  <Text
                    style={styles.activityName}
                    numberOfLines={1}
                  >
                    {call.leadName}
                  </Text>
      
                  <Text style={styles.activityPhone}>
                    {maskPhoneNumber(call.phone)}
                  </Text>
      
                  <Text style={styles.activityTime}>
                    {new Date(call.calledAt).toLocaleString()}
                  </Text>
                </View>
      
                <View style={styles.activityRight}>
                  <View
                    style={[
                      styles.outcomeBadge,
                      {
                        backgroundColor:
                          call.outcome === 'interested'
                            ? colors.successSoft
                            : call.outcome === 'not_interested'
                            ? colors.dangerSoft
                            : call.outcome === 'call_back'
                            ? colors.warningSoft
                            : colors.surfaceMuted,
                      },
                    ]}
                  >
                    <Text style={styles.outcomeBadgeText}>
                      {call.outcome === 'interested'
                        ? 'Interested'
                        : call.outcome === 'not_interested'
                        ? 'Not Interested'
                        : call.outcome === 'no_answer'
                        ? 'No Answer'
                        : call.outcome === 'busy'
                        ? 'Busy'
                        : call.outcome === 'call_back'
                        ? 'Call Back'
                        : call.outcome === 'wrong_number'
                        ? 'Wrong Number'
                        : getStatusLabel(call.outcome)}
                    </Text>
                  </View>
      
                  <Text style={styles.chevron}>
                    ›
                  </Text>
                </View>
              </TouchableOpacity>
            ))}
          </View>
        )}
      </View>

      <View style={styles.section}>
        <View style={styles.sessionHeader}>
          <Text style={styles.sectionTitle}>
            Dialer Session
          </Text>
      
          <View
            style={[
              styles.sessionStatus,
              session.status === 'active'
                ? styles.sessionActive
                : session.status === 'paused'
                ? styles.sessionPaused
                : styles.sessionStopped,
            ]}
          >
            <Text style={styles.sessionStatusText}>
              {session.status === 'active'
                ? 'Active'
                : session.status === 'paused'
                ? 'Paused'
                : session.status === 'stopped'
                ? 'Stopped'
                : 'Not Started'}
            </Text>
          </View>
        </View>
      
        <View style={styles.sessionCard}>
          <View style={styles.sessionMainStat}>
            <Text style={styles.sessionMainNumber}>
              {callsAttempted}
            </Text>
      
            <Text style={styles.sessionMainLabel}>
              Calls Attempted
            </Text>
          </View>
      
          <View style={styles.sessionGrid}>
            <View style={styles.sessionStat}>
              <Text style={styles.sessionStatNumber}>
                {interested}
              </Text>
              <Text style={styles.sessionStatLabel}>
                Interested
              </Text>
            </View>
      
            <View style={styles.sessionStat}>
              <Text style={styles.sessionStatNumber}>
                {notInterested}
              </Text>
              <Text style={styles.sessionStatLabel}>
                Not Interested
              </Text>
            </View>
      
            <View style={styles.sessionStat}>
              <Text style={styles.sessionStatNumber}>
                {noAnswer}
              </Text>
              <Text style={styles.sessionStatLabel}>
                No Answer
              </Text>
            </View>
      
            <View style={styles.sessionStat}>
              <Text style={styles.sessionStatNumber}>
                {busy}
              </Text>
              <Text style={styles.sessionStatLabel}>
                Busy
              </Text>
            </View>
      
            <View style={styles.sessionStat}>
              <Text style={styles.sessionStatNumber}>
                {callBack}
              </Text>
              <Text style={styles.sessionStatLabel}>
                Call Back
              </Text>
            </View>
      
            <View style={styles.sessionStat}>
              <Text style={styles.sessionStatNumber}>
                {wrongNumber}
              </Text>
              <Text style={styles.sessionStatLabel}>
                Wrong Number
              </Text>
            </View>
      
            <View style={styles.sessionStat}>
              <Text style={styles.sessionStatNumber}>
                {skipped}
              </Text>
              <Text style={styles.sessionStatLabel}>
                Skipped
              </Text>
            </View>
          </View>
        </View>
      </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const createStyles = (colors: AppColors) => StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background,
    paddingHorizontal: 20,
  },

  profileHeaderCard: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 14,
    borderRadius: 18,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    marginTop: 8,
    marginBottom: 14,
    elevation: 2,
    shadowColor: '#000',
    shadowOpacity: 0.04,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
  },
  avatarWrap: {
    position: 'relative',
  },
  onlineBadge: {
    position: 'absolute',
    bottom: -1,
    right: -1,
    width: 12,
    height: 12,
    borderRadius: 6,
    backgroundColor: '#10B981',
    borderWidth: 2,
    borderColor: colors.surface,
  },
  greetingText: {
    fontSize: 12,
    fontWeight: '500',
    color: colors.muted,
  },
  roleTag: {
    backgroundColor: colors.accentSoft || '#EBF3FF',
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 6,
  },
  roleTagText: {
    fontSize: 10,
    fontWeight: '700',
    color: colors.primary,
  },
  displayName: {
    fontSize: 17,
    fontWeight: '800',
    color: colors.text,
    letterSpacing: -0.2,
    marginTop: 2,
  },
  profileActionPill: {
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 12,
    backgroundColor: colors.accentSoft || '#EBF3FF',
    borderWidth: 1,
    borderColor: colors.border,
  },
  profileActionText: {
    fontSize: 12,
    fontWeight: '700',
    color: colors.primary,
  },

  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingTop: 16,
    paddingBottom: 12,
  },

  greeting: {
    fontSize: 14,
    color: colors.muted,
    marginBottom: 4,
  },

  title: {
    fontSize: 24,
    fontWeight: '700',
    color: colors.text,
  },

  profileCircle: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },

  profileText: {
    color: colors.onPrimary,
    fontSize: 18,
    fontWeight: '700',
  },

  statsContainer: {
    flexDirection: 'row',
    gap: 10,
    marginBottom: 12,
  },

  statCard: {
    flex: 1,
    backgroundColor: colors.surface,
    borderRadius: 14,
    paddingVertical: 10,
    alignItems: 'center',
  },

  statNumber: {
    fontSize: 20,
    fontWeight: '700',
    color: colors.text,
    marginBottom: 5,
  },

  statLabel: {
    fontSize: 11,
    color: colors.muted,
    textAlign: 'center',
  },

  section: {
    marginBottom: 26,
  },

  sectionTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: colors.text,
    marginBottom: 12,
  },

  quickActionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginBottom: 12,
  },

  startButton: {
    flex: 1,
    backgroundColor: colors.primary,
    borderRadius: 14,
    paddingVertical: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },

  startButtonText: {
    color: colors.onPrimary,
    fontSize: 16,
    fontWeight: '700',
  },

  directDialerButton: {
    width: 54,
    height: 54,
    borderRadius: 14,
    backgroundColor: colors.surface,
    borderWidth: 1.5,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },

  keypadGrid: {
    width: 22,
    height: 22,
    justifyContent: 'space-between',
    alignItems: 'center',
  },

  keypadRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    width: '100%',
  },

  keypadDot: {
    width: 4.5,
    height: 4.5,
    borderRadius: 2.25,
    backgroundColor: colors.primary,
  },

  actionRow: {
    flexDirection: 'row',
    gap: 12,
  },

  actionCard: {
    flex: 1,
    backgroundColor: colors.surface,
    borderRadius: 14,
    paddingVertical: 20,
    alignItems: 'center',
  },

  actionIcon: {
    color: colors.text,
    fontSize: 24,
    marginBottom: 8,
  },

  actionText: {
    fontSize: 14,
    fontWeight: '600',
    color: colors.secondary,
  },

  progressCard: {
    backgroundColor: colors.surface,
    borderRadius: 14,
    padding: 18,
  },

  progressTitle: {
    fontSize: 15,
    fontWeight: '600',
    color: colors.text,
    marginBottom: 6,
  },

  progressSubtitle: {
    fontSize: 13,
    lineHeight: 19,
    color: colors.muted,
  },
  progressHeader: {
  flexDirection: 'row',
  justifyContent: 'space-between',
  alignItems: 'center',
  marginBottom: 12,
},

progressBar: {
  width: '100%',
  height: 10,
  borderRadius: 5,
  backgroundColor: colors.border,
  overflow: 'hidden',
},

progressFill: {
  height: '100%',
  borderRadius: 5,
  backgroundColor: colors.primary,
},

progressPercentage: {
    color: colors.text,
  fontSize: 16,
  fontWeight: '700',
},

remainingText: {
    color: colors.muted,
  marginTop: 10,
  fontSize: 13,
},

sessionHeader: {
  flexDirection: 'row',
  justifyContent: 'space-between',
  alignItems: 'center',
},

sessionStatus: {
  paddingHorizontal: 10,
  paddingVertical: 5,
  borderRadius: 20,
  marginBottom: 12,
},

sessionActive: {
  backgroundColor: colors.successSoft,
},

sessionPaused: {
  backgroundColor: colors.warningSoft,
},

sessionStopped: {
  backgroundColor: colors.dangerSoft,
},

sessionStatusText: {
  fontSize: 11,
  fontWeight: '700',
  color: colors.secondary,
},

sessionCard: {
  backgroundColor: colors.surface,
  borderRadius: 14,
  padding: 18,
},

sessionMainStat: {
  alignItems: 'center',
  paddingBottom: 16,
  borderBottomWidth: 1,
  borderBottomColor: colors.border,
},

sessionMainNumber: {
  fontSize: 32,
  fontWeight: '800',
  color: colors.accent,
},

sessionMainLabel: {
  marginTop: 3,
  fontSize: 13,
  color: colors.muted,
},

sessionGrid: {
  flexDirection: 'row',
  flexWrap: 'wrap',
  marginTop: 14,
},

sessionStat: {
  width: '33.33%',
  alignItems: 'center',
  marginBottom: 15,
},

sessionStatNumber: {
  fontSize: 19,
  fontWeight: '700',
  color: colors.text,
},

sessionStatLabel: {
  fontSize: 10,
  color: colors.muted,
  textAlign: 'center',
  marginTop: 3,
},

  // ------------------------------------------
  // FOLLOW-UP STYLES
  // ------------------------------------------

  followUpHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
  },

  followUpSubtitle: {
    marginTop: -6,
    marginBottom: 12,
    fontSize: 12,
    color: colors.muted,
  },

  overdueBadge: {
    backgroundColor: colors.dangerSoft,
    borderRadius: 20,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },

  overdueBadgeText: {
    fontSize: 11,
    fontWeight: '700',
    color: colors.danger,
  },

  followUpList: {
    paddingRight: 10,
  },

  followUpCard: {
    width: 320,
    backgroundColor: colors.surface,
    borderRadius: 16,
    padding: 16,
    marginRight: 12,
  },

  followUpTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },

  followUpAvatar: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: colors.accentSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },

  followUpAvatarText: {
    fontSize: 17,
    fontWeight: '700',
    color: colors.accent,
  },

  followUpStudentInfo: {
    flex: 1,
    marginLeft: 12,
  },

  followUpStudentName: {
    fontSize: 15,
    fontWeight: '700',
    color: colors.text,
  },

  followUpPhone: {
    marginTop: 4,
    fontSize: 12,
    color: colors.muted,
  },

  followUpDateBox: {
    marginTop: 14,
    padding: 10,
    backgroundColor: colors.accentSoft,
    borderRadius: 10,
    flexDirection: 'row',
    alignItems: 'center',
  },

  overdueDateBox: {
    backgroundColor: colors.dangerSoft,
  },

  followUpDateIcon: {
    color: colors.text,
    fontSize: 18,
    marginRight: 9,
  },

  followUpDateLabel: {
    fontSize: 10,
    fontWeight: '600',
    color: colors.accent,
  },

  overdueDateLabel: {
    color: colors.danger,
  },

  followUpDateText: {
    marginTop: 2,
    fontSize: 13,
    fontWeight: '700',
    color: colors.accent,
  },

  overdueDateText: {
    color: colors.danger,
  },

  followUpCallButton: {
    marginTop: 12,
    backgroundColor: colors.primary,
    borderRadius: 10,
    paddingVertical: 11,
    alignItems: 'center',
  },

  followUpCallButtonText: {
    color: colors.onPrimary,
    fontSize: 13,
    fontWeight: '700',
  },

  noFollowUpCard: {
    backgroundColor: colors.surface,
    borderRadius: 16,
    padding: 24,
    alignItems: 'center',
  },

  noFollowUpIcon: {
    color: colors.text,
    fontSize: 32,
    marginBottom: 8,
  },

  noFollowUpTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: colors.text,
  },

  noFollowUpText: {
    marginTop: 5,
    fontSize: 12,
    color: colors.muted,
    textAlign: 'center',
    lineHeight: 18,
  },

sectionHeader: {
  flexDirection: 'row',
  alignItems: 'center',
  justifyContent: 'space-between',
  marginBottom: 12,
},

sectionSubtitle: {
    color: colors.muted,
  marginTop: 3,
  fontSize: 13,
},

viewAllText: {
    color: colors.text,
  fontSize: 14,
  fontWeight: '600',
},

emptyCard: {
  padding: 20,
  borderRadius: 16,
  alignItems: 'center',
  backgroundColor: colors.surfaceMuted,
},

emptyCardTitle: {
    color: colors.text,
  fontSize: 15,
  fontWeight: '600',
},

emptyCardText: {
    color: colors.muted,
  marginTop: 5,
  fontSize: 13,
},

activityList: {
  gap: 10,
},

activityCard: {
  flexDirection: 'row',
  alignItems: 'center',
  padding: 14,
  borderRadius: 16,
  backgroundColor: colors.background,
},

activityAvatar: {
  width: 44,
  height: 44,
  borderRadius: 22,
  alignItems: 'center',
  justifyContent: 'center',
  backgroundColor: colors.border,
},

activityAvatarText: {
    color: colors.text,
  fontSize: 13,
  fontWeight: '700',
},

activityContent: {
  flex: 1,
  marginLeft: 12,
},

activityName: {
    color: colors.text,
  fontSize: 15,
  fontWeight: '700',
},

activityPhone: {
    color: colors.muted,
  marginTop: 2,
  fontSize: 12,
},

activityTime: {
    color: colors.muted,
  marginTop: 3,
  fontSize: 11,
},

activityRight: {
  alignItems: 'flex-end',
  marginLeft: 8,
},

outcomeBadge: {
  paddingHorizontal: 8,
  paddingVertical: 5,
  borderRadius: 8,
},

outcomeBadgeText: {
    color: colors.text,
  fontSize: 10,
  fontWeight: '700',
},

chevron: {
    color: colors.muted,
  marginTop: 4,
  fontSize: 22,
},
scrollContent: {
  paddingBottom: 110,
},

progressText: {
    color: colors.text,
  fontSize: 14,
  fontWeight: '600',
},
enquiryWidgetCard: {
  marginTop: 12,
  flexDirection: 'row',
  alignItems: 'center',
  gap: 12,
  backgroundColor: colors.surface,
  borderRadius: 14,
  padding: 13,
  borderWidth: 1,
  borderColor: colors.border,
},
enquiryWidgetIconWrap: {
  width: 40,
  height: 40,
  borderRadius: 12,
  backgroundColor: colors.accentSoft,
  alignItems: 'center',
  justifyContent: 'center',
},
enquiryWidgetIcon: {
  fontSize: 19,
},
enquiryWidgetTitle: {
  fontSize: 14,
  fontWeight: '700',
  color: colors.text,
},
enquiryWidgetSub: {
  fontSize: 12,
  color: colors.muted,
  marginTop: 2,
},
enquiryWidgetRight: {
  flexDirection: 'row',
  alignItems: 'center',
  gap: 6,
},
enquiryWidgetBadge: {
  minWidth: 24,
  height: 24,
  borderRadius: 12,
  backgroundColor: colors.danger,
  alignItems: 'center',
  justifyContent: 'center',
  paddingHorizontal: 6,
},
enquiryWidgetBadgeText: {
  color: '#FFFFFF',
  fontSize: 11.5,
  fontWeight: '800',
},
enquiryWidgetArrow: {
  fontSize: 22,
  color: colors.muted,
  fontWeight: '700',
},
});
