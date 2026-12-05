import React, { useEffect, useRef, useState } from 'react';
import {
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { router } from 'expo-router';
import CallstateModule, { type CallStateEvent } from '../../modules/callstate/src/CallstateModule';
import {
  hasCallLogPermission,
  scanAllRecentIncomingAndMissedCalls,
} from '../../modules/recording-sync/src';
import { useAppStyles, type AppColors } from '@/context/AppThemeContext';
import { useAuth } from '@/context/AuthContext';
import { isCallFlowScreenActive, useLeads } from '@/context/LeadContext';
import { isCallerCapable } from '@/services/capabilities';
import { syncDeviceEnquiryCalls } from '@/services/enquiryCalls';
import { normalizeIndianPhone10 } from '@/services/incomingCallSync';
import { scheduleIncomingCallSync } from '@/services/recordingSyncEngine';

type IncomingPrompt = {
  phone: string;
  leadId?: string;
  leadName?: string;
  callType: 'RECEIVED' | 'MISSED';
  startedAtIso: string;
  endedAtIso: string;
  durationSeconds: number;
};

function formatDurationLabel(sec: number): string {
  if (!sec || sec <= 0) return '0s';
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
}

export function IncomingCallBanner() {
  if (Platform.OS !== 'android') {
    return null;
  }
  return <AndroidIncomingCallBanner />;
}

function AndroidIncomingCallBanner() {
  const styles = useAppStyles(createStyles);
  const { user, token } = useAuth();
  const { leads, refresh } = useLeads();
  const leadsRef = useRef(leads);
  leadsRef.current = leads;

  const sawRingingRef = useRef(false);
  const sawOffhookRef = useRef(false);
  const ringingNumberRef = useRef<string | null>(null);
  const startedAtMsRef = useRef<number>(0);
  const [prompt, setPrompt] = useState<IncomingPrompt | null>(null);

  const canHandle = Boolean(user && token && !user.needs_onboarding && isCallerCapable(user));

  useEffect(() => {
    if (!canHandle || !user || !token) return;
    let active = true;
    let resolveTimer: ReturnType<typeof setTimeout> | null = null;

    try {
      const subscription = CallstateModule.addListener(
        'onCallStateChanged',
        (event: CallStateEvent) => {
          if (isCallFlowScreenActive()) {
            sawRingingRef.current = false;
            sawOffhookRef.current = false;
            ringingNumberRef.current = null;
            return;
          }

          const number = event.phoneNumber?.trim();
          if (event.state === 'RINGING') {
            sawRingingRef.current = true;
            sawOffhookRef.current = false;
            startedAtMsRef.current = Date.now();
            if (number && number.length >= 7) {
              ringingNumberRef.current = number;
            }
          } else if (event.state === 'OFFHOOK' && sawRingingRef.current) {
            sawOffhookRef.current = true;
            startedAtMsRef.current = Date.now();
            if (number && number.length >= 7) {
              ringingNumberRef.current = number;
            }
          } else if (event.state === 'IDLE') {
            const wasRinging = sawRingingRef.current;
            const wasAnswered = sawOffhookRef.current;
            const capturedNumber = ringingNumberRef.current || (number && number.length >= 7 ? number : null);
            const approxStartMs = startedAtMsRef.current || Date.now();
            const endedMs = Date.now();

            sawRingingRef.current = false;
            sawOffhookRef.current = false;
            ringingNumberRef.current = null;

            if (!wasRinging && !capturedNumber) return;

            // Allow Android CallLog ~1.2s to commit the ended incoming call entry
            if (resolveTimer) clearTimeout(resolveTimer);
            resolveTimer = setTimeout(() => {
              void (async () => {
                if (!active) return;
                let finalPhone = capturedNumber || '';
                let finalStartMs = approxStartMs;
                let finalEndMs = endedMs;
                let finalDuration = wasAnswered ? Math.max(1, Math.round((endedMs - approxStartMs) / 1000)) : 0;
                let finalCallType: 'RECEIVED' | 'MISSED' = wasAnswered ? 'RECEIVED' : 'MISSED';

                if (hasCallLogPermission()) {
                  try {
                    const recent = await scanAllRecentIncomingAndMissedCalls(endedMs - 180_000, 3);
                    const newest = recent[0];
                    if (newest && newest.phoneNumber && newest.endedAtMs >= approxStartMs - 15_000) {
                      finalPhone = newest.phoneNumber;
                      finalStartMs = newest.startedAtMs;
                      finalEndMs = newest.endedAtMs;
                      finalDuration = newest.durationSeconds;
                      finalCallType = newest.callType;
                    }
                  } catch {
                    // ignore CallLog lookup failure
                  }
                }

                if (!finalPhone || finalPhone.length < 7) return;
                const norm = normalizeIndianPhone10(finalPhone);
                const matchedLead = leadsRef.current.find(
                  (l) => normalizeIndianPhone10(l.phone) === norm && norm.length >= 7
                );

                if (matchedLead) {
                  // Known CRM lead called back — auto-sync call & recording immediately!
                  if (finalDuration > 0 || wasAnswered) {
                    scheduleIncomingCallSync({
                      userId: user.id,
                      token,
                      onSynced: () => {
                        if (active) void refresh().catch(() => {});
                      },
                    });
                  }
                  setPrompt({
                    phone: finalPhone,
                    leadId: matchedLead.id,
                    leadName: matchedLead.name,
                    callType: finalCallType,
                    startedAtIso: new Date(finalStartMs).toISOString(),
                    endedAtIso: new Date(finalEndMs).toISOString(),
                    durationSeconds: finalDuration,
                  });
                } else {
                  // New incoming/missed enquiry — auto-sync into Enquiries list right away
                  void syncDeviceEnquiryCalls({
                    userId: user.id,
                    token,
                    lookbackDays: 2,
                    uploadRecordings: true,
                  }).catch(() => {});
                  setPrompt({
                    phone: finalPhone,
                    callType: finalCallType,
                    startedAtIso: new Date(finalStartMs).toISOString(),
                    endedAtIso: new Date(finalEndMs).toISOString(),
                    durationSeconds: finalDuration,
                  });
                }
              })();
            }, 1200);
          }
        }
      );

      return () => {
        active = false;
        if (resolveTimer) clearTimeout(resolveTimer);
        subscription.remove();
      };
    } catch (e) {
      console.warn('Callstate listener could not be registered:', e);
    }
  }, [canHandle, user?.id, token, refresh]);

  if (!prompt) return null;

  const isKnownLead = Boolean(prompt.leadId);

  const handlePrimary = () => {
    const current = prompt;
    setPrompt(null);
    if (current.leadId) {
      router.push({
        pathname: '/lead-details' as never,
        params: { id: current.leadId },
      });
    } else {
      router.push('/(tabs)/enquiries' as never);
    }
  };

  const handleDismiss = () => {
    setPrompt(null);
  };

  return (
    <Modal
      transparent
      animationType="fade"
      visible={!!prompt}
      onRequestClose={handleDismiss}
    >
      <View style={styles.overlay}>
        <View style={styles.card}>
          <View style={styles.iconCircle}>
            <Text style={styles.phoneIcon}>
              {isKnownLead ? '↙️' : prompt.callType === 'MISSED' ? '📵' : '📥'}
            </Text>
          </View>
          <Text style={styles.title}>
            {isKnownLead
              ? 'Incoming Lead Callback'
              : prompt.callType === 'MISSED'
              ? 'Missed Enquiry Call'
              : 'New Enquiry Call'}
          </Text>
          {isKnownLead ? (
            <Text style={styles.subtitle}>
              <Text style={styles.highlightNumber}>{prompt.leadName}</Text> ({prompt.phone}) called back
              {prompt.durationSeconds > 0 ? ` • ${formatDurationLabel(prompt.durationSeconds)}` : ''}.
              {'\n'}Call &amp; recording are syncing to CRM automatically.
            </Text>
          ) : (
            <Text style={styles.subtitle}>
              {prompt.callType === 'MISSED' ? 'Missed call from ' : 'Incoming call from '}
              <Text style={styles.highlightNumber}>{prompt.phone}</Text>
              {prompt.durationSeconds > 0 ? ` (${formatDurationLabel(prompt.durationSeconds)})` : ''}.
              {'\n'}Added to your Enquiry Calls to listen, call back, or save outcome.
            </Text>
          )}

          <View style={styles.buttonRow}>
            <Pressable style={styles.dismissButton} onPress={handleDismiss}>
              <Text style={styles.dismissButtonText}>{isKnownLead ? 'Done' : 'Later'}</Text>
            </Pressable>
            <Pressable style={styles.registerButton} onPress={handlePrimary}>
              <Text style={styles.registerButtonText}>
                {isKnownLead ? 'View Lead' : 'Open Enquiries'}
              </Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    overlay: {
      flex: 1,
      backgroundColor: 'rgba(0, 0, 0, 0.45)',
      justifyContent: 'center',
      alignItems: 'center',
      padding: 20,
    },
    card: {
      backgroundColor: colors.surface,
      borderRadius: 18,
      padding: 24,
      width: '100%',
      maxWidth: 380,
      alignItems: 'center',
      shadowColor: '#000',
      shadowOffset: { width: 0, height: 4 },
      shadowOpacity: 0.15,
      shadowRadius: 12,
      elevation: 6,
    },
    iconCircle: {
      width: 52,
      height: 52,
      borderRadius: 26,
      backgroundColor: colors.accentSoft,
      alignItems: 'center',
      justifyContent: 'center',
      marginBottom: 14,
    },
    phoneIcon: {
      fontSize: 24,
    },
    title: {
      fontSize: 18,
      fontWeight: '700',
      color: colors.text,
      marginBottom: 8,
      textAlign: 'center',
    },
    subtitle: {
      fontSize: 14,
      color: colors.muted,
      textAlign: 'center',
      lineHeight: 20,
      marginBottom: 20,
    },
    highlightNumber: {
      color: colors.primary,
      fontWeight: '700',
    },
    buttonRow: {
      flexDirection: 'row',
      width: '100%',
      gap: 10,
    },
    dismissButton: {
      flex: 1,
      paddingVertical: 12,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: colors.border,
      alignItems: 'center',
    },
    dismissButtonText: {
      fontSize: 14,
      fontWeight: '600',
      color: colors.text,
    },
    registerButton: {
      flex: 1.3,
      paddingVertical: 12,
      borderRadius: 10,
      backgroundColor: colors.primary,
      alignItems: 'center',
    },
    registerButtonText: {
      fontSize: 14,
      fontWeight: '700',
      color: '#ffffff',
    },
  });
