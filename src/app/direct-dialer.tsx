import { maskPhoneNumber } from '@/utils/phoneMask';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import {
  ActivityIndicator,
  Alert,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AnimatedBackButton } from '@/components/AnimatedBackButton';
import { KeyboardAwareContainer } from '@/components/KeyboardAwareContainer';
import { useAuth } from '@/context/AuthContext';
import { useLeads } from '@/context/LeadContext';
import { useAppStyles, useAppTheme, type AppColors } from '@/context/AppThemeContext';
import { apiRequest } from '@/services/api';
import { uploadDraftRecording } from '@/services/recordingUploads';
import { listCallDrafts, removeCallDraft, type CallDraft } from '@/services/callDrafts';
import type { Lead } from '@/types';

const KEYPAD_ROWS = [
  [
    { digit: '1', sub: ' ' },
    { digit: '2', sub: 'ABC' },
    { digit: '3', sub: 'DEF' },
  ],
  [
    { digit: '4', sub: 'GHI' },
    { digit: '5', sub: 'JKL' },
    { digit: '6', sub: 'MNO' },
  ],
  [
    { digit: '7', sub: 'PQRS' },
    { digit: '8', sub: 'TUV' },
    { digit: '9', sub: 'WXYZ' },
  ],
  [
    { digit: '*', sub: ' ' },
    { digit: '0', sub: '+' },
    { digit: '#', sub: ' ' },
  ],
];

type IndexedLead = {
  lead: Lead;
  nameLower: string;
  digits: string;
};

