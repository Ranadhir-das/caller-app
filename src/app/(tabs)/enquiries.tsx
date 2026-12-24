import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useFocusEffect } from 'expo-router';
import {
  hasAudioReadPermission,
  hasCallLogPermission,
  requestAudioReadPermission,
  requestCallLogPermission,
} from '../../../modules/recording-sync/src';
import { useAppStyles, useAppTheme, type AppColors } from '@/context/AppThemeContext';
import { useAuth } from '@/context/AuthContext';
import { useLeads } from '@/context/LeadContext';
import {
  EMPTY_ENQUIRY_COUNTS,
  formatEnquiryDuration,
  listEnquiryCalls,
  recordEnquiryCallbackAttempt,
  syncDeviceEnquiryCalls,
  type EnquiryCallItem,
  type EnquiryCounts,
} from '@/services/enquiryCalls';

type FilterTab = 'ALL' | 'RECEIVED' | 'MISSED' | 'OPEN' | 'RESOLVED' | 'IGNORED';
type DaysFilter = '1' | '3' | '7' | 'all';

function formatCardTime(iso: string): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  const now = new Date();
  const isToday = d.toDateString() === now.toDateString();
  const timePart = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (isToday) return `Today, ${timePart}`;
  const yest = new Date(now);
  yest.setDate(now.getDate() - 1);
  if (d.toDateString() === yest.toDateString()) return `Yesterday, ${timePart}`;
  const datePart = d.toLocaleDateString([], { day: '2-digit', month: 'short' });
  return `${datePart}, ${timePart}`;
}

