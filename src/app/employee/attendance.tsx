import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { router } from 'expo-router';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuth } from '@/context/AuthContext';
import { useAppTheme, useAppStyles, type AppColors } from '@/context/AppThemeContext';
import { useActivity } from '@/context/ActivityContext';
import {
  useEmployeeWorkspace,
  type AttendanceRequestItem,
  type EmployeeAttendanceSummaryBucket,
  type EmployeeShiftDayRecord,
} from '@/context/EmployeeWorkspaceContext';
import { getEmployeeAttendanceOverview } from '@/services/employee';
import { AttendanceRequestModal } from '@/components/AttendanceRequestModal';

type SubTab = 'records' | 'requests' | 'photos';
type DayStatusFilter = 'ALL' | 'PRESENT' | 'ABSENT' | 'HOLIDAY' | 'SUNDAY' | 'LEAVE';

function formatTime(isoString?: string | null): string {
  if (!isoString) return '—';
  try {
    const d = new Date(isoString);
    if (isNaN(d.getTime())) return '—';
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: true });
  } catch {
    return '—';
  }
}

function formatDateLong(dateStr?: string | null): string {
  if (!dateStr) return 'Today';
  try {
    const parts = dateStr.split('-');
    if (parts.length === 3) {
      const [y, m, d] = parts.map(Number);
      const date = new Date(y, m - 1, d);
      if (!isNaN(date.getTime())) {
        return date.toLocaleDateString('en-IN', {
          weekday: 'short',
          day: 'numeric',
          month: 'short',
          year: 'numeric',
        });
      }
    }
    const date = new Date(dateStr);
    if (!isNaN(date.getTime())) {
      return date.toLocaleDateString('en-IN', {
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      });
    }
    return dateStr;
  } catch {
    return dateStr || 'Today';
  }
}

