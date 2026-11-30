import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import DateTimePicker from '@react-native-community/datetimepicker';
import { useAppTheme, useAppStyles, type AppColors } from '@/context/AppThemeContext';
import {
  type ProjectDetail,
  addDaysToIsoDate,
  adjustProjectDueDate,
  formatProjectDate,
  getLocalTodayIso,
  reviewProjectDueDateExtension,
} from '@/services/projects';

export type AdminDueDateModalMode = 'REVIEW' | 'ADJUST';

export interface AdminDueDateModalProps {
  visible: boolean;
  mode: AdminDueDateModalMode;
  project: ProjectDetail | null;
  token: string | null;
  onClose: () => void;
  onUpdated: () => Promise<void> | void;
}

const ADMIN_BUMP_CHIPS = [
  { label: '+3d', days: 3 },
  { label: '+1w', days: 7 },
  { label: '+2w', days: 14 },
  { label: '+30d', days: 30 },
];

function isoToDate(iso: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return new Date();
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0);
}

function dateToIso(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function AdminDueDateModal({
  visible,
  mode: modalMode,
  project,
  token,
  onClose,
  onUpdated,
}: AdminDueDateModalProps) {
  const { colors, mode: themeMode } = useAppTheme();
  const styles = useAppStyles(createStyles);

  const todayIso = useMemo(() => getLocalTodayIso(), [visible]);
  const pendingReq = project?.pending_due_date_request || null;

  const [decision, setDecision] = useState<'APPROVE_EXACT' | 'APPROVE_ADJUST' | 'REJECT'>('APPROVE_EXACT');
  const [selectedDate, setSelectedDate] = useState<string>(todayIso);
  const [note, setNote] = useState<string>('');
  const [showDatePicker, setShowDatePicker] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [errorText, setErrorText] = useState<string>('');

  useEffect(() => {
    if (!visible || !project) return;
    setDecision('APPROVE_EXACT');
    if (modalMode === 'REVIEW' && pendingReq) {
      setSelectedDate(pendingReq.requested_due_date);
    } else {
      const base = project.due_date && project.due_date >= todayIso ? project.due_date : todayIso;
      setSelectedDate(addDaysToIsoDate(base, 3));
    }
    setNote('');
    setErrorText('');
    setShowDatePicker(false);
  }, [visible, modalMode, project?.id, pendingReq?.id, todayIso]);

  if (!project) return null;

  const handleDateChange = (event: { type: string }, picked?: Date) => {
    if (Platform.OS === 'android') setShowDatePicker(false);
    if (event.type !== 'set' || !picked) return;
    setSelectedDate(dateToIso(picked));
    setErrorText('');
  };

  const handleSubmit = async () => {
    if (!token || submitting) return;
    setErrorText('');

    if (modalMode === 'REVIEW' && pendingReq) {
      if (decision === 'REJECT' && !note.trim()) {
        setErrorText('Please enter a review note explaining why the request is rejected.');
        return;
      }
      setSubmitting(true);
      try {
        const res = await reviewProjectDueDateExtension(token, project.id, pendingReq.id, {
          action: decision === 'REJECT' ? 'REJECT' : 'APPROVE',
          ...(decision === 'APPROVE_ADJUST' ? { approved_due_date: selectedDate } : {}),
          review_note: note.trim(),
        });
        await onUpdated();
        onClose();
        Alert.alert('Updated', res.detail || 'Due-date extension review saved.');
      } catch (e) {
        setErrorText(e instanceof Error ? e.message : 'Unable to save review.');
      } finally {
        setSubmitting(false);
      }
      return;
    }

    // Direct admin adjust
    if (!/^\d{4}-\d{2}-\d{2}$/.test(selectedDate)) {
      setErrorText('Please choose a valid due date.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await adjustProjectDueDate(token, project.id, {
        due_date: selectedDate,
        reason: note.trim(),
      });
      await onUpdated();
      onClose();
      Alert.alert('Due Date Updated', res.detail || `Due date updated to ${formatProjectDate(selectedDate)}.`);
    } catch (e) {
      setErrorText(e instanceof Error ? e.message : 'Unable to update due date.');
    } finally {
      setSubmitting(false);
    }
  };

  const baseForBump = project.due_date && project.due_date >= todayIso ? project.due_date : todayIso;
  const showDateInput = modalMode === 'ADJUST' || decision === 'APPROVE_ADJUST';

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={() => {
        if (!submitting) onClose();
      }}
    >
      <KeyboardAvoidingView
        style={styles.overlay}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <Pressable
          style={styles.backdropTap}
          onPress={() => {
            if (!submitting) onClose();
          }}
        />
        <View style={styles.sheet}>
          <View style={styles.handleBar} />
          <View style={styles.header}>
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={styles.title}>
                {modalMode === 'REVIEW' ? 'Review Due-Date Request' : 'Adjust Project Due Date'}
              </Text>
              <Text style={styles.subtitle} numberOfLines={2}>
                {project.title}
              </Text>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Close admin due-date dialog"
              disabled={submitting}
              onPress={onClose}
              style={styles.closeBtn}
            >
              <Text style={styles.closeBtnText}>✕</Text>
            </Pressable>
          </View>

          <ScrollView
            style={styles.scrollBody}
            contentContainerStyle={styles.scrollContent}
            keyboardShouldPersistTaps="handled"
          >
            <View style={styles.summaryRow}>
              <View style={styles.summaryCol}>
                <Text style={styles.summaryLabel}>CURRENT DUE</Text>
                <Text style={styles.summaryValue}>{formatProjectDate(project.due_date)}</Text>
              </View>
              {pendingReq && (
                <View style={styles.summaryCol}>
                  <Text style={styles.summaryLabel}>REQUESTED</Text>
                  <Text style={[styles.summaryValue, { color: colors.warning }]}>
                    {formatProjectDate(pendingReq.requested_due_date)}
                  </Text>
                </View>
              )}
            </View>

            {modalMode === 'REVIEW' && pendingReq && (
              <>
                <View style={styles.reasonBox}>
                  <Text style={styles.summaryLabel}>EMPLOYEE REASON</Text>
                  <Text style={styles.reasonText}>{pendingReq.reason}</Text>
                </View>

                <View style={{ gap: 8 }}>
                  <Text style={styles.fieldLabel}>Decision</Text>
                  {(
                    [
                      ['APPROVE_EXACT', '✓ Approve Requested Date', colors.success],
                      ['APPROVE_ADJUST', '🗓️ Approve with Adjusted Date', colors.primary],
                      ['REJECT', '✕ Reject Request', colors.danger],
                    ] as const
                  ).map(([key, label, tint]) => {
                    const active = decision === key;
                    return (
                      <Pressable
                        key={key}
                        accessibilityRole="radio"
                        accessibilityState={{ checked: active }}
                        onPress={() => {
                          setDecision(key);
                          setErrorText('');
                        }}
                        style={[
                          styles.optionCard,
                          active && { borderColor: tint, backgroundColor: colors.accentSoft },
                        ]}
                      >
                        <Text style={[styles.optionText, { color: active ? tint : colors.text }]}>
                          {label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </>
            )}

            {showDateInput && (
              <View style={{ gap: 6 }}>
                <Text style={styles.fieldLabel}>
                  {modalMode === 'REVIEW' ? 'Admin Adjusted Due Date *' : 'New Due Date *'}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setShowDatePicker(true)}
                  style={styles.dateField}
                >
                  <Text style={styles.dateFieldValue}>{formatProjectDate(selectedDate)}</Text>
                  <Text style={{ fontSize: 18 }}>📅</Text>
                </Pressable>
                <View style={styles.chipsRow}>
                  {ADMIN_BUMP_CHIPS.map((c) => (
                    <Pressable
                      key={c.label}
                      onPress={() => setSelectedDate(addDaysToIsoDate(baseForBump, c.days))}
                      style={styles.chip}
                    >
                      <Text style={styles.chipText}>{c.label}</Text>
                    </Pressable>
                  ))}
                </View>
                {showDatePicker && (
                  <View style={styles.pickerWrap}>
                    <DateTimePicker
                      themeVariant={themeMode}
                      value={isoToDate(selectedDate)}
                      mode="date"
                      display={Platform.OS === 'android' ? 'default' : 'spinner'}
                      onChange={handleDateChange}
                    />
                  </View>
                )}
              </View>
            )}

            <View style={{ gap: 6 }}>
              <Text style={styles.fieldLabel}>
                {decision === 'REJECT' && modalMode === 'REVIEW' ? 'Rejection Reason *' : 'Note (Optional)'}
              </Text>
              <TextInput
                value={note}
                onChangeText={setNote}
                placeholder="Share guidance or schedule note with employee..."
                placeholderTextColor={colors.placeholder}
                multiline
                numberOfLines={3}
                maxLength={500}
                keyboardAppearance={themeMode}
                textAlignVertical="top"
                style={styles.textarea}
              />
            </View>

            {!!errorText && (
              <View style={styles.errorBox}>
                <Text style={styles.errorText}>⚠️ {errorText}</Text>
              </View>
            )}

            <View style={styles.footerRow}>
              <Pressable disabled={submitting} onPress={onClose} style={[styles.secondaryBtn, { flex: 1 }]}>
                <Text style={styles.secondaryBtnText}>Cancel</Text>
              </Pressable>
              <Pressable
                disabled={submitting}
                onPress={handleSubmit}
                style={[styles.primaryBtn, { flex: 1.5 }, submitting && { opacity: 0.7 }]}
              >
                {submitting ? (
                  <ActivityIndicator color={colors.onPrimary} size="small" />
                ) : (
                  <Text style={styles.primaryBtnText}>
                    {modalMode === 'ADJUST'
                      ? 'Save Due Date'
                      : decision === 'REJECT'
                      ? 'Reject Request'
                      : decision === 'APPROVE_ADJUST'
                      ? 'Approve Adjusted'
                      : 'Approve Extension'}
                  </Text>
                )}
              </Pressable>
            </View>
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const createStyles = (c: AppColors) =>
  StyleSheet.create({
    overlay: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(2, 6, 23, 0.58)' },
    backdropTap: { flex: 1 },
    sheet: {
      width: '100%',
      maxWidth: 540,
      alignSelf: 'center',
      maxHeight: '88%',
      backgroundColor: c.surface,
      borderTopLeftRadius: 22,
      borderTopRightRadius: 22,
      borderWidth: 1,
      borderBottomWidth: 0,
      borderColor: c.border,
      paddingTop: 10,
      paddingBottom: Platform.OS === 'ios' ? 24 : 16,
    },
    handleBar: { width: 40, height: 4, borderRadius: 99, backgroundColor: c.border, alignSelf: 'center', marginBottom: 10 },
    header: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      justifyContent: 'space-between',
      paddingHorizontal: 18,
      paddingBottom: 12,
      borderBottomWidth: 1,
      borderBottomColor: c.border,
      gap: 10,
    },
    title: { fontSize: 17, fontWeight: '800', color: c.text },
    subtitle: { fontSize: 13, color: c.muted },
    closeBtn: { width: 32, height: 32, borderRadius: 10, backgroundColor: c.surfaceMuted, alignItems: 'center', justifyContent: 'center' },
    closeBtnText: { fontSize: 15, fontWeight: '700', color: c.muted },
    scrollBody: { paddingHorizontal: 18 },
    scrollContent: { paddingTop: 14, paddingBottom: 12, gap: 14 },
    summaryRow: { flexDirection: 'row', gap: 10, backgroundColor: c.surfaceMuted, borderRadius: 12, borderWidth: 1, borderColor: c.border, padding: 12 },
    summaryCol: { flex: 1, gap: 2 },
    summaryLabel: { fontSize: 10, fontWeight: '700', letterSpacing: 0.6, color: c.muted },
    summaryValue: { fontSize: 14, fontWeight: '700', color: c.text },
    reasonBox: { backgroundColor: c.surfaceMuted, borderRadius: 12, borderWidth: 1, borderColor: c.border, padding: 12, gap: 4 },
    reasonText: { fontSize: 13, color: c.text, lineHeight: 19 },
    fieldLabel: { fontSize: 13, fontWeight: '700', color: c.text },
    optionCard: { borderRadius: 10, borderWidth: 1, borderColor: c.border, backgroundColor: c.surfaceMuted, paddingHorizontal: 12, paddingVertical: 11 },
    optionText: { fontSize: 13.5, fontWeight: '700' },
    dateField: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: c.background, borderWidth: 1, borderColor: c.border, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 12 },
    dateFieldValue: { fontSize: 15, fontWeight: '700', color: c.text },
    chipsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4 },
    chip: { paddingHorizontal: 11, paddingVertical: 6, borderRadius: 999, backgroundColor: c.surfaceMuted, borderWidth: 1, borderColor: c.border },
    chipText: { fontSize: 12, fontWeight: '600', color: c.secondary },
    pickerWrap: { backgroundColor: c.surfaceMuted, borderRadius: 12, padding: 6, borderWidth: 1, borderColor: c.border },
    textarea: { minHeight: 82, backgroundColor: c.background, borderWidth: 1, borderColor: c.border, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14, color: c.text },
    errorBox: { backgroundColor: c.dangerSoft, borderColor: c.danger, borderWidth: 1, borderRadius: 10, padding: 10 },
    errorText: { fontSize: 12.5, fontWeight: '600', color: c.danger },
    footerRow: { flexDirection: 'row', gap: 10, marginTop: 4 },
    primaryBtn: { backgroundColor: c.primary, borderRadius: 12, paddingVertical: 13, alignItems: 'center', justifyContent: 'center' },
    primaryBtnText: { color: c.onPrimary, fontSize: 14, fontWeight: '700' },
    secondaryBtn: { backgroundColor: c.surfaceMuted, borderRadius: 12, borderWidth: 1, borderColor: c.border, paddingVertical: 13, alignItems: 'center', justifyContent: 'center' },
    secondaryBtnText: { color: c.text, fontSize: 14, fontWeight: '700' },
  });
