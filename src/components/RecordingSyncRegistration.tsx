import { useEffect, useRef } from 'react';
import { AppState, Platform } from 'react-native';
import { router, usePathname } from 'expo-router';
import { useAuth } from '@/context/AuthContext';
import { isCallFlowScreenActive, useLeads } from '@/context/LeadContext';
import { isCallerCapable } from '@/services/capabilities';
import CallstateModule, { type CallStateEvent } from '../../modules/callstate/src/CallstateModule';
import {
  addSharedAudioListener,
  getInitialSharedAudio,
  isRecordingSyncNativeAvailable,
  type SharedAudioIntent,
} from '../../modules/recording-sync/src';
import {
  cancelScheduledSyncTimers,
  enqueueCallForRecordingSync,
  processPendingRecordingSync,
  refreshRecordingSyncSnapshot,
  registerCallFlowActivityChecker,
  scheduleIncomingCallSync,
} from '@/services/recordingSyncEngine';
import { syncDeviceEnquiryCalls } from '@/services/enquiryCalls';

/**
 * Global zero-lag background coordinator for OEM Call Recording Auto-Sync:
 * - Observes newly saved calls from LeadContext (decoupled from dialer/call-outcome)
 * - Never runs while an active call or dialer screen is in progress
 * - Auto-retries pending uploads when returning to the app
 * - Routes incoming Android "Share -> Vaani" audio files straight to /recording-sync
 */
export function RecordingSyncRegistration() {
  if (Platform.OS !== 'android') {
    return null;
  }
  return <AndroidRecordingSyncRegistration />;
}