export default function DirectDialerScreen() {
  const { phone_number } = useLocalSearchParams<{ phone_number?: string }>();
  const initialPhone = phone_number || '';
  const [phone, setPhone] = useState(initialPhone);
  const [filterQuery, setFilterQuery] = useState(initialPhone);
  const [leadId, setLeadId] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [drafts, setDrafts] = useState<CallDraft[]>([]);
  const { user, token } = useAuth();
  const { leads } = useLeads();
  const styles = useAppStyles(createStyles);
  const { colors } = useAppTheme();
  const mounted = useRef(false);
  const calling = useRef(false);
  const phoneRef = useRef(phone);
  phoneRef.current = phone;
  // Keep cursor selection strictly in a ref (never a controlled `selection` prop on Android TextInput)
  // to avoid the double-render feedback loop that makes keypad typing feel sluggish/sticky.
  const selectionRef = useRef({ start: initialPhone.length, end: initialPhone.length });

  useFocusEffect(
    useCallback(() => {
      mounted.current = true;
      if (user) {
        void listCallDrafts(user.id)
          .then((items) => {
            if (mounted.current) setDrafts(items);
          })
          .catch(() => {
            if (mounted.current) {
              Alert.alert('Drafts unavailable', 'Could not read saved call drafts.');
            }
          });
      }
      return () => {
        mounted.current = false;
      };
    }, [user?.id])
  );

  // Pre-index all assigned leads ONCE whenever `leads` updates so digit taps run in O(1).
  const leadIndex = useMemo(() => {
    const byId = new Map<string, Lead>();
    const byExactDigits = new Map<string, Lead>();
    const searchable: IndexedLead[] = new Array(leads.length);
    for (let i = 0; i < leads.length; i++) {
      const l = leads[i];
      const digits = l.phone.replace(/[^0-9]/g, '');
      byId.set(l.id, l);
      if (digits && !byExactDigits.has(digits)) {
        byExactDigits.set(digits, l);
      }
      searchable[i] = {
        lead: l,
        nameLower: l.name.toLowerCase(),
        digits,
      };
    }
    return { byId, byExactDigits, searchable };
  }, [leads]);

  // Debounce list filtering only when a caller has a large lead list (>40 leads)
  // so keypad entry stays 60 FPS even with thousands of assigned leads.
  useEffect(() => {
    if (leads.length <= 40) {
      setFilterQuery(phone);
      return;
    }
    const timer = setTimeout(() => {
      setFilterQuery(phone);
    }, 110);
    return () => clearTimeout(timer);
  }, [phone, leads.length]);

  const matchedLead = useMemo(() => {
    if (leadId) {
      return leadIndex.byId.get(leadId);
    }
    // Display only an exact formatted-number match. The server resolves identity.
    const clean = phone.replace(/[^0-9]/g, '');
    return clean ? leadIndex.byExactDigits.get(clean) : undefined;
  }, [leadId, phone, leadIndex]);

  const replaceSelection = useCallback((text: string, backspace = false) => {
    if (calling.current) return;
    const current = phoneRef.current;
    const end = Math.min(selectionRef.current.end, current.length);
    const start = Math.min(selectionRef.current.start, end);
    const from = backspace && start === end ? Math.max(0, start - 1) : start;
    const next = current.slice(0, from) + text + current.slice(end);
    const nextCursor = from + text.length;
    selectionRef.current = { start: nextCursor, end: nextCursor };
    phoneRef.current = next;
    setPhone(next);
    setLeadId(undefined);
  }, []);

  const handleDigitPress = useCallback((digit: string) => replaceSelection(digit), [replaceSelection]);
  const handleZeroLongPress = useCallback(() => replaceSelection('+'), [replaceSelection]);
  const handleDelete = useCallback(() => replaceSelection('', true), [replaceSelection]);
  const handleClear = useCallback(() => {
    if (calling.current) return;
    selectionRef.current = { start: 0, end: 0 };
    phoneRef.current = '';
    setPhone('');
    setLeadId(undefined);
  }, []);

  const handleSelectLead = useCallback((selectedId: string, selectedPhone: string) => {
    if (calling.current) return;
    selectionRef.current = { start: selectedPhone.length, end: selectedPhone.length };
    phoneRef.current = selectedPhone;
    setPhone(selectedPhone);
    setLeadId(selectedId);
  }, []);

  const handlePhoneTextChange = useCallback((value: string) => {
    phoneRef.current = value;
    selectionRef.current = { start: value.length, end: value.length };
    setPhone(value);
    setLeadId(undefined);
  }, []);

  const call = async () => {
    if (calling.current || !token) return;
    if (Platform.OS !== 'android') {
      Alert.alert('Android required', 'Cellular calling is available on Android devices.');
      return;
    }
    const dialedNumber = phoneRef.current.trim();
    const digitsOnly = dialedNumber.replace(/[^0-9]/g, '').replace(/^00/, '');
    if (!/^\+?[0-9 ().-]+$/.test(dialedNumber) || digitsOnly.length < 7 || digitsOnly.length > 15) {
      Alert.alert('Invalid number', 'Enter a phone number with 7 to 15 digits.');
      return;
    }
    calling.current = true;
    setBusy(true);
    try {
      const selected = leadId ? leadIndex.byId.get(leadId) : undefined;
      const target = await apiRequest<{
        phone_number: string;
        lead: number | null;
        lead_name: string | null;
        service_code?: string;
        is_claimed?: boolean;
      }>('/calls/resolve/', {
        method: 'POST',
        body: selected ? { lead: Number(selected.id) } : { phone_number: dialedNumber },
        token,
        timeoutMs: 8000,
      });
      if (mounted.current) {
        router.push({
          pathname: '/dialer',
          params: {
            direct: '1',
            attempt: String(Date.now()),
            phone_number: target.phone_number,
            id: target.lead ? String(target.lead) : '',
            name: target.lead_name || target.phone_number,
            service_code: target.service_code,
            isClaimed: target.is_claimed ? '1' : '0',
          },
        });
      }
    } catch (e) {
      Alert.alert('Cannot start call', e instanceof Error ? e.message : 'Check your connection and try again.');
    } finally {
      calling.current = false;
      if (mounted.current) setBusy(false);
    }
  };

  const filteredLeads = useMemo(() => {
    const clean = filterQuery.trim().toLowerCase();
    const cleanDigits = clean.replace(/[^0-9]/g, '');
    if (!clean) return leads.slice(0, 15);
    const out: Lead[] = [];
    for (let i = 0; i < leadIndex.searchable.length && out.length < 15; i++) {
      const item = leadIndex.searchable[i];
      if (
        item.nameLower.includes(clean) ||
        item.lead.phone.includes(clean) ||
        (cleanDigits.length >= 3 && item.digits.includes(cleanDigits))
      ) {
        out.push(item.lead);
      }
    }
    return out;
  }, [leads, leadIndex, filterQuery]);

  return (
    <SafeAreaView style={styles.container}>
      <KeyboardAwareContainer
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        {/* Top Header */}
        <View style={styles.header}>
          <AnimatedBackButton />
          <View style={styles.headerCenter}>
            <Text style={styles.headerTitle}>Direct Dialer</Text>
            <Text style={styles.headerSubtitle}>Instant keypad calling &amp; assigned leads</Text>
          </View>
          {phone.length > 0 ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Clear number"
              onPress={handleClear}
              style={styles.clearHeaderButton}
            >
              <Text style={styles.clearHeaderText}>Clear</Text>
            </Pressable>
          ) : (
            <View style={styles.headerSpacer} />
          )}
        </View>

        {/* Display Card */}
        <View style={styles.displayCard}>
          <View style={styles.numberRow}>
            <TextInput
              style={styles.numberText}
              value={phone}
              placeholder="Enter number"
              placeholderTextColor={colors.muted}
              accessibilityLabel="Phone number"
              keyboardType="phone-pad"
              editable={!busy}
              onChangeText={handlePhoneTextChange}
              onSelectionChange={({ nativeEvent }) => {
                selectionRef.current = nativeEvent.selection;
              }}
            />

            {phone.length > 0 && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Backspace"
                onPress={handleDelete}
                onLongPress={handleClear}
                style={styles.backspaceButton}
              >
                <Text style={styles.backspaceIcon}>⌫</Text>
              </Pressable>
            )}
          </View>

          {/* Lead match indicator */}
          {matchedLead ? (
            <View style={styles.matchedLeadPill}>
              <Text style={styles.matchedLeadIcon}>👤</Text>
              <Text style={styles.matchedLeadName} numberOfLines={1}>
                {matchedLead.name}
              </Text>
              <View style={styles.matchedBadge}>
                <Text style={styles.matchedBadgeText}>Assigned Lead</Text>
              </View>
            </View>
          ) : phone.length >= 7 ? (
            <View style={styles.externalPill}>
              <Text style={styles.externalPillText}>Direct / External Call (No lead)</Text>
            </View>
          ) : (
            <Text style={styles.hintText}>Tap digits below or select an assigned lead</Text>
          )}
        </View>

        {/* Phone Keypad */}
        <View style={styles.keypadContainer}>
          {KEYPAD_ROWS.map((row, rIndex) => (
            <View key={rIndex} style={styles.keypadRow}>
              {row.map((item) => (
                <Pressable
                  key={item.digit}
                  accessibilityRole="button"
                  accessibilityLabel={`Key ${item.digit}`}
                  disabled={busy}
                  style={({ pressed }) => [
                    styles.keyButton,
                    pressed && styles.keyButtonPressed,
                  ]}
                  onPress={() => handleDigitPress(item.digit)}
                  onLongPress={item.digit === '0' ? handleZeroLongPress : undefined}
                >
                  <Text style={styles.keyDigit}>{item.digit}</Text>
                  {!!item.sub.trim() && (
                    <Text style={styles.keySub}>{item.sub}</Text>
                  )}
                </Pressable>
              ))}
            </View>
          ))}

          {/* Quick Action: Register Incoming Enquiry */}
          <Pressable
            style={styles.incomingEnquiryButton}
            onPress={() =>
              router.push({
                pathname: '/incoming-enquiry' as never,
                params: phone.length >= 7 ? { phone_number: phone } : {},
              })
            }
          >
            <Text style={styles.incomingEnquiryButtonText}>📥 Add Incoming Enquiry</Text>
          </Pressable>

          {/* Action Row: Green Call Button */}
          <View style={styles.callRow}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Call"
              disabled={busy || phone.length < 3}
              style={({ pressed }) => [
                styles.callButton,
                (busy || phone.length < 3) && styles.callButtonDisabled,
                pressed && styles.callButtonPressed,
              ]}
              onPress={call}
            >
              {busy ? (
                <ActivityIndicator color="#FFFFFF" size="small" />
              ) : (
                <Text style={styles.callIcon}>📞</Text>
              )}
            </Pressable>
          </View>
        </View>

        {/* Unfinished Drafts Section */}
        {drafts.length > 0 && (
          <View style={styles.draftsSection}>
            <View style={styles.draftsHeader}>
              <Text style={styles.sectionTitle}>Unfinished Outcomes</Text>
              <View style={styles.draftBadge}>
                <Text style={styles.draftBadgeText}>{drafts.length} pending</Text>
              </View>
            </View>

            {drafts.map((draft) => (
              <View key={draft.id} style={[styles.draftCard, !!draft.savedCallId && { flexDirection: 'column', alignItems: 'stretch', gap: 8 }]}>
                <View style={styles.draftInfo}>
                  <Text style={styles.draftName}>{draft.name || draft.phone}</Text>
                  <Text style={styles.draftSub}>
                    {draft.startedAt
                      ? new Date(draft.startedAt).toLocaleTimeString('en-IN', {
                          hour: 'numeric',
                          minute: '2-digit',
                        })
                      : 'Saved'}{' '}
                    • {draft.savedCallId ? 'Call saved' : draft.endedAt ? 'Ready to submit' : 'Timing incomplete'}
                  </Text>
                </View>

                <View style={styles.draftActions}>
                  {draft.endedAt && !draft.savedCallId ? (
                    <Pressable
                      style={styles.continueButton}
                      onPress={() =>
                        router.push({
                          pathname: '/call-outcome',
                          params: { draft_id: draft.id },
                        })
                      }
                    >
                      <Text style={styles.continueButtonText}>Continue</Text>
                    </Pressable>
                  ) : null}

                  {!!draft.savedCallId && !!draft.recordingPath && (
                    <View>
                      <Text style={styles.draftSub}>
                        Call #{draft.savedCallId} saved. {draft.recordingStatus === 'uploaded' ? 'Cleanup pending' : 'Recording pending'}; attempts: {draft.recordingAttempts || 0}
                      </Text>
                      {!!draft.recordingError && <Text style={styles.draftSub}>{draft.recordingError}</Text>}
                      <Pressable
                        accessibilityRole="button"
                        style={[styles.continueButton, { minHeight: 44, justifyContent: 'center' }]}
                        disabled={busy}
                        onPress={async () => {
                          if (!user || !token || busy) return;
                          setBusy(true);
                          try {
                            await uploadDraftRecording(user.id, draft.id, token);
                          } catch (error) {
                            Alert.alert('Recording retained', String(error));
                          } finally {
                            setBusy(false);
                            void listCallDrafts(user.id).then(setDrafts).catch(console.warn);
                          }
                        }}
                      >
                        <Text style={styles.continueButtonText}>Retry recording / cleanup</Text>
                      </Pressable>
                    </View>
                  )}
                  {!draft.recordingPath && (
                    <Pressable
                      style={styles.discardButton}
                      onPress={() =>
                        Alert.alert(
                          'Discard draft?',
                          'This only removes the draft from this device.',
                          [
                            { text: 'Keep', style: 'cancel' },
                            {
                              text: 'Discard',
                              style: 'destructive',
                              onPress: () => {
                                void removeCallDraft(draft.userId, draft.id).then(() =>
                                  setDrafts((items) => items.filter((i) => i.id !== draft.id))
                                );
                              },
                            },
                          ]
                        )
                      }
                    >
                      <Text style={styles.discardButtonText}>Discard</Text>
                    </Pressable>
                  )}
                </View>
              </View>
            ))}
          </View>
        )}

        {/* Assigned Leads Section */}
        <View style={styles.leadsSection}>
          <Text style={styles.sectionTitle}>Assigned Leads</Text>
          <Text style={styles.sectionSubtitle}>
            Tap any assigned student to autofill their phone number
          </Text>

          <View style={styles.leadsList}>
            {filteredLeads.map((item) => {
              const isSelected = item.id === leadId || (matchedLead && matchedLead.id === item.id);
              return (
                <Pressable
                  key={item.id}
                  style={[styles.leadItem, isSelected && styles.leadItemSelected]}
                  onPress={() => handleSelectLead(item.id, item.phone)}
                >
                  <View style={styles.leadAvatar}>
                    <Text style={styles.leadAvatarText}>
                      {item.name.charAt(0).toUpperCase()}
                    </Text>
                  </View>
                  <View style={styles.leadDetails}>
                    <Text style={styles.leadName}>{item.name}</Text>
                    <Text style={styles.leadPhone}>{maskPhoneNumber(item.phone)}</Text>
                  </View>
                  {isSelected && (
                    <View style={styles.selectedPill}>
                      <Text style={styles.selectedPillText}>Selected</Text>
                    </View>
                  )}
                </Pressable>
              );
            })}
            {filteredLeads.length === 0 && (
              <Text style={styles.emptyLeadsText}>No assigned leads match this number.</Text>
            )}
          </View>
        </View>
      </KeyboardAwareContainer>
    </SafeAreaView>
  );
}