export default function EnquiriesScreen() {
  const styles = useAppStyles(createStyles);
  const { colors } = useAppTheme();
  const { user, token } = useAuth();
  const { refresh: refreshLeads } = useLeads();

  const [items, setItems] = useState<EnquiryCallItem[]>([]);
  const [counts, setCounts] = useState<EnquiryCounts>({ ...EMPTY_ENQUIRY_COUNTS });
  const [activeFilter, setActiveFilter] = useState<FilterTab>('ALL');
  const [daysFilter, setDaysFilter] = useState<DaysFilter>('7');
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [scanBanner, setScanBanner] = useState<string | null>(null);
  const [callLogGranted, setCallLogGranted] = useState<boolean>(
    Platform.OS === 'android' ? hasCallLogPermission() : true
  );
  const [dialingId, setDialingId] = useState<number | null>(null);

  const initialAutoScanDoneRef = useRef(false);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(searchQuery.trim()), 260);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  const fetchEnquiries = useCallback(
    async (opts: { silent?: boolean } = {}) => {
      if (!token) return;
      if (!opts.silent) setLoading(true);
      try {
        const res = await listEnquiryCalls(token, {
          callType: activeFilter === 'RECEIVED' ? 'RECEIVED' : activeFilter === 'MISSED' ? 'MISSED' : '',
          status:
            activeFilter === 'OPEN'
              ? 'OPEN'
              : activeFilter === 'RESOLVED'
              ? 'RESOLVED'
              : activeFilter === 'IGNORED'
              ? 'IGNORED'
              : '',
          days: daysFilter,
          q: debouncedQuery,
        });
        setItems(res.results || []);
        setCounts(res.counts || { ...EMPTY_ENQUIRY_COUNTS });
      } catch (err) {
        console.warn('ENQUIRIES: list fetch error:', err);
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [token, activeFilter, daysFilter, debouncedQuery]
  );

  const runDeviceScan = useCallback(
    async (opts: { interactive?: boolean } = {}) => {
      if (!user || !token || scanning) return;
      if (Platform.OS !== 'android') {
        await fetchEnquiries({ silent: false });
        return;
      }

      let granted = hasCallLogPermission();
      if (!granted && opts.interactive) {
        granted = await requestCallLogPermission();
        setCallLogGranted(granted);
        if (granted && !hasAudioReadPermission()) {
          await requestAudioReadPermission().catch(() => {});
        }
      } else {
        setCallLogGranted(granted);
      }

      if (!granted) {
        if (opts.interactive) {
          Alert.alert(
            'Call Log Permission Needed',
            'Allow Call Log permission so Vaani can scan incoming & missed calls, keep existing CRM leads synced, and list new enquiry calls here.'
          );
        }
        return;
      }

      setScanning(true);
      setScanBanner(opts.interactive ? 'Scanning incoming & missed calls...' : null);
      try {
        const lookback = daysFilter === '1' ? 2 : daysFilter === '3' ? 4 : 7;
        const result = await syncDeviceEnquiryCalls({
          userId: user.id,
          token,
          lookbackDays: lookback,
          uploadRecordings: true,
        });

        await fetchEnquiries({ silent: true });
        if (result.existingCrmLeadsCount > 0) {
          void refreshLeads().catch(() => {});
        }

        if (opts.interactive) {
          const parts: string[] = [];
          parts.push(`Scanned ${result.scannedCount} calls`);
          if (result.newEnquiriesCount > 0) parts.push(`${result.newEnquiriesCount} new enquiries`);
          if (result.existingCrmLeadsCount > 0) parts.push(`${result.existingCrmLeadsCount} existing CRM leads`);
          if (result.recordingsUploadedCount > 0) parts.push(`${result.recordingsUploadedCount} audio synced`);
          setScanBanner(parts.join(' · '));
        } else {
          setScanBanner(null);
        }
      } catch (err) {
        if (opts.interactive) {
          setScanBanner(err instanceof Error ? err.message : 'Scan failed. Pull to retry.');
        }
      } finally {
        setScanning(false);
      }
    },
    [user, token, scanning, daysFilter, fetchEnquiries, refreshLeads]
  );

  // Refresh list whenever filters change
  useEffect(() => {
    void fetchEnquiries();
  }, [fetchEnquiries]);

  // Auto-refresh & auto-scan once on focus
  useFocusEffect(
    useCallback(() => {
      if (Platform.OS === 'android') {
        setCallLogGranted(hasCallLogPermission());
      }
      if (!initialAutoScanDoneRef.current && Platform.OS === 'android' && hasCallLogPermission()) {
        initialAutoScanDoneRef.current = true;
        void runDeviceScan({ interactive: false });
      } else {
        void fetchEnquiries({ silent: items.length > 0 });
      }
    }, [fetchEnquiries, runDeviceScan, items.length])
  );

  const handlePullRefresh = useCallback(() => {
    setRefreshing(true);
    if (Platform.OS === 'android' && hasCallLogPermission()) {
      void runDeviceScan({ interactive: false }).finally(() => setRefreshing(false));
    } else {
      void fetchEnquiries({ silent: true });
    }
  }, [runDeviceScan, fetchEnquiries]);

  const handleQuickCallback = useCallback(
    async (item: EnquiryCallItem) => {
      if (!token || dialingId === item.id) return;
      setDialingId(item.id);
      try {
        await recordEnquiryCallbackAttempt(token, item.id).catch(() => {});
        router.push({
          pathname: '/dialer' as never,
          params: {
            direct: '1',
            phone_number: item.phone_number,
            name: item.display_name,
            enquiry_id: String(item.id),
          },
        });
      } finally {
        setDialingId(null);
      }
    },
    [token, dialingId]
  );

  const filterChips = useMemo(
    () => [
      { key: 'ALL' as FilterTab, label: 'All', count: counts.all },
      { key: 'OPEN' as FilterTab, label: 'Pending', count: counts.open },
      { key: 'RECEIVED' as FilterTab, label: 'Received', count: counts.received },
      { key: 'MISSED' as FilterTab, label: 'Missed', count: counts.missed },
      { key: 'RESOLVED' as FilterTab, label: 'Saved', count: counts.resolved },
      { key: 'IGNORED' as FilterTab, label: 'Ignored', count: counts.ignored },
    ],
    [counts]
  );

  const renderCard = ({ item }: { item: EnquiryCallItem }) => {
    const isReceived = item.call_type === 'RECEIVED';
    const isIgnored = item.status === 'IGNORED';
    const isResolved = item.status === 'RESOLVED';
    const accentColor = isIgnored
      ? colors.muted
      : isReceived
      ? colors.success
      : colors.danger;

    return (
      <Pressable
        onPress={() =>
          router.push({
            pathname: '/enquiry-details' as never,
            params: { id: String(item.id) },
          })
        }
        style={({ pressed }) => [
          styles.card,
          { borderLeftColor: accentColor },
          pressed && styles.cardPressed,
        ]}
      >
        <View style={styles.cardTopRow}>
          <View style={styles.cardTitleWrap}>
            <Text style={styles.cardTitle} numberOfLines={1}>
              {item.display_name}
            </Text>
            {item.display_name !== item.phone_number ? (
              <Text style={styles.cardPhone}>{item.phone_number}</Text>
            ) : null}
          </View>
          <View style={styles.badgeStack}>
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
        </View>

        <View style={styles.metaRow}>
          <Text style={styles.metaText}>🕒 {formatCardTime(item.started_at)}</Text>
          <Text style={styles.metaDot}>•</Text>
          <Text style={styles.metaText}>
            ⏱ {formatEnquiryDuration(item.duration_seconds, item.call_type)}
          </Text>
          {item.has_recording ? (
            <>
              <Text style={styles.metaDot}>•</Text>
              <Text style={[styles.metaText, { color: colors.primary, fontWeight: '700' }]}>
                🎙 Audio
              </Text>
            </>
          ) : null}
        </View>

        <View style={styles.pillsRow}>
          <View
            style={[
              styles.statusPill,
              {
                backgroundColor: isResolved
                  ? colors.successSoft
                  : item.status === 'CALLED_BACK'
                  ? colors.accentSoft
                  : isIgnored
                  ? colors.surfaceMuted
                  : colors.warningSoft,
              },
            ]}
          >
            <Text
              style={[
                styles.statusPillText,
                {
                  color: isResolved
                    ? colors.success
                    : item.status === 'CALLED_BACK'
                    ? colors.primary
                    : isIgnored
                    ? colors.muted
                    : colors.warning,
                },
              ]}
            >
              {item.status_display}
            </Text>
          </View>

          {item.outcome_display ? (
            <View style={[styles.statusPill, { backgroundColor: colors.accentSoft }]}>
              <Text style={[styles.statusPillText, { color: colors.primary }]}>
                {item.outcome_display}
              </Text>
            </View>
          ) : null}

          {item.callback_attempts > 0 ? (
            <View style={[styles.statusPill, { backgroundColor: colors.surfaceMuted }]}>
              <Text style={[styles.statusPillText, { color: colors.secondary }]}>
                📞 Called {item.callback_attempts}x
              </Text>
            </View>
          ) : null}

          {item.created_lead ? (
            <View style={[styles.statusPill, { backgroundColor: colors.successSoft }]}>
              <Text style={[styles.statusPillText, { color: colors.success }]}>★ Lead</Text>
            </View>
          ) : null}
        </View>

        {item.notes ? (
          <Text style={styles.cardNotes} numberOfLines={2}>
            {item.notes}
          </Text>
        ) : null}

        <View style={styles.cardActionsRow}>
          {!isIgnored ? (
            <Pressable
              onPress={(e) => {
                e.stopPropagation();
                void handleQuickCallback(item);
              }}
              disabled={dialingId === item.id}
              style={[
                styles.callBtn,
                { backgroundColor: isReceived ? colors.accentSoft : colors.primary },
              ]}
            >
              <Text
                style={[
                  styles.callBtnText,
                  { color: isReceived ? colors.primary : colors.onPrimary },
                ]}
              >
                {dialingId === item.id
                  ? 'Dialing...'
                  : item.callback_attempts > 0
                  ? `📞 Call Again (${item.callback_attempts + 1})`
                  : '📞 Call Now'}
              </Text>
            </Pressable>
          ) : (
            <View />
          )}
          <Text style={styles.detailsLink}>
            {item.has_recording ? 'Listen & Outcome ›' : 'Open Details ›'}
          </Text>
        </View>
      </Pressable>
    );
  };

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      {/* Top Header */}
      <View style={styles.header}>
        <View style={{ flex: 1 }}>
          <Text style={styles.headerTitle}>Enquiry Calls</Text>
          <Text style={styles.headerSub}>
            New incoming &amp; missed numbers (existing CRM leads stay in Leads)
          </Text>
        </View>
        <View style={styles.headerButtons}>
          <Pressable
            onPress={() => router.push('/incoming-enquiry' as never)}
            style={styles.manualBtn}
            accessibilityLabel="Add manual incoming enquiry"
          >
            <Text style={styles.manualBtnText}>+ Add</Text>
          </Pressable>
          <Pressable
            onPress={() => void runDeviceScan({ interactive: true })}
            disabled={scanning}
            style={styles.scanBtn}
          >
            {scanning ? (
              <ActivityIndicator size="small" color={colors.onPrimary} />
            ) : (
              <Text style={styles.scanBtnText}>🔄 Scan</Text>
            )}
          </Pressable>
        </View>
      </View>

      {/* Permission Banner when READ_CALL_LOG not granted */}
      {Platform.OS === 'android' && !callLogGranted ? (
        <View style={styles.permissionCard}>
          <View style={{ flex: 1 }}>
            <Text style={styles.permissionTitle}>Enable Incoming &amp; Missed Call Scan</Text>
            <Text style={styles.permissionSub}>
              Allow Call Log access to separate existing CRM leads and list new incoming &amp; missed enquiry calls here.
            </Text>
          </View>
          <Pressable
            style={styles.permissionBtn}
            onPress={() => void runDeviceScan({ interactive: true })}
          >
            <Text style={styles.permissionBtnText}>Allow</Text>
          </Pressable>
        </View>
      ) : null}

      {/* Scan feedback pill */}
      {scanBanner ? (
        <View style={styles.scanBanner}>
          <Text style={styles.scanBannerText}>{scanBanner}</Text>
          <Pressable onPress={() => setScanBanner(null)}>
            <Text style={styles.scanBannerClose}>✕</Text>
          </Pressable>
        </View>
      ) : null}

      {/* Interactive KPI Strip */}
      <View style={styles.summaryRow}>
        <Pressable
          onPress={() => setActiveFilter('OPEN')}
          style={[
            styles.summaryTile,
            activeFilter === 'OPEN' && { borderColor: colors.warning, backgroundColor: colors.warningSoft },
          ]}
        >
          <Text style={[styles.summaryNum, { color: colors.warning }]}>{counts.open}</Text>
          <Text style={styles.summaryLabel}>Pending</Text>
        </Pressable>
        <Pressable
          onPress={() => setActiveFilter('RECEIVED')}
          style={[
            styles.summaryTile,
            activeFilter === 'RECEIVED' && { borderColor: colors.success, backgroundColor: colors.successSoft },
          ]}
        >
          <Text style={[styles.summaryNum, { color: colors.success }]}>{counts.received}</Text>
          <Text style={styles.summaryLabel}>Received</Text>
        </Pressable>
        <Pressable
          onPress={() => setActiveFilter('MISSED')}
          style={[
            styles.summaryTile,
            activeFilter === 'MISSED' && { borderColor: colors.danger, backgroundColor: colors.dangerSoft },
          ]}
        >
          <Text style={[styles.summaryNum, { color: colors.danger }]}>{counts.missed}</Text>
          <Text style={styles.summaryLabel}>Missed</Text>
        </Pressable>
        <Pressable
          onPress={() => setActiveFilter('RESOLVED')}
          style={[
            styles.summaryTile,
            activeFilter === 'RESOLVED' && { borderColor: colors.primary, backgroundColor: colors.accentSoft },
          ]}
        >
          <Text style={[styles.summaryNum, { color: colors.primary }]}>{counts.resolved}</Text>
          <Text style={styles.summaryLabel}>Saved</Text>
        </Pressable>
      </View>

      {/* Search + Timeframe Row */}
      <View style={styles.searchRow}>
        <TextInput
          value={searchQuery}
          onChangeText={setSearchQuery}
          placeholder="Search phone, name, notes..."
          placeholderTextColor={colors.placeholder}
          style={styles.searchInput}
          returnKeyType="search"
        />
        {searchQuery ? (
          <Pressable onPress={() => setSearchQuery('')} style={styles.clearSearchBtn}>
            <Text style={styles.clearSearchText}>✕</Text>
          </Pressable>
        ) : null}
      </View>

      {/* Filter Pills */}
      <View style={styles.filtersWrap}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipsScroll}>
          {filterChips.map((chip) => {
            const active = activeFilter === chip.key;
            return (
              <Pressable
                key={chip.key}
                onPress={() => setActiveFilter(chip.key)}
                style={[styles.chip, active && styles.chipActive]}
              >
                <Text style={[styles.chipText, active && styles.chipTextActive]}>
                  {chip.label} ({chip.count})
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>

        <View style={styles.daysRow}>
          {(
            [
              ['1', 'Today'],
              ['3', '3 Days'],
              ['7', '7 Days'],
              ['all', 'All Time'],
            ] as [DaysFilter, string][]
          ).map(([val, label]) => {
            const active = daysFilter === val;
            return (
              <Pressable
                key={val}
                onPress={() => setDaysFilter(val)}
                style={[styles.dayPill, active && styles.dayPillActive]}
              >
                <Text style={[styles.dayPillText, active && styles.dayPillTextActive]}>{label}</Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      {/* List */}
      {loading && items.length === 0 ? (
        <View style={styles.centerState}>
          <ActivityIndicator size="large" color={colors.primary} />
          <Text style={styles.centerSub}>Loading enquiry calls...</Text>
        </View>
      ) : (
        <FlatList
          data={items}
          keyExtractor={(item) => String(item.id)}
          renderItem={renderCard}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          contentContainerStyle={styles.listContent}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={handlePullRefresh}
              tintColor={colors.primary}
            />
          }
          ListEmptyComponent={
            <View style={styles.centerState}>
              <Text style={styles.emptyIcon}>📥</Text>
              <Text style={styles.emptyTitle}>No enquiry calls here</Text>
              <Text style={styles.centerSub}>
                Tap “🔄 Scan” above to check your phone for recent incoming &amp; missed calls outside CRM leads.
              </Text>
              <Pressable
                style={[styles.scanBtn, { marginTop: 14, paddingHorizontal: 18, paddingVertical: 10 }]}
                onPress={() => void runDeviceScan({ interactive: true })}
              >
                <Text style={styles.scanBtnText}>🔄 Scan Recent Calls</Text>
              </Pressable>
            </View>
          }
        />
      )}
    </SafeAreaView>
  );
}

const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    container: { flex: 1, backgroundColor: colors.background },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: 16,
      paddingTop: 10,
      paddingBottom: 10,
      gap: 10,
    },
    headerTitle: { fontSize: 22, fontWeight: '800', color: colors.text },
    headerSub: { fontSize: 12, color: colors.muted, marginTop: 2 },
    headerButtons: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    manualBtn: {
      paddingHorizontal: 11,
      paddingVertical: 8,
      borderRadius: 10,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
    },
    manualBtnText: { fontSize: 12.5, fontWeight: '700', color: colors.text },
    scanBtn: {
      paddingHorizontal: 13,
      paddingVertical: 8,
      borderRadius: 10,
      backgroundColor: colors.primary,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      minWidth: 74,
    },
    scanBtnText: { fontSize: 12.5, fontWeight: '700', color: colors.onPrimary },
    permissionCard: {
      marginHorizontal: 16,
      marginBottom: 10,
      padding: 12,
      borderRadius: 14,
      backgroundColor: colors.warningSoft,
      borderWidth: 1,
      borderColor: colors.warning,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
    },
    permissionTitle: { fontSize: 13.5, fontWeight: '700', color: colors.text },
    permissionSub: { fontSize: 11.5, color: colors.secondary, marginTop: 2 },
    permissionBtn: {
      paddingHorizontal: 14,
      paddingVertical: 8,
      borderRadius: 10,
      backgroundColor: colors.primary,
    },
    permissionBtnText: { fontSize: 12.5, fontWeight: '700', color: colors.onPrimary },
    scanBanner: {
      marginHorizontal: 16,
      marginBottom: 8,
      paddingHorizontal: 12,
      paddingVertical: 8,
      borderRadius: 10,
      backgroundColor: colors.accentSoft,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
    },
    scanBannerText: { flex: 1, fontSize: 12, fontWeight: '600', color: colors.primary },
    scanBannerClose: { fontSize: 13, fontWeight: '700', color: colors.primary, paddingHorizontal: 4 },
    summaryRow: {
      flexDirection: 'row',
      gap: 8,
      paddingHorizontal: 16,
      marginBottom: 10,
    },
    summaryTile: {
      flex: 1,
      backgroundColor: colors.surface,
      borderRadius: 12,
      paddingVertical: 9,
      paddingHorizontal: 6,
      alignItems: 'center',
      borderWidth: 1,
      borderColor: colors.border,
    },
    summaryNum: { fontSize: 18, fontWeight: '800' },
    summaryLabel: { fontSize: 11, fontWeight: '600', color: colors.muted, marginTop: 1 },
    searchRow: {
      marginHorizontal: 16,
      marginBottom: 8,
      position: 'relative',
      justifyContent: 'center',
    },
    searchInput: {
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 12,
      paddingHorizontal: 13,
      paddingVertical: 9,
      paddingRight: 36,
      fontSize: 13.5,
      color: colors.text,
    },
    clearSearchBtn: {
      position: 'absolute',
      right: 10,
      padding: 4,
    },
    clearSearchText: { fontSize: 14, color: colors.muted, fontWeight: '700' },
    filtersWrap: { marginBottom: 6 },
    chipsScroll: { paddingHorizontal: 16, gap: 7, paddingBottom: 6 },
    chip: {
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: 999,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
    },
    chipActive: {
      backgroundColor: colors.primary,
      borderColor: colors.primary,
    },
    chipText: { fontSize: 12, fontWeight: '600', color: colors.secondary },
    chipTextActive: { color: colors.onPrimary, fontWeight: '700' },
    daysRow: {
      flexDirection: 'row',
      paddingHorizontal: 16,
      gap: 6,
      marginTop: 2,
    },
    dayPill: {
      paddingHorizontal: 10,
      paddingVertical: 4,
      borderRadius: 8,
      backgroundColor: colors.surfaceMuted,
    },
    dayPillActive: {
      backgroundColor: colors.accentSoft,
      borderWidth: 1,
      borderColor: colors.primary,
    },
    dayPillText: { fontSize: 11, fontWeight: '600', color: colors.muted },
    dayPillTextActive: { color: colors.primary, fontWeight: '700' },
    listContent: {
      paddingHorizontal: 16,
      paddingTop: 6,
      paddingBottom: 112,
    },
    card: {
      backgroundColor: colors.surface,
      borderRadius: 14,
      padding: 13,
      marginBottom: 10,
      borderWidth: 1,
      borderColor: colors.border,
      borderLeftWidth: 4,
      shadowColor: colors.shadow,
      shadowOffset: { width: 0, height: 2 },
      shadowOpacity: 0.05,
      shadowRadius: 5,
      elevation: 2,
    },
    cardPressed: { opacity: 0.88 },
    cardTopRow: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      justifyContent: 'space-between',
      gap: 8,
    },
    cardTitleWrap: { flex: 1 },
    cardTitle: { fontSize: 15.5, fontWeight: '700', color: colors.text },
    cardPhone: { fontSize: 12.5, color: colors.muted, marginTop: 1 },
    badgeStack: { flexDirection: 'row', gap: 5 },
    typeBadge: {
      paddingHorizontal: 9,
      paddingVertical: 3,
      borderRadius: 999,
    },
    typeBadgeText: { fontSize: 11, fontWeight: '700' },
    metaRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: 6,
      marginTop: 7,
    },
    metaText: { fontSize: 12, color: colors.muted },
    metaDot: { fontSize: 11, color: colors.border },
    pillsRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 6,
      marginTop: 8,
    },
    statusPill: {
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: 7,
    },
    statusPillText: { fontSize: 11, fontWeight: '700' },
    cardNotes: {
      fontSize: 12.5,
      color: colors.secondary,
      marginTop: 8,
      lineHeight: 17,
    },
    cardActionsRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginTop: 11,
      paddingTop: 9,
      borderTopWidth: 1,
      borderTopColor: colors.border,
    },
    callBtn: {
      paddingHorizontal: 13,
      paddingVertical: 7,
      borderRadius: 9,
    },
    callBtnText: { fontSize: 12.5, fontWeight: '700' },
    detailsLink: { fontSize: 12.5, fontWeight: '700', color: colors.primary },
    centerState: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: 28,
      paddingVertical: 56,
    },
    emptyIcon: { fontSize: 38, marginBottom: 10 },
    emptyTitle: { fontSize: 16, fontWeight: '700', color: colors.text, marginBottom: 6 },
    centerSub: { fontSize: 13, color: colors.muted, textAlign: 'center', lineHeight: 19 },
  });