function AndroidRecordingSyncRegistration() {
  const { user, token, loading } = useAuth();
  const { callHistory, refresh } = useLeads();
  const pathname = usePathname();

  const seenCallIdsRef = useRef<Set<string>>(new Set());
  const hydratedInitialRef = useRef(false);
  const lastUserIdRef = useRef<number | null>(null);
  const lastForegroundSyncMsRef = useRef<number>(0);
  const inboundSawRingingRef = useRef(false);
  const inboundSawOffhookRef = useRef(false);

  const canSync = Boolean(
    !loading &&
      user &&
      token &&
      !user.needs_onboarding &&
      isCallerCapable(user) &&
      isRecordingSyncNativeAvailable()
  );

  useEffect(() => {
    registerCallFlowActivityChecker(isCallFlowScreenActive);
    return () => {
      cancelScheduledSyncTimers();
    };
  }, []);

  // Reset tracked call IDs when user switches
  useEffect(() => {
    const uid = user?.id ?? null;
    if (lastUserIdRef.current !== uid) {
      lastUserIdRef.current = uid;
      seenCallIdsRef.current.clear();
      hydratedInitialRef.current = false;
    }
  }, [user?.id]);

  // Initial snapshot load & foreground auto-retry (also catches incoming callbacks received while backgrounded)
  useEffect(() => {
    if (!canSync || !user || !token) return;
    let active = true;

    const triggerBackgroundSync = () => {
      const now = Date.now();
      if (now - lastForegroundSyncMsRef.current < 15_000) return;
      lastForegroundSyncMsRef.current = now;
      void processPendingRecordingSync({
        userId: user.id,
        token,
        manual: false,
        includeIncoming: true,
      })
        .then((res) => {
          if (active && (res.incomingSynced > 0 || res.uploaded > 0)) {
            void refresh().catch(() => {});
          }
        })
        .catch(() => {});
      void syncDeviceEnquiryCalls({
        userId: user.id,
        token,
        lookbackDays: 3,
        uploadRecordings: true,
      }).catch(() => {});
    };

    void refreshRecordingSyncSnapshot(user.id).then((snap) => {
      if (!active) return;
      if (snap.config.autoSyncEnabled && (snap.syncReady || snap.callLogPermissionGranted)) {
        triggerBackgroundSync();
      }
    });

    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active' && !isCallFlowScreenActive()) {
        triggerBackgroundSync();
      }
    });

    // Observe answered incoming calls (RINGING -> OFFHOOK -> IDLE) when NOT inside outbound dialer flow
    let callSub: { remove: () => void } | null = null;
    try {
      callSub = CallstateModule.addListener('onCallStateChanged', (event: CallStateEvent) => {
        if (isCallFlowScreenActive()) {
          inboundSawRingingRef.current = false;
          inboundSawOffhookRef.current = false;
          return;
        }
        if (event.state === 'RINGING') {
          inboundSawRingingRef.current = true;
          inboundSawOffhookRef.current = false;
        } else if (event.state === 'OFFHOOK' && inboundSawRingingRef.current) {
          inboundSawOffhookRef.current = true;
        } else if (event.state === 'IDLE') {
          const wasIncomingRinging = inboundSawRingingRef.current;
          const answeredIncoming = inboundSawRingingRef.current && inboundSawOffhookRef.current;
          inboundSawRingingRef.current = false;
          inboundSawOffhookRef.current = false;
          if (answeredIncoming) {
            scheduleIncomingCallSync({
              userId: user.id,
              token,
              onSynced: () => {
                if (active) void refresh().catch(() => {});
              },
            });
          }
          if (wasIncomingRinging) {
            // Probe at +4s, +16s, and +45s so slow OEM recorders (MIUI/Poco, ODialer, Samsung)
            // finish flushing & indexing before matching/uploading incoming enquiry audio.
            for (const delayMs of [4000, 16000, 45000]) {
              setTimeout(() => {
                if (!active || isCallFlowScreenActive()) return;
                void syncDeviceEnquiryCalls({
                  userId: user.id,
                  token,
                  lookbackDays: 2,
                  uploadRecordings: true,
                })
                  .then((res) => {
                    if (active && (res.recordingsUploadedCount > 0 || res.existingCrmLeadsCount > 0)) {
                      void refresh().catch(() => {});
                    }
                  })
                  .catch(() => {});
              }, delayMs);
            }
          }
        }
      });
    } catch {
      // CallstateModule unavailable
    }

    return () => {
      active = false;
      sub.remove();
      callSub?.remove();
    };
  }, [canSync, user?.id, token, refresh]);

  // Detect brand-new saved calls appearing in callHistory and enqueue non-blocking recording sync
  useEffect(() => {
    if (!canSync || !user || !token) return;

    if (!hydratedInitialRef.current) {
      if (callHistory.length > 0) {
        callHistory.forEach((c) => seenCallIdsRef.current.add(c.id));
        hydratedInitialRef.current = true;
      }
      return;
    }

    const nowMs = Date.now();
    for (const item of callHistory) {
      if (seenCallIdsRef.current.has(item.id)) continue;
      seenCallIdsRef.current.add(item.id);
      if (item.hasRecording) continue;
      const callId = Number(item.id);
      if (!Number.isSafeInteger(callId) || callId <= 0) continue;

      const endedMs = new Date(item.calledAt).getTime();
      // Auto-enqueue freshly saved outbound calls (last 15 min) AND recently synced INBOUND calls (last 72h)
      const maxAgeMs = item.direction === 'INBOUND' ? 72 * 3600 * 1000 : 15 * 60 * 1000;
      if (!isNaN(endedMs) && nowMs - endedMs > maxAgeMs) continue;

      const startedAt =
        item.startedAt ||
        new Date(Math.max(0, (isNaN(endedMs) ? nowMs : endedMs) - (item.durationSeconds || 0) * 1000)).toISOString();

      void enqueueCallForRecordingSync({
        userId: user.id,
        token,
        callId,
        phone: item.phone,
        leadName: item.leadName,
        direction: item.direction || 'OUTBOUND',
        startedAt,
        endedAt: item.calledAt,
        durationSeconds: item.durationSeconds || 0,
      }).catch((err) => console.warn('RECORDING_SYNC: enqueue skipped:', err));
    }
  }, [canSync, user?.id, token, callHistory]);

  // Route incoming Android Share -> Vaani (audio/*) intents to /recording-sync
  useEffect(() => {
    if (!canSync) return;
    let active = true;
    const handleShared = (event: SharedAudioIntent | null) => {
      if (!active || !event?.uri) return;
      if (pathname === '/recording-sync') return;
      router.push('/recording-sync' as never);
    };
    const sub = addSharedAudioListener(handleShared);
    void getInitialSharedAudio().then(handleShared).catch(() => {});
    return () => {
      active = false;
      sub.remove();
    };
  }, [canSync, pathname]);

  return null;
}