const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: colors.background,
    },
    scrollContent: {
      paddingHorizontal: 20,
      paddingBottom: 40,
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingVertical: 12,
      marginBottom: 8,
    },
    headerCenter: {
      flex: 1,
      marginLeft: 12,
    },
    headerTitle: {
      fontSize: 20,
      fontWeight: '700',
      color: colors.text,
    },
    headerSubtitle: {
      fontSize: 12,
      color: colors.muted,
      marginTop: 2,
    },
    clearHeaderButton: {
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: 14,
      backgroundColor: colors.surfaceMuted,
    },
    clearHeaderText: {
      fontSize: 13,
      fontWeight: '600',
      color: colors.danger,
    },
    headerSpacer: {
      width: 42,
    },
    displayCard: {
      backgroundColor: colors.surface,
      borderRadius: 20,
      paddingHorizontal: 18,
      paddingVertical: 16,
      marginBottom: 16,
      borderWidth: 1,
      borderColor: colors.border,
      alignItems: 'center',
    },
    numberRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      width: '100%',
      minHeight: 48,
    },
    numberText: {
      fontSize: 32,
      fontWeight: '700',
      color: colors.text,
      letterSpacing: 1.5,
      textAlign: 'center',
      flex: 1,
    },
    placeholderText: {
      color: colors.placeholder,
      fontSize: 24,
      fontWeight: '500',
      letterSpacing: 0,
    },
    backspaceButton: {
      width: 40,
      height: 40,
      borderRadius: 20,
      backgroundColor: colors.surfaceMuted,
      alignItems: 'center',
      justifyContent: 'center',
      marginLeft: 8,
    },
    backspaceIcon: {
      fontSize: 18,
      color: colors.text,
      fontWeight: '600',
    },
    matchedLeadPill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      backgroundColor: colors.accentSoft,
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: 16,
      marginTop: 8,
      maxWidth: '90%',
    },
    matchedLeadIcon: {
      fontSize: 14,
    },
    matchedLeadName: {
      fontSize: 13,
      fontWeight: '600',
      color: colors.text,
      flexShrink: 1,
    },
    matchedBadge: {
      backgroundColor: colors.primary,
      paddingHorizontal: 6,
      paddingVertical: 2,
      borderRadius: 8,
    },
    matchedBadgeText: {
      fontSize: 10,
      fontWeight: '700',
      color: colors.onPrimary,
    },
    externalPill: {
      backgroundColor: colors.surfaceMuted,
      paddingHorizontal: 10,
      paddingVertical: 4,
      borderRadius: 12,
      marginTop: 8,
    },
    externalPillText: {
      fontSize: 12,
      color: colors.muted,
      fontWeight: '500',
    },
    hintText: {
      fontSize: 12,
      color: colors.placeholder,
      marginTop: 6,
    },
    keypadContainer: {
      alignItems: 'center',
      gap: 12,
      marginBottom: 20,
    },
    keypadRow: {
      flexDirection: 'row',
      justifyContent: 'center',
      gap: 24,
      width: '100%',
    },
    keyButton: {
      width: 70,
      height: 70,
      borderRadius: 35,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      alignItems: 'center',
      justifyContent: 'center',
    },
    keyButtonPressed: {
      backgroundColor: colors.accentSoft,
      transform: [{ scale: 0.94 }],
    },
    keyDigit: {
      fontSize: 26,
      fontWeight: '600',
      color: colors.text,
      lineHeight: 30,
    },
    keySub: {
      fontSize: 9,
      fontWeight: '700',
      color: colors.muted,
      letterSpacing: 1.5,
      marginTop: 1,
    },
    callRow: {
      alignItems: 'center',
      justifyContent: 'center',
      marginTop: 6,
      width: '100%',
    },
    callButton: {
      width: 66,
      height: 66,
      borderRadius: 33,
      backgroundColor: colors.success,
      alignItems: 'center',
      justifyContent: 'center',
      elevation: 4,
      shadowColor: colors.shadow,
      shadowOffset: { width: 0, height: 4 },
      shadowOpacity: 0.2,
      shadowRadius: 8,
    },
    callButtonDisabled: {
      backgroundColor: colors.disabled,
      opacity: 0.5,
      elevation: 0,
    },
    callButtonPressed: {
      transform: [{ scale: 0.92 }],
      opacity: 0.85,
    },
    callIcon: {
      fontSize: 26,
      color: '#FFFFFF',
    },
    draftsSection: {
      marginBottom: 20,
    },
    draftsHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginBottom: 10,
    },
    draftBadge: {
      backgroundColor: colors.warningSoft,
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: 10,
    },
    draftBadgeText: {
      fontSize: 11,
      fontWeight: '700',
      color: colors.warning,
    },
    draftCard: {
      backgroundColor: colors.surface,
      borderRadius: 14,
      padding: 14,
      borderWidth: 1,
      borderColor: colors.border,
      marginBottom: 8,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    draftInfo: {
      flex: 1,
    },
    draftName: {
      fontSize: 15,
      fontWeight: '600',
      color: colors.text,
    },
    draftSub: {
      fontSize: 12,
      color: colors.muted,
      marginTop: 2,
    },
    draftActions: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
    },
    continueButton: {
      backgroundColor: colors.primary,
      paddingHorizontal: 12,
      paddingVertical: 7,
      borderRadius: 10,
    },
    continueButtonText: {
      fontSize: 12,
      fontWeight: '700',
      color: colors.onPrimary,
    },
    discardButton: {
      paddingHorizontal: 8,
      paddingVertical: 7,
    },
    discardButtonText: {
      fontSize: 12,
      fontWeight: '600',
      color: colors.danger,
    },
    leadsSection: {
      marginTop: 4,
    },
    sectionTitle: {
      fontSize: 16,
      fontWeight: '700',
      color: colors.text,
    },
    sectionSubtitle: {
      fontSize: 12,
      color: colors.muted,
      marginTop: 2,
      marginBottom: 10,
    },
    leadsList: {
      gap: 8,
    },
    leadItem: {
      backgroundColor: colors.surface,
      borderRadius: 14,
      padding: 12,
      borderWidth: 1,
      borderColor: colors.border,
      flexDirection: 'row',
      alignItems: 'center',
    },
    leadItemSelected: {
      borderColor: colors.primary,
      backgroundColor: colors.accentSoft,
    },
    leadAvatar: {
      width: 38,
      height: 38,
      borderRadius: 19,
      backgroundColor: colors.surfaceMuted,
      alignItems: 'center',
      justifyContent: 'center',
      marginRight: 12,
    },
    leadAvatarText: {
      fontSize: 16,
      fontWeight: '700',
      color: colors.primary,
    },
    leadDetails: {
      flex: 1,
    },
    leadName: {
      fontSize: 14,
      fontWeight: '600',
      color: colors.text,
    },
    leadPhone: {
      fontSize: 12,
      color: colors.muted,
      marginTop: 2,
    },
    selectedPill: {
      backgroundColor: colors.primary,
      paddingHorizontal: 8,
      paddingVertical: 4,
      borderRadius: 8,
    },
    selectedPillText: {
      fontSize: 10,
      fontWeight: '700',
      color: colors.onPrimary,
    },
    emptyLeadsText: {
      fontSize: 13,
      color: colors.placeholder,
      textAlign: 'center',
      paddingVertical: 14,
    },
    incomingEnquiryButton: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 12,
      paddingVertical: 10,
      paddingHorizontal: 16,
      marginHorizontal: 20,
      marginBottom: 10,
    },
    incomingEnquiryButtonText: {
      fontSize: 13,
      fontWeight: '700',
      color: colors.primary,
    },
  });
