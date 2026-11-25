import { useEffect, useRef } from 'react';
import { AppState, Platform } from 'react-native';
import { router, usePathname } from 'expo-router';
import { useAuth } from '@/context/AuthContext';
import { isCallFlowScreenActive, useLeads } from '@/context/LeadContext';
import { isCallerCapable } from '@/services/capabilities';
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
} from '@/services/recordingSyncEngine';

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
  const { callHistory } = useLeads();
  const pathname = usePathname();

  const seenCallIdsRef = useRef<Set<string>>(new Set());
  const hydratedInitialRef = useRef(false);
  const lastUserIdRef = useRef<number | null>(null);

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

  // Initial snapshot load & foreground auto-retry (never during active calls)
  useEffect(() => {
    if (!canSync || !user || !token) return;
    let active = true;

    void refreshRecordingSyncSnapshot(user.id).then((snap) => {
      if (!active) return;
      if (snap.config.autoSyncEnabled && snap.config.folderUri && snap.pendingCount > 0) {
        void processPendingRecordingSync({ userId: user.id, token, manual: false }).catch(() => {});
      }
    });

    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active' && !isCallFlowScreenActive()) {
        void processPendingRecordingSync({ userId: user.id, token, manual: false }).catch(() => {});
      }
    });

    return () => {
      active = false;
      sub.remove();
    };
  }, [canSync, user?.id, token]);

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
      // Only auto-enqueue freshly saved calls from the last 15 minutes
      if (!isNaN(endedMs) && nowMs - endedMs > 15 * 60 * 1000) continue;

      const startedAt =
        item.startedAt ||
        new Date(Math.max(0, (isNaN(endedMs) ? nowMs : endedMs) - (item.durationSeconds || 0) * 1000)).toISOString();

      void enqueueCallForRecordingSync({
        userId: user.id,
        token,
        callId,
        phone: item.phone,
        leadName: item.leadName,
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