function formatSecondsHm(totalSeconds?: number | null): string {
  if (!totalSeconds || totalSeconds < 0) return '0h 0m';
  const sec = Math.floor(totalSeconds);
  const hours = Math.floor(sec / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m`;
}

function calculateShiftDuration(inStr?: string | null, outStr?: string | null): string {
  if (!inStr) return '—';
  const start = new Date(inStr).getTime();
  if (isNaN(start)) return '—';
  const end = outStr ? new Date(outStr).getTime() : Date.now();
  if (isNaN(end) || end < start) return '—';
  const diffMinutes = Math.floor((end - start) / 60000);
  const hours = Math.floor(diffMinutes / 60);
  const mins = diffMinutes % 60;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m`;
}

function isPresentStatus(code?: string): boolean {
  return (
    code === 'FULL_SHIFT' ||
    code === 'SHORT_SHIFT' ||
    code === 'ACTIVE_SHIFT' ||
    code === 'ACTIVE' ||
    code === 'MISSING_CHECKOUT' ||
    code === 'PRESENT' ||
    code === 'WFH'
  );
}

const EMPTY_BUCKET: EmployeeAttendanceSummaryBucket = {
  present: 0,
  full_shift: 0,
  short_shift: 0,
  active_shift: 0,
  missing_checkout: 0,
  absent: 0,
  holiday: 0,
  sunday: 0,
  leave: 0,
  not_started: 0,
  total_days: 0,
  eligible_working_days: 0,
  attendance_pct: 0,
  total_shift_seconds: 0,
  total_shift_hours: 0,
  total_shift_formatted: '0h 0m',
  total_net_seconds: 0,
  total_net_hours: 0,
  total_net_formatted: '0h 0m',
  total_break_seconds: 0,
  total_break_formatted: '0h 0m',
};

export default function AttendanceScreen() {
  const { token } = useAuth();
  const { colors, mode } = useAppTheme();
  const styles = useAppStyles(createStyles);
  const { width: windowWidth, fontScale } = useWindowDimensions();
  const isCompactWidth = windowWidth < 360 || fontScale >= 1.2;
  const isVeryNarrow = windowWidth < 340 || fontScale >= 1.25;
  const kpiColumns = isCompactWidth ? 2 : 3;
  const { data, refreshing, load, cancelAttendanceRequest } = useEmployeeWorkspace();
  const {
    session,
    hasActiveSession,
    elapsedGross,
    elapsedNet,
    elapsedBreak,
    mutating: shiftMutating,
    startShift,
    refreshCurrent,
  } = useActivity();

  const [activeTab, setActiveTab] = useState<SubTab>('records');
  const [selectedScope, setSelectedScope] = useState<string>('CURRENT');
  const [statusFilter, setStatusFilter] = useState<DayStatusFilter>('ALL');
  const [extraMonthRecords, setExtraMonthRecords] = useState<Record<string, EmployeeShiftDayRecord[]>>({});
  const [loadingMonth, setLoadingMonth] = useState(false);
  const [requestModalVisible, setRequestModalVisible] = useState(false);
  const [cancellingId, setCancellingId] = useState<number | null>(null);

  const overview = data?.attendance_overview;
  const todayDate = data?.date || new Date().toISOString().slice(0, 10);
  const currentMonthKey = overview?.current_month || todayDate.slice(0, 7);

  // Resolve effective selected scope ('ALL' or 'YYYY-MM')
  const effectiveMonthKey = selectedScope === 'CURRENT' ? currentMonthKey : selectedScope;

  const handleRefreshAll = useCallback(async () => {
    await Promise.all([load(), refreshCurrent()]);
  }, [load, refreshCurrent]);

  // Ensure initial workspace load if user navigated straight to Attendance tab
  useEffect(() => {
    if (!data && token) {
      void load();
    }
  }, [data, token, load]);

  // Fetch older month daily records on demand if outside the initial 366-day snapshot
  useEffect(() => {
    if (
      !token ||
      effectiveMonthKey === 'ALL' ||
      !overview ||
      extraMonthRecords[effectiveMonthKey]
    ) {
      return;
    }
    const alreadyHasMonth = overview.daily_records.some(
      (r) => (r.month || r.date.slice(0, 7)) === effectiveMonthKey,
    );
    if (alreadyHasMonth) return;

    let cancelled = false;
    setLoadingMonth(true);
    getEmployeeAttendanceOverview(token, effectiveMonthKey)
      .then((res) => {
        if (!cancelled && res?.daily_records) {
          setExtraMonthRecords((prev) => ({
            ...prev,
            [effectiveMonthKey]: res.daily_records,
          }));
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoadingMonth(false);
      });
    return () => {
      cancelled = true;
    };
  }, [token, effectiveMonthKey, overview, extraMonthRecords]);

  const todayRecord = useMemo(() => {
    if (overview?.today_shift) return overview.today_shift;
    return data?.attendance?.find((a) => a.date === todayDate) || null;
  }, [overview?.today_shift, data?.attendance, todayDate]);

  const liveSessionIsToday = Boolean(hasActiveSession && session && session.date === todayDate);
  const shiftInIso = liveSessionIsToday ? session?.started_at : (todayRecord?.in_time || todayRecord?.checked_in);
  const shiftOutIso = liveSessionIsToday ? null : (todayRecord?.out_time || todayRecord?.checked_out);
  const hasShiftStartedToday = Boolean(liveSessionIsToday || shiftInIso);
  const hasShiftEndedToday = Boolean(!liveSessionIsToday && shiftInIso && shiftOutIso);
  const isPausedToday = Boolean(liveSessionIsToday && session?.status === 'PAUSED');

  const todayInDisplay = liveSessionIsToday
    ? formatTime(session?.started_at)
    : todayRecord?.in_time_formatted && todayRecord.in_time_formatted !== '—'
    ? todayRecord.in_time_formatted
    : formatTime(shiftInIso);

  const todayOutDisplay = liveSessionIsToday
    ? isPausedToday
      ? 'On Break'
      : 'Active'
    : todayRecord?.out_time_formatted && todayRecord.out_time_formatted !== '—'
    ? todayRecord.out_time_formatted
    : formatTime(shiftOutIso);

  const todayTotalHoursDisplay = liveSessionIsToday
    ? formatSecondsHm(elapsedGross)
    : hasShiftStartedToday
    ? todayRecord?.total_hours_formatted && todayRecord.total_hours_formatted !== '—'
      ? todayRecord.total_hours_formatted
      : calculateShiftDuration(shiftInIso, shiftOutIso)
    : '—';

  const todayNetDisplay = liveSessionIsToday
    ? formatSecondsHm(elapsedNet)
    : todayRecord?.net_work_formatted || null;
  const todayBreakSeconds = liveSessionIsToday ? elapsedBreak : (todayRecord?.break_seconds || 0);

  const monthsList = overview?.months || [];
  const activeSummaryBucket: EmployeeAttendanceSummaryBucket = useMemo(() => {
    if (!overview) {
      const list = data?.attendance || [];
      const present = list.filter((a) => isPresentStatus(a.status_code || a.status) || !!a.checked_in).length;
      return { ...EMPTY_BUCKET, present, total_days: list.length };
    }
    if (effectiveMonthKey === 'ALL') {
      return overview.all_months;
    }
    return monthsList.find((m) => m.month === effectiveMonthKey) || EMPTY_BUCKET;
  }, [overview, effectiveMonthKey, monthsList, data?.attendance]);

  const activeScopeTitle = useMemo(() => {
    if (effectiveMonthKey === 'ALL') {
      const count = overview?.all_months?.months_count || monthsList.length || 1;
      return `All Months Summary (${count} ${count === 1 ? 'Month' : 'Months'})`;
    }
    const found = monthsList.find((m) => m.month === effectiveMonthKey);
    return found ? `${found.label} Summary` : `${effectiveMonthKey} Summary`;
  }, [effectiveMonthKey, overview?.all_months?.months_count, monthsList]);

  const baseDailyRecords = useMemo(() => {
    const base = overview?.daily_records || data?.attendance || [];
    if (effectiveMonthKey === 'ALL') {
      return base;
    }
    const fromSnapshot = base.filter((r) => (r.month || r.date.slice(0, 7)) === effectiveMonthKey);
    if (fromSnapshot.length > 0) return fromSnapshot;
    return extraMonthRecords[effectiveMonthKey] || [];
  }, [overview?.daily_records, data?.attendance, effectiveMonthKey, extraMonthRecords]);

  const filteredDailyRecords = useMemo(() => {
    if (statusFilter === 'ALL') return baseDailyRecords;
    return baseDailyRecords.filter((r) => {
      const code = r.status_code || r.status;
      if (statusFilter === 'PRESENT') return isPresentStatus(code);
      if (statusFilter === 'ABSENT') return code === 'ABSENT';
      if (statusFilter === 'HOLIDAY') return code === 'HOLIDAY';
      if (statusFilter === 'SUNDAY') return code === 'WEEK_OFF';
      if (statusFilter === 'LEAVE') return code === 'LEAVE' || code === 'ON_LEAVE';
      return true;
    });
  }, [baseDailyRecords, statusFilter]);

  const requests = data?.attendance_requests || [];
  const photoRequests = data?.photo_requests || [];

  const handleStartShiftPress = async () => {
    try {
      await startShift();
      await load();
    } catch {
      router.push('/activity' as never);
    }
  };

  const handleCancelRequest = (req: AttendanceRequestItem) => {
    Alert.alert(
      'Cancel Request',
      `Are you sure you want to cancel your ${req.request_type_display} for ${req.date}?`,
      [
        { text: 'No', style: 'cancel' },
        {
          text: 'Yes, Cancel',
          style: 'destructive',
          onPress: async () => {
            setCancellingId(req.id);
            try {
              await cancelAttendanceRequest(req.id);
              Alert.alert('Request Cancelled', 'Your request has been cancelled.');
            } catch (e: unknown) {
              Alert.alert('Error', e instanceof Error ? e.message : 'Failed to cancel request.');
            } finally {
              setCancellingId(null);
            }
          },
        },
      ],
    );
  };

  const getStatusColors = (code?: string) => {
    const greenFg = mode === 'dark' ? colors.success : '#047857';
    switch (code) {
      case 'FULL_SHIFT':
      case 'PRESENT':
        return { bg: colors.successSoft, fg: greenFg };
      case 'ACTIVE_SHIFT':
      case 'ACTIVE':
        return { bg: colors.accentSoft, fg: colors.primary };
      case 'SHORT_SHIFT':
        return { bg: colors.warningSoft, fg: colors.warning };
      case 'ABSENT':
      case 'MISSING_CHECKOUT':
        return { bg: colors.dangerSoft, fg: colors.danger };
      case 'HOLIDAY':
        return {
          bg: mode === 'dark' ? '#172554' : '#DBEAFE',
          fg: mode === 'dark' ? '#60A5FA' : '#1D4ED8',
        };
      case 'WEEK_OFF':
        return {
          bg: mode === 'dark' ? '#2E1065' : '#F3E8FF',
          fg: mode === 'dark' ? '#C084FC' : '#7E22CE',
        };
      case 'LEAVE':
      case 'ON_LEAVE':
        return { bg: colors.orangeSoft, fg: colors.orange };
      default:
        return { bg: colors.surfaceMuted, fg: colors.muted };
    }
  };

  const todayBadgeCode = liveSessionIsToday
    ? 'ACTIVE_SHIFT'
    : hasShiftEndedToday
    ? todayRecord?.status_code || 'FULL_SHIFT'
    : todayRecord?.status_code || 'NOT_STARTED';
  const todayBadgeStyle = getStatusColors(todayBadgeCode);
  const todayStatusText = liveSessionIsToday
    ? isPausedToday
      ? '● Shift Paused (Break)'
      : '● In Shift (Active)'
    : hasShiftEndedToday
    ? '● Shift Completed'
    : todayRecord?.status_label || '○ Shift Not Started';

  const greenText = mode === 'dark' ? colors.success : '#047857';
  const blueText = mode === 'dark' ? '#60A5FA' : '#1D4ED8';
  const purpleText = mode === 'dark' ? '#C084FC' : '#7E22CE';

  const kpiRows = useMemo(() => {
    const items: Array<{
      key: string;
      value: string | number;
      valueColor: string;
      isDuration?: boolean;
      label: string;
      sub: string;
      filter?: DayStatusFilter;
    }> = [
      {
        key: 'present',
        value: activeSummaryBucket.present,
        valueColor: greenText,
        label: 'Attendance',
        sub: `Full ${activeSummaryBucket.full_shift} • Short ${activeSummaryBucket.short_shift}`,
        filter: 'PRESENT',
      },
      {
        key: 'absent',
        value: activeSummaryBucket.absent,
        valueColor: colors.danger,
        label: 'Absent',
        sub: 'Unexcused days',
        filter: 'ABSENT',
      },
      {
        key: 'holiday',
        value: activeSummaryBucket.holiday,
        valueColor: blueText,
        label: 'Holiday',
        sub: 'Company holidays',
        filter: 'HOLIDAY',
      },
      {
        key: 'sunday',
        value: activeSummaryBucket.sunday,
        valueColor: purpleText,
        label: 'Sunday',
        sub: 'Weekly offs',
        filter: 'SUNDAY',
      },
      {
        key: 'leave',
        value: activeSummaryBucket.leave,
        valueColor: colors.orange,
        label: 'Leave',
        sub: 'Approved leaves',
        filter: 'LEAVE',
      },
      {
        key: 'shift_hours',
        value: activeSummaryBucket.total_shift_formatted,
        valueColor: colors.primary,
        isDuration: true,
        label: 'Shift Hours',
        sub: `Net ${activeSummaryBucket.total_net_formatted}`,
      },
    ];
    const rows: Array<typeof items> = [];
    for (let i = 0; i < items.length; i += kpiColumns) {
      rows.push(items.slice(i, i + kpiColumns));
    }
    return rows;
  }, [activeSummaryBucket, greenText, blueText, purpleText, colors.danger, colors.orange, colors.primary, kpiColumns]);

  return (
    <SafeAreaView style={styles.container}>
      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={handleRefreshAll}
            tintColor={colors.accent}
          />
        }
      >
        {/* Header */}
        <View style={styles.headerRow}>
          <View style={styles.headerTitleWrap}>
            <Text
              style={[styles.pageTitle, isCompactWidth && styles.pageTitleCompact]}
              numberOfLines={2}
            >
              Attendance &amp; Shifts
            </Text>
            <Text style={styles.pageSubtitle}>{formatDateLong(todayDate)}</Text>
          </View>
          {overview?.all_months ? (
            <View
              style={[
                styles.enrollmentBadge,
                {
                  backgroundColor: colors.accentSoft,
                  borderColor: colors.primary,
                },
              ]}
            >
              <Text
                style={[styles.enrollmentBadgeText, { color: colors.primary }]}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.85}
              >
                {overview.all_months.attendance_pct}% Attendance
              </Text>
            </View>
          ) : null}
        </View>

        {/* ================= 1. TODAY'S SHIFT STATUS CARD ================= */}
        <View style={styles.todayCard}>
          <View style={styles.todayCardHeader}>
            <View style={styles.todayDateWrap}>
              <Text style={styles.todayLabel}>TODAY&apos;S SHIFT</Text>
              <Text style={styles.todayDateText}>{formatDateLong(todayDate)}</Text>
            </View>
            <View style={[styles.statusPill, { backgroundColor: todayBadgeStyle.bg }]}>
              <Text style={[styles.statusPillText, { color: todayBadgeStyle.fg }]}>
                {todayStatusText}
              </Text>
            </View>
          </View>

          {/* Shift Start / Shift End / Total Hours Grid */}
          <View style={styles.timeGrid}>
            <View style={styles.timeCol}>
              <Text
                style={styles.timeColLabel}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.75}
              >
                IN TIME
              </Text>
              <Text
                style={styles.timeColSubHint}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.75}
              >
                Shift Start
              </Text>
              <Text
                style={styles.timeColValue}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.72}
              >
                {todayInDisplay}
              </Text>
            </View>
            <View style={styles.timeDivider} />
            <View style={styles.timeCol}>
              <Text
                style={styles.timeColLabel}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.75}
              >
                OUT TIME
              </Text>
              <Text
                style={styles.timeColSubHint}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.75}
              >
                Shift End
              </Text>
              <Text
                style={styles.timeColValue}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.72}
              >
                {todayOutDisplay}
              </Text>
            </View>
            <View style={styles.timeDivider} />
            <View style={styles.timeCol}>
              <Text
                style={styles.timeColLabel}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.75}
              >
                TOTAL HOURS
              </Text>
              <Text
                style={styles.timeColSubHint}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.75}
              >
                Start → End
              </Text>
              <Text
                style={[
                  styles.timeColValue,
                  { color: colors.primary, fontWeight: '800' },
                ]}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.72}
              >
                {todayTotalHoursDisplay}
              </Text>
            </View>
          </View>

          {hasShiftStartedToday && todayNetDisplay ? (
            <Text style={styles.netHoursCaption}>
              Net Work Time: <Text style={{ fontWeight: '700', color: colors.text }}>{todayNetDisplay}</Text>
              {todayBreakSeconds > 0 ? ` • Break: ${formatSecondsHm(todayBreakSeconds)}` : ''}
            </Text>
          ) : null}

          {/* Shift Controls Row */}
          <View style={[styles.actionButtonsRow, isVeryNarrow && styles.actionButtonsStack]}>
            {liveSessionIsToday ? (
              <Pressable
                accessibilityRole="button"
                onPress={() => router.push('/activity' as never)}
                style={[styles.punchInBtn, isVeryNarrow && styles.actionBtnFullWidth]}
              >
                <Text style={styles.punchBtnIcon}>⏱️</Text>
                <Text
                  style={styles.punchInText}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.78}
                >
                  Manage Shift
                </Text>
              </Pressable>
            ) : !hasShiftEndedToday ? (
              <Pressable
                accessibilityRole="button"
                disabled={shiftMutating}
                onPress={handleStartShiftPress}
                style={[
                  styles.punchInBtn,
                  isVeryNarrow && styles.actionBtnFullWidth,
                  shiftMutating && { opacity: 0.6 },
                ]}
              >
                {shiftMutating ? (
                  <ActivityIndicator color={colors.onPrimary} size="small" />
                ) : (
                  <>
                    <Text style={styles.punchBtnIcon}>▶</Text>
                    <Text
                      style={styles.punchInText}
                      numberOfLines={1}
                      adjustsFontSizeToFit
                      minimumFontScale={0.78}
                    >
                      Start Shift
                    </Text>
                  </>
                )}
              </Pressable>
            ) : (
              <Pressable
                accessibilityRole="button"
                onPress={() => router.push('/activity' as never)}
                style={[styles.punchInBtn, isVeryNarrow && styles.actionBtnFullWidth]}
              >
                <Text style={styles.punchBtnIcon}>📋</Text>
                <Text
                  style={styles.punchInText}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.78}
                >
                  Shift Timeline
                </Text>
              </Pressable>
            )}

            <Pressable
              accessibilityRole="button"
              onPress={() => setRequestModalVisible(true)}
              style={[styles.punchOutBtn, isVeryNarrow && styles.actionBtnFullWidth]}
            >
              <Text style={styles.punchBtnIcon}>⏰</Text>
              <Text
                style={styles.punchOutText}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.78}
              >
                Shift Request
              </Text>
            </Pressable>
          </View>
        </View>

        {/* ================= 2. MONTH / ALL-MONTHS SELECTOR & BREAKDOWN ================= */}
        <View style={styles.summarySectionCard}>
          <View style={styles.summaryTitleRow}>
            <Text style={[styles.sectionHeading, styles.summaryHeading]}>
              {activeScopeTitle}
            </Text>
            <View style={[styles.summaryRatePill, { backgroundColor: colors.accentSoft }]}>
              <Text
                style={styles.summaryRateBadge}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.85}
              >
                {activeSummaryBucket.attendance_pct}% Present
              </Text>
            </View>
          </View>

          {/* Month Selector Pills */}
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.monthPillsRow}
          >
            <Pressable
              accessibilityRole="button"
              onPress={() => setSelectedScope('ALL')}
              style={[
                styles.monthPill,
                effectiveMonthKey === 'ALL' && styles.monthPillActive,
              ]}
            >
              <Text
                style={[
                  styles.monthPillText,
                  effectiveMonthKey === 'ALL' && styles.monthPillTextActive,
                ]}
              >
                All Months
              </Text>
            </Pressable>

            {monthsList.map((m) => {
              const selected = effectiveMonthKey === m.month;
              return (
                <Pressable
                  key={m.month}
                  accessibilityRole="button"
                  onPress={() => setSelectedScope(m.month)}
                  style={[styles.monthPill, selected && styles.monthPillActive]}
                >
                  <Text style={[styles.monthPillText, selected && styles.monthPillTextActive]}>
                    {m.short_label}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>

          {/* 6-Card Meaningful Attendance Breakdown (Responsive 3x2 / 2x3 Rows) */}
          <View style={styles.kpiGrid}>
            {kpiRows.map((row, rowIdx) => (
              <View key={`kpi-row-${rowIdx}`} style={styles.kpiRow}>
                {row.map((item) => {
                  const isFiltered = Boolean(item.filter && statusFilter === item.filter);
                  const tileContent = (
                    <>
                      <Text
                        style={[
                          styles.kpiValue,
                          item.isDuration && styles.kpiValueDuration,
                          { color: item.valueColor },
                        ]}
                        numberOfLines={1}
                        adjustsFontSizeToFit
                        minimumFontScale={0.62}
                      >
                        {item.value}
                      </Text>
                      <Text
                        style={styles.kpiLabel}
                        numberOfLines={1}
                        adjustsFontSizeToFit
                        minimumFontScale={0.8}
                      >
                        {item.label}
                      </Text>
                      <Text style={styles.kpiSub} numberOfLines={2}>
                        {item.sub}
                      </Text>
                    </>
                  );

                  if (!item.filter) {
                    return (
                      <View key={item.key} style={styles.kpiTile}>
                        {tileContent}
                      </View>
                    );
                  }

                  return (
                    <Pressable
                      key={item.key}
                      style={[
                        styles.kpiTile,
                        isFiltered && {
                          borderColor: item.valueColor,
                          backgroundColor: colors.surface,
                        },
                      ]}
                      onPress={() => {
                        setActiveTab('records');
                        setStatusFilter(statusFilter === item.filter ? 'ALL' : item.filter!);
                      }}
                    >
                      {tileContent}
                    </Pressable>
                  );
                })}
              </View>
            ))}
          </View>

          {/* All Months Side-by-Side Breakdown Cards */}
          {effectiveMonthKey === 'ALL' && monthsList.length > 0 ? (
            <View style={styles.allMonthsTableWrap}>
              <Text style={styles.allMonthsTitle}>Month-Wise Attendance History</Text>
              {monthsList.map((m) => (
                <Pressable
                  key={m.month}
                  accessibilityRole="button"
                  onPress={() => {
                    setSelectedScope(m.month);
                    setActiveTab('records');
                  }}
                  style={styles.monthBreakdownCard}
                >
                  <View style={styles.monthBreakdownHeader}>
                    <Text style={styles.monthBreakdownName} numberOfLines={2}>
                      {m.label}
                    </Text>
                    <Text style={[styles.monthBreakdownHours, { color: colors.primary }]}>
                      {m.total_shift_formatted} ›
                    </Text>
                  </View>
                  <View style={styles.monthMiniStatsRow}>
                    <Text style={[styles.monthMiniStat, { color: greenText }]}>
                      Present: {m.present}
                    </Text>
                    <Text style={[styles.monthMiniStat, { color: colors.danger }]}>
                      Absent: {m.absent}
                    </Text>
                    <Text style={[styles.monthMiniStat, { color: blueText }]}>
                      Holiday: {m.holiday}
                    </Text>
                    <Text style={[styles.monthMiniStat, { color: purpleText }]}>
                      Sun: {m.sunday}
                    </Text>
                    <Text style={[styles.monthMiniStat, { color: colors.orange }]}>
                      Leave: {m.leave}
                    </Text>
                  </View>
                </Pressable>
              ))}
            </View>
          ) : null}
        </View>

        {/* ================= 3. SECTION SEGMENT TABS ================= */}
        <View style={styles.segmentedContainer}>
          <Pressable
            accessibilityRole="tab"
            style={[styles.segmentBtn, activeTab === 'records' && styles.segmentBtnActive]}
            onPress={() => setActiveTab('records')}
          >
            <Text
              style={[
                styles.segmentBtnText,
                activeTab === 'records' ? styles.segmentBtnTextActive : { color: colors.muted },
              ]}
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.75}
            >
              📅 Days ({filteredDailyRecords.length})
            </Text>
          </Pressable>

          <Pressable
            accessibilityRole="tab"
            style={[styles.segmentBtn, activeTab === 'requests' && styles.segmentBtnActive]}
            onPress={() => setActiveTab('requests')}
          >
            <Text
              style={[
                styles.segmentBtnText,
                activeTab === 'requests' ? styles.segmentBtnTextActive : { color: colors.muted },
              ]}
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.75}
            >
              ⏰ Requests ({requests.length})
            </Text>
          </Pressable>

          <Pressable
            accessibilityRole="tab"
            style={[styles.segmentBtn, activeTab === 'photos' && styles.segmentBtnActive]}
            onPress={() => setActiveTab('photos')}
          >
            <Text
              style={[
                styles.segmentBtnText,
                activeTab === 'photos' ? styles.segmentBtnTextActive : { color: colors.muted },
              ]}
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.75}
            >
              📸 Photos ({photoRequests.length})
            </Text>
          </Pressable>
        </View>

        {/* ================= TAB 1: DAILY SHIFT & ATTENDANCE RECORDS ================= */}
        {activeTab === 'records' && (
          <View style={{ gap: 10 }}>
            {/* Quick Day Status Filter Chips */}
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.filterChipsRow}
            >
              {(
                [
                  { id: 'ALL', label: 'All Days' },
                  { id: 'PRESENT', label: 'Present' },
                  { id: 'ABSENT', label: 'Absent' },
                  { id: 'HOLIDAY', label: 'Holiday' },
                  { id: 'SUNDAY', label: 'Sunday' },
                  { id: 'LEAVE', label: 'Leave' },
                ] as { id: DayStatusFilter; label: string }[]
              ).map((chip) => {
                const active = statusFilter === chip.id;
                return (
                  <Pressable
                    key={chip.id}
                    onPress={() => setStatusFilter(chip.id)}
                    style={[styles.filterChip, active && styles.filterChipActive]}
                  >
                    <Text style={[styles.filterChipText, active && styles.filterChipTextActive]}>
                      {chip.label}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>

            {loadingMonth ? (
              <View style={styles.emptyCard}>
                <ActivityIndicator color={colors.primary} />
                <Text style={styles.emptySubtitle}>Loading monthly shift records...</Text>
              </View>
            ) : filteredDailyRecords.length > 0 ? (
              filteredDailyRecords.map((r) => {
                const isTodayRow = r.date === todayDate;
                const code =
                  isTodayRow && liveSessionIsToday
                    ? 'ACTIVE_SHIFT'
                    : r.status_code || r.status;
                const badgeColors = getStatusColors(code);
                const labelText =
                  isTodayRow && liveSessionIsToday
                    ? isPausedToday
                      ? 'On Break'
                      : 'Active Shift'
                    : r.status_label || code;

                const rowInStr =
                  isTodayRow && liveSessionIsToday
                    ? todayInDisplay
                    : r.in_time_formatted && r.in_time_formatted !== '—'
                    ? r.in_time_formatted
                    : formatTime(r.in_time || r.checked_in);

                const rowOutStr =
                  isTodayRow && liveSessionIsToday
                    ? todayOutDisplay
                    : r.out_time_formatted && r.out_time_formatted !== '—'
                    ? r.out_time_formatted
                    : formatTime(r.out_time || r.checked_out);

                const rowTotalStr =
                  isTodayRow && liveSessionIsToday
                    ? todayTotalHoursDisplay
                    : r.total_hours_formatted && r.total_hours_formatted !== '—'
                    ? r.total_hours_formatted
                    : calculateShiftDuration(r.in_time || r.checked_in, r.out_time || r.checked_out);

                return (
                  <View key={`${r.date}-${r.id}`} style={styles.card}>
                    <View style={styles.cardHeaderRow}>
                      <View style={styles.cardDateWrap}>
                        <Text style={styles.cardDateTitle}>{formatDateLong(r.date)}</Text>
                        <Text style={styles.cardDateSub}>{r.date}</Text>
                      </View>
                      <View style={[styles.statusBadge, { backgroundColor: badgeColors.bg }]}>
                        <Text style={[styles.statusBadgeText, { color: badgeColors.fg }]}>
                          {labelText}
                        </Text>
                      </View>
                    </View>

                    <View style={styles.recordTimeRow}>
                      <View style={styles.timeBlock}>
                        <Text
                          style={styles.timeBlockLabel}
                          numberOfLines={1}
                          adjustsFontSizeToFit
                          minimumFontScale={0.75}
                        >
                          IN TIME
                        </Text>
                        <Text
                          style={styles.timeBlockValue}
                          numberOfLines={1}
                          adjustsFontSizeToFit
                          minimumFontScale={0.72}
                        >
                          {rowInStr}
                        </Text>
                      </View>
                      <View style={styles.timeBlock}>
                        <Text
                          style={styles.timeBlockLabel}
                          numberOfLines={1}
                          adjustsFontSizeToFit
                          minimumFontScale={0.75}
                        >
                          OUT TIME
                        </Text>
                        <Text
                          style={styles.timeBlockValue}
                          numberOfLines={1}
                          adjustsFontSizeToFit
                          minimumFontScale={0.72}
                        >
                          {rowOutStr}
                        </Text>
                      </View>
                      <View style={styles.timeBlock}>
                        <Text
                          style={styles.timeBlockLabel}
                          numberOfLines={1}
                          adjustsFontSizeToFit
                          minimumFontScale={0.75}
                        >
                          TOTAL HOURS
                        </Text>
                        <Text
                          style={[
                            styles.timeBlockValue,
                            { color: colors.primary, fontWeight: '800' },
                          ]}
                          numberOfLines={1}
                          adjustsFontSizeToFit
                          minimumFontScale={0.72}
                        >
                          {rowTotalStr}
                        </Text>
                      </View>
                    </View>

                    {(r.break_seconds ?? 0) > 0 && r.net_work_formatted ? (
                      <Text style={styles.rowSubNote}>
                        Net Work: {r.net_work_formatted} • Break: {r.break_formatted}
                      </Text>
                    ) : null}
                    {r.exception_status ? (
                      <Text style={[styles.rowSubNote, { color: greenText }]}>
                        ✓ {r.exception_status}
                      </Text>
                    ) : null}
                  </View>
                );
              })
            ) : (
              <View style={styles.emptyCard}>
                <Text style={styles.emptyIcon}>📅</Text>
                <Text style={styles.emptyTitle}>No Matching Days</Text>
                <Text style={styles.emptySubtitle}>
                  No attendance records match the selected month and filter.
                </Text>
              </View>
            )}
          </View>
        )}

        {/* ================= TAB 2: SHIFT & ATTENDANCE REQUESTS ================= */}
        {activeTab === 'requests' && (
          <View style={{ gap: 12 }}>
            <View style={styles.requestsActionBar}>
              <Text style={[styles.sectionHeading, styles.summaryHeading]}>
                Late &amp; Early Requests
              </Text>
              <Pressable
                accessibilityRole="button"
                style={styles.newRequestBtn}
                onPress={() => setRequestModalVisible(true)}
              >
                <Text style={styles.newRequestBtnText}>+ New Request</Text>
              </Pressable>
            </View>

            {requests.length > 0 ? (
              requests.map((cr) => {
                const isLate = cr.request_type === 'LATE_ARRIVAL';
                const isPending = cr.status === 'PENDING';
                const isApproved = cr.status === 'APPROVED';

                const badgeBg = isPending
                  ? colors.warningSoft
                  : isApproved
                  ? colors.successSoft
                  : colors.dangerSoft;
                const badgeColor = isPending
                  ? colors.warning
                  : isApproved
                  ? greenText
                  : colors.danger;

                const typeBg = isLate ? colors.warningSoft : colors.accentSoft;
                const typeBorder = isLate ? colors.warning : colors.primary;
                const typeColor = isLate
                  ? colors.warning
                  : mode === 'dark'
                  ? colors.wavePurple
                  : '#6B21A8';

                return (
                  <View key={cr.id} style={styles.card}>
                    <View style={styles.cardHeaderRow}>
                      <View style={[styles.typeBadge, { backgroundColor: typeBg, borderColor: typeBorder }]}>
                        <Text style={[styles.typeBadgeText, { color: typeColor }]}>
                          {isLate ? '⏰ ' : '🚪 '}
                          {cr.request_type_display}
                        </Text>
                      </View>
                      <View style={[styles.statusBadge, { backgroundColor: badgeBg }]}>
                        <Text style={[styles.statusBadgeText, { color: badgeColor }]}>
                          {cr.status_display}
                        </Text>
                      </View>
                    </View>

                    <Text style={styles.requestDate}>
                      For date: <Text style={{ fontWeight: '700', color: colors.text }}>{cr.date}</Text>
                    </Text>

                    <View style={styles.reasonBox}>
                      <Text style={styles.reasonText}>{cr.reason}</Text>
                    </View>

                    {!!cr.reviewed_by_name && (
                      <View style={styles.reviewBox}>
                        <Text style={styles.reviewMetaText}>
                          Reviewed by{' '}
                          <Text style={{ fontWeight: '600', color: colors.text }}>
                            {cr.reviewed_by_name}
                          </Text>
                          {cr.reviewed_at
                            ? ` on ${new Date(cr.reviewed_at).toLocaleDateString()}`
                            : ''}
                        </Text>
                        {!!cr.review_notes && (
                          <Text style={styles.reviewNotesText}>&ldquo;{cr.review_notes}&rdquo;</Text>
                        )}
                      </View>
                    )}

                    {isPending && (
                      <Pressable
                        accessibilityRole="button"
                        disabled={cancellingId === cr.id}
                        style={styles.cancelLink}
                        onPress={() => handleCancelRequest(cr)}
                      >
                        <Text style={styles.cancelLinkText}>
                          {cancellingId === cr.id ? 'Cancelling...' : 'Cancel this request'}
                        </Text>
                      </Pressable>
                    )}
                  </View>
                );
              })
            ) : (
              <View style={styles.emptyCard}>
                <Text style={styles.emptyIcon}>⏰</Text>
                <Text style={styles.emptyTitle}>No Shift Requests</Text>
                <Text style={styles.emptySubtitle}>
                  Submit a request in advance if you anticipate arriving late or departing early.
                </Text>
                <Pressable
                  style={[styles.newRequestBtn, { marginTop: 12 }]}
                  onPress={() => setRequestModalVisible(true)}
                >
                  <Text style={styles.newRequestBtnText}>+ Create Request</Text>
                </Pressable>
              </View>
            )}
          </View>
        )}

        {/* ================= TAB 3: PHOTO VERIFICATION LOGS ================= */}
        {activeTab === 'photos' && (
          <View style={{ gap: 10 }}>
            {photoRequests.length > 0 ? (
              photoRequests.map((r) => {
                const isApproved = r.status.toUpperCase() === 'APPROVED';
                const isPending = r.status.toUpperCase() === 'PENDING';
                const badgeBg = isApproved
                  ? colors.successSoft
                  : isPending
                  ? colors.warningSoft
                  : colors.dangerSoft;
                const badgeColor = isApproved
                  ? greenText
                  : isPending
                  ? colors.warning
                  : colors.danger;

                const actionIcon =
                  r.action === 'ENROLL' ? '👤' : r.action === 'IN' ? '📥' : '📤';

                return (
                  <View key={r.id} style={styles.card}>
                    <View style={styles.cardHeaderRow}>
                      <View style={styles.photoTitleWrap}>
                        <Text style={{ fontSize: 18 }}>{actionIcon}</Text>
                        <Text style={styles.photoActionTitle}>
                          {r.action === 'ENROLL'
                            ? 'Face Enrollment'
                            : r.action === 'IN'
                            ? 'Check-In Verification'
                            : 'Check-Out Verification'}
                        </Text>
                      </View>
                      <View style={[styles.statusBadge, { backgroundColor: badgeBg }]}>
                        <Text style={[styles.statusBadgeText, { color: badgeColor }]}>
                          {r.status}
                        </Text>
                      </View>
                    </View>

                    <Text style={styles.photoTimestamp}>
                      {new Date(r.created_at).toLocaleString()}
                    </Text>

                    {!!r.review_note && (
                      <View style={styles.photoReviewBox}>
                        <Text style={styles.photoReviewNote}>{r.review_note}</Text>
                      </View>
                    )}
                  </View>
                );
              })
            ) : (
              <View style={styles.emptyCard}>
                <Text style={styles.emptyIcon}>📸</Text>
                <Text style={styles.emptyTitle}>No Photo Logs</Text>
                <Text style={styles.emptySubtitle}>
                  Login face verification and enrollment captures will appear here.
                </Text>
              </View>
            )}
          </View>
        )}
      </ScrollView>

      <AttendanceRequestModal
        visible={requestModalVisible}
        onClose={() => setRequestModalVisible(false)}
        onSuccess={load}
      />
    </SafeAreaView>
  );
}

const createStyles = (c: AppColors) =>
  StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: c.background,
    },
    content: {
      padding: 16,
      gap: 14,
      paddingBottom: 120,
    },
    headerRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      flexWrap: 'wrap',
      gap: 8,
    },
    headerTitleWrap: {
      flexGrow: 1,
      flexShrink: 1,
      minWidth: 160,
    },
    pageTitle: {
      fontSize: 22,
      fontWeight: '800',
      color: c.text,
      letterSpacing: -0.3,
      flexShrink: 1,
    },
    pageTitleCompact: {
      fontSize: 20,
    },
    pageSubtitle: {
      fontSize: 13,
      color: c.muted,
      marginTop: 2,
    },
    enrollmentBadge: {
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: 20,
      borderWidth: 1,
      flexShrink: 0,
      maxWidth: '100%',
    },
    enrollmentBadgeText: {
      fontSize: 11.5,
      fontWeight: '700',
    },
    todayCard: {
      backgroundColor: c.surface,
      borderRadius: 18,
      padding: 16,
      borderWidth: 1,
      borderColor: c.border,
      gap: 12,
      shadowColor: '#000',
      shadowOffset: { width: 0, height: 2 },
      shadowOpacity: 0.05,
      shadowRadius: 6,
      elevation: 2,
      overflow: 'hidden',
    },
    todayCardHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      flexWrap: 'wrap',
      gap: 8,
    },
    todayDateWrap: {
      gap: 2,
      flexGrow: 1,
      flexShrink: 1,
      minWidth: 130,
    },
    todayLabel: {
      fontSize: 10.5,
      fontWeight: '800',
      color: c.muted,
      letterSpacing: 0.8,
    },
    todayDateText: {
      fontSize: 15,
      fontWeight: '700',
      color: c.text,
    },
    statusPill: {
      paddingHorizontal: 10,
      paddingVertical: 4,
      borderRadius: 14,
      flexShrink: 1,
      maxWidth: '100%',
    },
    statusPillText: {
      fontSize: 11.5,
      fontWeight: '700',
      flexShrink: 1,
    },
    timeGrid: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: c.surfaceMuted,
      borderRadius: 14,
      paddingVertical: 12,
      paddingHorizontal: 6,
    },
    timeCol: {
      flex: 1,
      minWidth: 0,
      paddingHorizontal: 4,
      alignItems: 'center',
      gap: 2,
    },
    timeColLabel: {
      fontSize: 10,
      fontWeight: '800',
      color: c.muted,
      letterSpacing: 0.4,
      textAlign: 'center',
    },
    timeColSubHint: {
      fontSize: 9.5,
      color: c.placeholder,
      textAlign: 'center',
    },
    timeColValue: {
      fontSize: 14,
      fontWeight: '700',
      color: c.text,
      marginTop: 2,
      textAlign: 'center',
    },
    timeDivider: {
      width: 1,
      height: 34,
      backgroundColor: c.border,
    },
    netHoursCaption: {
      fontSize: 12,
      color: c.muted,
      textAlign: 'center',
      lineHeight: 17,
    },
    actionButtonsRow: {
      flexDirection: 'row',
      gap: 10,
    },
    actionButtonsStack: {
      flexDirection: 'column',
    },
    actionBtnFullWidth: {
      flex: 0,
      width: '100%',
    },
    punchInBtn: {
      flex: 1,
      minWidth: 0,
      backgroundColor: c.primary,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 5,
      paddingVertical: 12,
      paddingHorizontal: 10,
      borderRadius: 12,
      minHeight: 46,
      overflow: 'hidden',
    },
    punchOutBtn: {
      flex: 1,
      minWidth: 0,
      backgroundColor: c.surfaceMuted,
      borderWidth: 1,
      borderColor: c.border,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 5,
      paddingVertical: 12,
      paddingHorizontal: 10,
      borderRadius: 12,
      minHeight: 46,
      overflow: 'hidden',
    },
    punchBtnIcon: {
      fontSize: 14,
      flexShrink: 0,
    },
    punchInText: {
      color: c.onPrimary,
      fontWeight: '700',
      fontSize: 13,
      flexShrink: 1,
      textAlign: 'center',
    },
    punchOutText: {
      color: c.text,
      fontWeight: '700',
      fontSize: 13,
      flexShrink: 1,
      textAlign: 'center',
    },
    summarySectionCard: {
      backgroundColor: c.surface,
      borderRadius: 18,
      padding: 15,
      borderWidth: 1,
      borderColor: c.border,
      gap: 12,
      overflow: 'hidden',
    },
    summaryTitleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      flexWrap: 'wrap',
      gap: 8,
    },
    summaryHeading: {
      flexGrow: 1,
      flexShrink: 1,
      minWidth: 0,
    },
    summaryRatePill: {
      paddingHorizontal: 9,
      paddingVertical: 4,
      borderRadius: 12,
      flexShrink: 0,
      maxWidth: '100%',
    },
    summaryRateBadge: {
      fontSize: 11.5,
      fontWeight: '700',
      color: c.accent,
    },
    monthPillsRow: {
      flexDirection: 'row',
      gap: 8,
      paddingVertical: 2,
    },
    monthPill: {
      paddingHorizontal: 12,
      paddingVertical: 7,
      borderRadius: 20,
      backgroundColor: c.surfaceMuted,
      borderWidth: 1,
      borderColor: c.border,
    },
    monthPillActive: {
      backgroundColor: c.primary,
      borderColor: c.primary,
    },
    monthPillText: {
      fontSize: 12,
      fontWeight: '700',
      color: c.muted,
    },
    monthPillTextActive: {
      color: c.onPrimary,
    },
    kpiGrid: {
      gap: 8,
    },
    kpiRow: {
      flexDirection: 'row',
      alignItems: 'stretch',
      gap: 8,
    },
    kpiTile: {
      flex: 1,
      minWidth: 0,
      backgroundColor: c.surfaceMuted,
      borderRadius: 12,
      paddingVertical: 11,
      paddingHorizontal: 6,
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: 1,
      borderColor: c.border,
      gap: 3,
      overflow: 'hidden',
    },
    kpiValue: {
      fontSize: 20,
      fontWeight: '800',
      color: c.text,
      textAlign: 'center',
      width: '100%',
    },
    kpiValueDuration: {
      fontSize: 17,
    },
    kpiLabel: {
      fontSize: 11.5,
      fontWeight: '700',
      color: c.text,
      textAlign: 'center',
      width: '100%',
    },
    kpiSub: {
      fontSize: 9.5,
      lineHeight: 13,
      color: c.muted,
      textAlign: 'center',
      width: '100%',
    },
    allMonthsTableWrap: {
      borderTopWidth: 1,
      borderTopColor: c.border,
      paddingTop: 12,
      gap: 8,
    },
    allMonthsTitle: {
      fontSize: 13,
      fontWeight: '800',
      color: c.text,
      marginBottom: 2,
    },
    monthBreakdownCard: {
      backgroundColor: c.surfaceMuted,
      borderRadius: 12,
      padding: 12,
      borderWidth: 1,
      borderColor: c.border,
      gap: 6,
    },
    monthBreakdownHeader: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: 8,
    },
    monthBreakdownName: {
      fontSize: 14,
      fontWeight: '700',
      color: c.text,
      flexGrow: 1,
      flexShrink: 1,
      minWidth: 0,
    },
    monthBreakdownHours: {
      fontSize: 12.5,
      fontWeight: '800',
      flexShrink: 0,
    },
    monthMiniStatsRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      columnGap: 10,
      rowGap: 4,
    },
    monthMiniStat: {
      fontSize: 11.5,
      fontWeight: '700',
    },
    segmentedContainer: {
      flexDirection: 'row',
      backgroundColor: c.surfaceMuted,
      borderRadius: 14,
      padding: 4,
      gap: 4,
    },
    segmentBtn: {
      flex: 1,
      minWidth: 0,
      paddingVertical: 9,
      paddingHorizontal: 4,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: 10,
    },
    segmentBtnActive: {
      backgroundColor: c.surface,
      shadowColor: '#000',
      shadowOffset: { width: 0, height: 1 },
      shadowOpacity: 0.08,
      shadowRadius: 2,
      elevation: 1,
    },
    segmentBtnText: {
      fontSize: 11.5,
      fontWeight: '700',
      textAlign: 'center',
    },
    segmentBtnTextActive: {
      color: c.text,
    },
    filterChipsRow: {
      flexDirection: 'row',
      gap: 8,
      paddingBottom: 2,
    },
    filterChip: {
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: 16,
      backgroundColor: c.surface,
      borderWidth: 1,
      borderColor: c.border,
    },
    filterChipActive: {
      backgroundColor: c.accentSoft,
      borderColor: c.accent,
    },
    filterChipText: {
      fontSize: 12,
      fontWeight: '600',
      color: c.muted,
    },
    filterChipTextActive: {
      color: c.accent,
      fontWeight: '800',
    },
    card: {
      backgroundColor: c.surface,
      borderRadius: 16,
      padding: 14,
      borderWidth: 1,
      borderColor: c.border,
      gap: 10,
      overflow: 'hidden',
    },
    cardHeaderRow: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      justifyContent: 'space-between',
      flexWrap: 'wrap',
      gap: 8,
    },
    cardDateWrap: {
      gap: 2,
      flexGrow: 1,
      flexShrink: 1,
      minWidth: 130,
    },
    cardDateTitle: {
      fontSize: 14.5,
      fontWeight: '700',
      color: c.text,
    },
    cardDateSub: {
      fontSize: 11.5,
      color: c.muted,
    },
    statusBadge: {
      paddingHorizontal: 9,
      paddingVertical: 4,
      borderRadius: 10,
      flexShrink: 1,
      maxWidth: '100%',
      alignSelf: 'flex-start',
    },
    statusBadgeText: {
      fontSize: 11,
      fontWeight: '700',
      flexShrink: 1,
    },
    recordTimeRow: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: c.surfaceMuted,
      borderRadius: 12,
      paddingVertical: 10,
      paddingHorizontal: 6,
    },
    timeBlock: {
      flex: 1,
      minWidth: 0,
      paddingHorizontal: 4,
      alignItems: 'center',
      gap: 2,
    },
    timeBlockLabel: {
      fontSize: 9.5,
      fontWeight: '700',
      color: c.muted,
      letterSpacing: 0.4,
      textAlign: 'center',
    },
    timeBlockValue: {
      fontSize: 13,
      fontWeight: '700',
      color: c.text,
      textAlign: 'center',
    },
    rowSubNote: {
      fontSize: 11.5,
      color: c.muted,
      lineHeight: 16,
    },
    emptyCard: {
      backgroundColor: c.surface,
      borderRadius: 16,
      padding: 28,
      borderWidth: 1,
      borderColor: c.border,
      alignItems: 'center',
      gap: 6,
    },
    emptyIcon: {
      fontSize: 28,
    },
    emptyTitle: {
      fontSize: 16,
      fontWeight: '700',
      color: c.text,
    },
    emptySubtitle: {
      fontSize: 13,
      color: c.muted,
      textAlign: 'center',
      lineHeight: 18,
    },
    requestsActionBar: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      flexWrap: 'wrap',
      gap: 8,
    },
    sectionHeading: {
      fontSize: 15.5,
      fontWeight: '800',
      color: c.text,
    },
    newRequestBtn: {
      backgroundColor: c.primary,
      paddingHorizontal: 14,
      paddingVertical: 8,
      borderRadius: 10,
      flexShrink: 0,
    },
    newRequestBtnText: {
      color: c.onPrimary,
      fontSize: 12.5,
      fontWeight: '700',
    },
    typeBadge: {
      paddingHorizontal: 9,
      paddingVertical: 4,
      borderRadius: 8,
      borderWidth: 1,
      flexShrink: 1,
      maxWidth: '100%',
    },
    typeBadgeText: {
      fontSize: 11.5,
      fontWeight: '700',
      flexShrink: 1,
    },
    requestDate: {
      fontSize: 12.5,
      color: c.muted,
    },
    reasonBox: {
      backgroundColor: c.surfaceMuted,
      borderRadius: 10,
      padding: 10,
    },
    reasonText: {
      fontSize: 13,
      color: c.text,
      lineHeight: 18,
    },
    reviewBox: {
      borderTopWidth: 1,
      borderTopColor: c.border,
      paddingTop: 8,
      gap: 4,
    },
    reviewMetaText: {
      fontSize: 11.5,
      color: c.muted,
    },
    reviewNotesText: {
      fontSize: 12.5,
      color: c.text,
      fontStyle: 'italic',
    },
    cancelLink: {
      alignSelf: 'flex-end',
      paddingVertical: 4,
    },
    cancelLinkText: {
      fontSize: 12.5,
      fontWeight: '700',
      color: c.danger,
    },
    photoTitleWrap: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      flexGrow: 1,
      flexShrink: 1,
      minWidth: 140,
    },
    photoActionTitle: {
      fontSize: 14,
      fontWeight: '700',
      color: c.text,
      flexShrink: 1,
    },
    photoTimestamp: {
      fontSize: 12,
      color: c.muted,
    },
    photoReviewBox: {
      backgroundColor: c.surfaceMuted,
      borderRadius: 10,
      padding: 10,
    },
    photoReviewNote: {
      fontSize: 12.5,
      color: c.text,
    },
  });
