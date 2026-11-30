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
  type Project,
  addDaysToIsoDate,
  cancelProjectDueDateExtension,
  formatProjectDate,
  formatProjectDateTime,
  getLocalTodayIso,
  getMinimumExtensionDateIso,
  requestProjectDueDateExtension,
  validateDueDateExtensionInput,
} from '@/services/projects';

export interface RequestDueDateExtensionModalProps {
  visible: boolean;
  project: Project | null;
  token: string | null;
  onClose: () => void;
  onUpdated: () => Promise<void> | void;
}

const QUICK_BUMP_OPTIONS = [
  { label: '+2 days', days: 2 },
  { label: '+5 days', days: 5 },
  { label: '+1 week', days: 7 },
  { label: '+2 weeks', days: 14 },
];

function isoToDate(iso: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return new Date();
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0);
}

function dateToIso(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function RequestDueDateExtensionModal({
  visible,
  project,
  token,
  onClose,
  onUpdated,
}: RequestDueDateExtensionModalProps) {
  const { colors, mode } = useAppTheme();
  const styles = useAppStyles(createStyles);

  const todayIso = useMemo(() => getLocalTodayIso(), [visible]);
  const minDateIso = useMemo(
    () => getMinimumExtensionDateIso(project?.due_date, todayIso),
    [project?.due_date, todayIso],
  );
  const baseForPresets = useMemo(() => {
    if (project?.due_date && project.due_date >= todayIso) {
      return project.due_date;
    }
    return todayIso;
  }, [project?.due_date, todayIso]);

  const [requestedDate, setRequestedDate] = useState<string>(minDateIso);
  const [reason, setReason] = useState<string>('');
  const [showDatePicker, setShowDatePicker] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [errorText, setErrorText] = useState<string>('');

  useEffect(() => {
    if (visible && project) {
      const initial = addDaysToIsoDate(baseForPresets, 3);
      setRequestedDate(initial >= minDateIso ? initial : minDateIso);
      setReason('');
      setErrorText('');
      setShowDatePicker(false);
    }
  }, [visible, project?.id, minDateIso, baseForPresets]);

  if (!project) return null;

  const pendingReq = project.pending_due_date_request || null;

  const handlePresetPress = (days: number) => {
    const candidate = addDaysToIsoDate(baseForPresets, days);
    setRequestedDate(candidate >= minDateIso ? candidate : minDateIso);
    setErrorText('');
  };

  const handleDateChange = (event: { type: string }, selected?: Date) => {
    if (Platform.OS === 'android') {
      setShowDatePicker(false);
    }
    if (event.type !== 'set' || !selected) return;
    const pickedIso = dateToIso(selected);
    setRequestedDate(pickedIso);
    setErrorText('');
  };

  const handleSubmit = async () => {
    if (!token || submitting) return;
    const validation = validateDueDateExtensionInput({
      currentDueDate: project.due_date,
      requestedDueDate: requestedDate,
      reason,
      todayIso,
    });
    if (!validation.valid) {
      setErrorText(validation.error || 'Please check your input.');
      return;
    }

    setSubmitting(true);
    setErrorText('');
    try {
      const res = await requestProjectDueDateExtension(token, project.id, {
        requested_due_date: requestedDate,
        reason: reason.trim(),
      });
      await onUpdated();
      onClose();
      Alert.alert(
        'Extension Requested',
        res.detail || `Requested new due date (${formatProjectDate(requestedDate)}) sent for admin approval.`,
      );
    } catch (e) {
      setErrorText(e instanceof Error ? e.message : 'Unable to submit extension request.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancelPending = () => {
    if (!token || !pendingReq || submitting) return;
    Alert.alert(
      'Cancel Extension Request',
      `Cancel your pending due-date extension request (${formatProjectDate(pendingReq.requested_due_date)})?`,
      [
        { text: 'Keep Request', style: 'cancel' },
        {
          text: 'Cancel Request',
          style: 'destructive',
          onPress: async () => {
            setSubmitting(true);
            setErrorText('');
            try {
              await cancelProjectDueDateExtension(token, project.id, pendingReq.id);
              await onUpdated();
              onClose();
              Alert.alert('Cancelled', 'Your pending due-date extension request has been cancelled.');
            } catch (e) {
              setErrorText(e instanceof Error ? e.message : 'Could not cancel request.');
            } finally {
              setSubmitting(false);
            }
          },
        },
      ],
    );
  };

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
          accessibilityLabel="Close dialog backdrop"
          onPress={() => {
            if (!submitting) onClose();
          }}
        />
        <View style={styles.sheet}>
          <View style={styles.handleBar} />

          {/* Header */}
          <View style={styles.header}>
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={styles.title}>
                {pendingReq ? 'Pending Due-Date Extension' : 'Request Due-Date Extension'}
              </Text>
              <Text style={styles.subtitle} numberOfLines={2}>
                {project.title}
              </Text>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Close due-date extension modal"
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
            showsVerticalScrollIndicator={false}
          >
            {/* Current Project Due Date Card */}
            <View style={styles.summaryRow}>
              <View style={styles.summaryCol}>
                <Text style={styles.summaryLabel}>CURRENT DUE DATE</Text>
                <Text
                  style={[
                    styles.summaryValue,
                    project.is_overdue && { color: colors.danger },
                  ]}
                >
                  {project.is_overdue ? '⚠️ ' : '📅 '}
                  {formatProjectDate(project.due_date)}
                </Text>
              </View>
              {pendingReq ? (
                <View style={styles.summaryCol}>
                  <Text style={styles.summaryLabel}>REQUESTED DATE</Text>
                  <Text style={[styles.summaryValue, { color: colors.warning }]}>
                    ⏳ {formatProjectDate(pendingReq.requested_due_date)}
                  </Text>
                </View>
              ) : (
                <View style={styles.summaryCol}>
                  <Text style={styles.summaryLabel}>STATUS</Text>
                  <Text style={styles.summaryValue}>
                    {project.status_display || project.status}
                  </Text>
                </View>
              )}
            </View>

            {pendingReq ? (
              /* Pending state view */
              <View style={styles.pendingBox}>
                <Text style={styles.pendingBannerTitle}>⏳ Awaiting Admin Review</Text>
                <Text style={styles.pendingBannerBody}>
                  An administrator can approve your requested date, approve an adjusted due date, or share feedback.
                </Text>
                <View style={styles.reasonReadonly}>
                  <Text style={styles.summaryLabel}>SUBMITTED REASON</Text>
                  <Text style={styles.reasonReadonlyText}>{pendingReq.reason}</Text>
                  {!!pendingReq.created_at && (
                    <Text style={styles.pendingMeta}>
                      Submitted {formatProjectDateTime(pendingReq.created_at)}
                    </Text>
                  )}
                </View>

                {!!errorText && (
                  <View style={styles.errorBox}>
                    <Text style={styles.errorText}>{errorText}</Text>
                  </View>
                )}

                <View style={styles.footerRow}>
                  <Pressable
                    accessibilityRole="button"
                    disabled={submitting}
                    onPress={onClose}
                    style={[styles.secondaryBtn, { flex: 1 }]}
                  >
                    <Text style={styles.secondaryBtnText}>Close</Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Cancel pending extension request"
                    disabled={submitting}
                    onPress={handleCancelPending}
                    style={[styles.dangerBtn, { flex: 1.2 }, submitting && { opacity: 0.65 }]}
                  >
                    {submitting ? (
                      <ActivityIndicator color={colors.danger} size="small" />
                    ) : (
                      <Text style={styles.dangerBtnText}>Cancel Request</Text>
                    )}
                  </Pressable>
                </View>
              </View>
            ) : (
              /* New Extension Request Form */
              <View style={{ gap: 14 }}>
                <View style={{ gap: 6 }}>
                  <Text style={styles.fieldLabel}>Requested New Due Date *</Text>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Select requested new due date"
                    disabled={submitting}
                    onPress={() => setShowDatePicker(true)}
                    style={({ pressed }) => [styles.dateField, pressed && { opacity: 0.85 }]}
                  >
                    <View>
                      <Text style={styles.dateFieldValue}>{formatProjectDate(requestedDate)}</Text>
                      <Text style={styles.dateFieldHint}>Tap to pick date (min: {formatProjectDate(minDateIso)})</Text>
                    </View>
                    <Text style={styles.dateFieldIcon}>📅</Text>
                  </Pressable>

                  {/* Quick bump chips */}
                  <View style={styles.chipsRow}>
                    {QUICK_BUMP_OPTIONS.map((opt) => {
                      const candidate = addDaysToIsoDate(baseForPresets, opt.days);
                      const effective = candidate >= minDateIso ? candidate : minDateIso;
                      const isActive = requestedDate === effective;
                      return (
                        <Pressable
                          key={opt.label}
                          accessibilityRole="button"
                          accessibilityLabel={`Extend due date by ${opt.label}`}
                          disabled={submitting}
                          onPress={() => handlePresetPress(opt.days)}
                          style={[
                            styles.chip,
                            isActive && {
                              backgroundColor: colors.accentSoft,
                              borderColor: colors.primary,
                            },
                          ]}
                        >
                          <Text
                            style={[
                              styles.chipText,
                              isActive && { color: colors.primary, fontWeight: '700' },
                            ]}
                          >
                            {opt.label}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>

                {showDatePicker && (
                  <View style={styles.pickerWrap}>
                    <DateTimePicker
                      themeVariant={mode}
                      value={isoToDate(requestedDate)}
                      minimumDate={isoToDate(minDateIso)}
                      mode="date"
                      display={Platform.OS === 'android' ? 'default' : 'spinner'}
                      onChange={handleDateChange}
                    />
                    {Platform.OS === 'ios' && (
                      <Pressable
                        onPress={() => setShowDatePicker(false)}
                        style={styles.iosPickerDone}
                      >
                        <Text style={{ color: colors.primary, fontWeight: '700', fontSize: 13 }}>
                          Done Picking Date
                        </Text>
                      </Pressable>
                    )}
                  </View>
                )}

                <View style={{ gap: 6 }}>
                  <View style={styles.labelRow}>
                    <Text style={styles.fieldLabel}>Reason for Extension *</Text>
                    <Text style={styles.charCount}>{reason.length}/500</Text>
                  </View>
                  <TextInput
                    accessibilityLabel="Reason for due date extension"
                    value={reason}
                    onChangeText={(val) => {
                      setReason(val);
                      if (errorText) setErrorText('');
                    }}
                    placeholder="Explain dependencies, revision scope, or revised delivery timeline..."
                    placeholderTextColor={colors.placeholder}
                    multiline
                    numberOfLines={4}
                    maxLength={500}
                    editable={!submitting}
                    keyboardAppearance={mode}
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
                  <Pressable
                    accessibilityRole="button"
                    disabled={submitting}
                    onPress={onClose}
                    style={[styles.secondaryBtn, { flex: 1 }]}
                  >
                    <Text style={styles.secondaryBtnText}>Cancel</Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Submit due date extension request"
                    disabled={submitting}
                    onPress={handleSubmit}
                    style={[styles.primaryBtn, { flex: 1.5 }, submitting && { opacity: 0.7 }]}
                  >
                    {submitting ? (
                      <ActivityIndicator color={colors.onPrimary} size="small" />
                    ) : (
                      <Text style={styles.primaryBtnText}>Send Request</Text>
                    )}
                  </Pressable>
                </View>
              </View>
            )}
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const createStyles = (c: AppColors) =>
  StyleSheet.create({
    overlay: {
      flex: 1,
      justifyContent: 'flex-end',
      backgroundColor: 'rgba(2, 6, 23, 0.58)',
    },
    backdropTap: {
      flex: 1,
    },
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
    handleBar: {
      width: 40,
      height: 4,
      borderRadius: 99,
      backgroundColor: c.border,
      alignSelf: 'center',
      marginBottom: 10,
    },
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
    title: {
      fontSize: 17,
      fontWeight: '800',
      color: c.text,
    },
    subtitle: {
      fontSize: 13,
      color: c.muted,
      lineHeight: 18,
    },
    closeBtn: {
      width: 32,
      height: 32,
      borderRadius: 10,
      backgroundColor: c.surfaceMuted,
      alignItems: 'center',
      justifyContent: 'center',
    },
    closeBtnText: {
      fontSize: 15,
      fontWeight: '700',
      color: c.muted,
    },
    scrollBody: {
      paddingHorizontal: 18,
    },
    scrollContent: {
      paddingTop: 14,
      paddingBottom: 12,
      gap: 14,
    },
    summaryRow: {
      flexDirection: 'row',
      gap: 10,
      backgroundColor: c.surfaceMuted,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: c.border,
      padding: 12,
    },
    summaryCol: {
      flex: 1,
      gap: 3,
    },
    summaryLabel: {
      fontSize: 10,
      fontWeight: '700',
      letterSpacing: 0.6,
      color: c.muted,
    },
    summaryValue: {
      fontSize: 14,
      fontWeight: '700',
      color: c.text,
    },
    fieldLabel: {
      fontSize: 13,
      fontWeight: '700',
      color: c.text,
    },
    labelRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
    },
    charCount: {
      fontSize: 11,
      color: c.muted,
    },
    dateField: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      backgroundColor: c.background,
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: 12,
      paddingHorizontal: 14,
      paddingVertical: 12,
    },
    dateFieldValue: {
      fontSize: 15,
      fontWeight: '700',
      color: c.text,
    },
    dateFieldHint: {
      fontSize: 11,
      color: c.muted,
      marginTop: 2,
    },
    dateFieldIcon: {
      fontSize: 20,
    },
    chipsRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 8,
      marginTop: 4,
    },
    chip: {
      paddingHorizontal: 11,
      paddingVertical: 6,
      borderRadius: 999,
      backgroundColor: c.surfaceMuted,
      borderWidth: 1,
      borderColor: c.border,
    },
    chipText: {
      fontSize: 12,
      fontWeight: '600',
      color: c.secondary,
    },
    pickerWrap: {
      backgroundColor: c.surfaceMuted,
      borderRadius: 12,
      padding: 8,
      borderWidth: 1,
      borderColor: c.border,
    },
    iosPickerDone: {
      alignSelf: 'flex-end',
      paddingHorizontal: 10,
      paddingVertical: 6,
    },
    textarea: {
      minHeight: 96,
      backgroundColor: c.background,
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: 12,
      paddingHorizontal: 12,
      paddingVertical: 10,
      fontSize: 14,
      color: c.text,
      lineHeight: 20,
    },
    errorBox: {
      backgroundColor: c.dangerSoft,
      borderColor: c.danger,
      borderWidth: 1,
      borderRadius: 10,
      padding: 10,
    },
    errorText: {
      fontSize: 12.5,
      fontWeight: '600',
      color: c.danger,
      lineHeight: 18,
    },
    pendingBox: {
      gap: 12,
    },
    pendingBannerTitle: {
      fontSize: 14,
      fontWeight: '700',
      color: c.warning,
    },
    pendingBannerBody: {
      fontSize: 13,
      color: c.secondary,
      lineHeight: 19,
    },
    reasonReadonly: {
      backgroundColor: c.surfaceMuted,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: c.border,
      padding: 12,
      gap: 5,
    },
    reasonReadonlyText: {
      fontSize: 13.5,
      color: c.text,
      lineHeight: 19,
    },
    pendingMeta: {
      fontSize: 11,
      color: c.muted,
      marginTop: 2,
    },
    footerRow: {
      flexDirection: 'row',
      gap: 10,
      marginTop: 4,
    },
    primaryBtn: {
      backgroundColor: c.primary,
      borderRadius: 12,
      paddingVertical: 13,
      alignItems: 'center',
      justifyContent: 'center',
    },
    primaryBtnText: {
      color: c.onPrimary,
      fontSize: 14,
      fontWeight: '700',
    },
    secondaryBtn: {
      backgroundColor: c.surfaceMuted,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: c.border,
      paddingVertical: 13,
      alignItems: 'center',
      justifyContent: 'center',
    },
    secondaryBtnText: {
      color: c.text,
      fontSize: 14,
      fontWeight: '700',
    },
    dangerBtn: {
      backgroundColor: c.dangerSoft,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: c.danger,
      paddingVertical: 13,
      alignItems: 'center',
      justifyContent: 'center',
    },
    dangerBtnText: {
      color: c.danger,
      fontSize: 14,
      fontWeight: '700',
    },
  });
