import { loadFollowUps, completeFollowUp, DashboardFollowUp } from '@/services/followUps';
import type { CounselorProgressSummary, InterestedDetails } from '@/types';
import React, {
  createContext,
  useContext,
  useCallback,
  useEffect,
  useMemo,
  useState,
  useRef,
} from 'react';
import { AppState } from 'react-native';
import { useAuth } from '@/context/AuthContext';

import {
  AvailableLead,
  CallHistory,
  Lead,
  LeadStatus,
} from '@/types';

import {
  ApiError,
  apiRequest,
} from '@/services/api';

import {
  getStoredToken,
  isCallerCapable,
} from '@/services/auth';

// --------------------------------------------------
// UPDATE DATA
// --------------------------------------------------

type UpdateLeadData = {
  status: LeadStatus;
  notes?: string;
  followUpDate?: string;
};

// --------------------------------------------------
// DJANGO API TYPE
// --------------------------------------------------

export type ApiLead = {
  service_code?: string;
  preferred_course?: string | null; preferred_course_custom?: string; interested_details?: InterestedDetails | null;
  counselor_progress?: CounselorProgressSummary | null;
  batch_id?: number | null;
  batch_name?: string;
  id: number;
  name: string;
  phone: string;
  email?: string;
  location?: string;
  college?: string;
  neet_status?: string;
  pcb_percentage?: string | number | null;
  preferred_intake?: string;
  source?: string;
  campaign?: string;
  status: string;
  status_display?: string;
  assigned_caller?: number | null;
  assigned_caller_name?: string | null;
  assigned_at?: string | null;
  notes?: string;
  created_at: string;
  updated_at: string;
};

// --------------------------------------------------
// STATUS MAPPING
// --------------------------------------------------

function mapApiStatus(
  status: string
): LeadStatus {
  switch (status) {
    case 'PENDING':
      return 'pending';

    case 'CALLED':
      return 'called';

    case 'INTERESTED':
      return 'interested';

    case 'NOT_INTERESTED':
      return 'not_interested';

    case 'NO_ANSWER':
      return 'no_answer';

    case 'BUSY':
      return 'busy';

    case 'CONVERTED': return 'converted';
    case 'FOLLOW_UP_REQUIRED': return 'follow_up_required';
    case 'CALL_BACK':
      return 'call_back';

    case 'FORWARDED_CALLS':
      return 'forwarded_calls';
    case 'NO_CANDIDATE':
      return 'no_candidate';
    case 'DISCONNECTED':
      return 'disconnected';
    case 'ADMISSION_DONE':
      return 'admission_done';
    case 'ALL_WAITING':
      return 'all_waiting';
    case 'NOT_REACHABLE':
      return 'not_reachable';
    case 'RINGING':
      return 'ringing';
    case 'ADMISSION_DONE_BY_OTHER_CONSULTANCY':
      return 'admission_done_by_other_consultancy';
    case 'B2B':
      return 'b2b';

    case 'WRONG_NUMBER':
      return 'wrong_number';

    default:
      return 'pending';
  }
}

// --------------------------------------------------
// API → APP LEAD
// --------------------------------------------------

export function mapApiLead(
  lead: ApiLead
): Lead {
  return {
    preferredCourse: lead.preferred_course, preferredCourseCustom: lead.preferred_course_custom, interestedDetails: lead.interested_details,
    counselorProgress: lead.counselor_progress ?? null,
    id: String(lead.id),
    batchId: lead.batch_id,
    serviceCode: lead.service_code,
    batchName: lead.batch_name || "Unbatched leads",
    name: lead.name,
    phone: lead.phone,
    status: mapApiStatus(lead.status),
    notes: lead.notes || undefined,
    createdAt: lead.created_at,
  };
}

// --------------------------------------------------
// API AVAILABLE LEAD TYPE & MAPPING
// --------------------------------------------------

type ApiAvailableLead = {
  id: number;
  name: string;
  service?: {
    id: number;
    name: string;
    code: string;
    description?: string;
  } | null;
  source?: string;
  campaign?: string;
  status?: string;
  status_display?: string;
  phone_masked?: string;
  queue_category?: string;
  queue_priority?: number;
  created_at: string;
};

function mapApiAvailableLead(
  item: ApiAvailableLead
): AvailableLead {
  return {
    id: String(item.id),
    name: item.name,
    phoneMasked: item.phone_masked,
    service: item.service
      ? {
          id: item.service.id,
          name: item.service.name,
          code: item.service.code,
          description: item.service.description,
        }
      : null,
    source: item.source,
    campaign: item.campaign,
    status: item.status,
    statusDisplay: item.status_display,
    queueCategory: item.queue_category,
    queuePriority: item.queue_priority,
    createdAt: item.created_at,
  };
}

// --------------------------------------------------
// CONTEXT TYPE
// --------------------------------------------------

type LeadContextType = {
  refresh: () => Promise<void>;
  refreshing: boolean;
  refreshError: string | null;
  leads: Lead[];
  dashboardFollowUps: DashboardFollowUp[];
  completeFollowUp: (id: number) => Promise<void>;
  removeResolvedFollowUps: (ids: number[]) => void;
  availableLeads: AvailableLead[];
  loadingAvailable: boolean;
  availableError: string | null;
  refreshAvailableLeads: () => Promise<void>;
  claimLead: (leadId: string) => Promise<Lead>;
  releaseClaim: (leadId: string) => Promise<void>;
  markCallStarted: (leadId: string) => Promise<void>;

  updateLead: (
    id: string,
    data: UpdateLeadData
  ) => void;

  markLeadCompleted: (
    leadId: string,
    status: LeadStatus,
    notes?: string,
    followUpDate?: string
  ) => void;

  callHistory: CallHistory[];

  addCallHistory: (
    call: CallHistory
  ) => void;

  getNextPendingLead: (
    currentLeadId?: string
  ) => Lead | undefined;

  getUpcomingFollowUps: () => Lead[];

  getOverdueFollowUps: () => Lead[];
};

// --------------------------------------------------
// CONTEXT
// --------------------------------------------------

const LeadContext =
  createContext<LeadContextType | undefined>(
    undefined
  );

// --------------------------------------------------
// PROVIDER
// --------------------------------------------------

let callFlowActiveDepth = 0;
export function setCallFlowScreenActive(active: boolean) {
  callFlowActiveDepth = Math.max(0, callFlowActiveDepth + (active ? 1 : -1));
}
export function isCallFlowScreenActive() {
  return callFlowActiveDepth > 0;
}

export function LeadProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const { token: sessionToken, user } = useAuth();
  const [dashboardFollowUps, setDashboardFollowUps] = useState<DashboardFollowUp[]>([]);
  const [leads, setLeads] =
    useState<Lead[]>([]);

  const [availableLeads, setAvailableLeads] =
    useState<AvailableLead[]>([]);
  const [loadingAvailable, setLoadingAvailable] =
    useState(false);
  const [availableError, setAvailableError] =
    useState<string | null>(null);

  const [callHistory, setCallHistory] =
    useState<CallHistory[]>([]);

  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const refreshRef = useRef<() => Promise<void>>(async () => {});
  const refresh = useCallback(() => refreshRef.current(), []);
  const resolvedIds = useRef(new Set<number>());
  const localCompletedRef = useRef<Map<string, { status: LeadStatus; timestamp: number }>>(new Map());
  const mutationVersionRef = useRef(0);

  const markLeadCompleted = useCallback((
    leadId: string,
    status: LeadStatus,
    notes?: string,
    followUpDate?: string
  ) => {
    if (!leadId) return;
    mutationVersionRef.current += 1;
    localCompletedRef.current.set(String(leadId), { status, timestamp: Date.now() });

    setLeads((currentLeads) =>
      currentLeads.map((lead) => {
        if (lead.id !== String(leadId)) {
          return lead;
        }
        return {
          ...lead,
          status,
          notes: notes !== undefined ? notes : lead.notes,
          followUpDate: followUpDate !== undefined ? followUpDate : lead.followUpDate,
        };
      })
    );
  }, []);
  useEffect(() => {
    let cancelled = false;
    let inFlight: Promise<void> | null = null;
    let inFlightVersion = -1;
    let lastCompletedVersion = -1;
    let lastCompletedAt = 0;
    let reloadRequested = false;
    resolvedIds.current.clear();
    setDashboardFollowUps([]);
    setLeads([]);
    setCallHistory([]);
    setAvailableLeads([]);
    const performLoad = async () => {
      if (!sessionToken || !isCallerCapable(user)) return;
      const startVersion = mutationVersionRef.current;
      inFlightVersion = startVersion;
      setRefreshing(true);
      setRefreshError(null);
      setAvailableError(null);
      try {
        const [leadResponse, historyResponse, availableResponse, followUpResponse, dueFollowUpResponse] = await Promise.all([
          apiRequest<ApiLead[]>('/mobile/leads/', { token: sessionToken }),
          apiRequest<Array<{
            id: number; lead: number | null; lead_name: string | null; lead_phone: string | null;
            phone_number: string; duration_seconds: number; followup?: { scheduled_at: string; status: string } | null;
            selected_course?: string | null; selected_course_custom?: string; expected_admission_year?: number | null;
            course_classification?: string; outcome_points?: number; whatsapp_message?: string;
            outcome: string; notes: string; started_at: string; ended_at: string | null;
            direction?: 'OUTBOUND' | 'INBOUND';
            has_recording?: boolean; recording_duration_seconds?: number | null;
          }>>('/calls/mine/', { token: sessionToken }),
          apiRequest<ApiAvailableLead[]>('/mobile/leads/available/?category=WEBSITE', { token: sessionToken }).catch((err) => {
            console.warn('Failed to load available website leads:', err);
            return [] as ApiAvailableLead[];
          }),
          loadFollowUps(sessionToken),
          loadFollowUps(sessionToken, true),
        ]);
        if (cancelled) return;
        const followUpByLead = new Map<number, DashboardFollowUp>();
        for (const item of followUpResponse) {
          if (item.lead != null && !followUpByLead.has(item.lead)) {
            followUpByLead.set(item.lead, item);
          }
        }
        setLeads(leadResponse.map(lead => {
          const pending = followUpByLead.get(lead.id);
          const mapped = { ...mapApiLead(lead), followUpDate: pending?.scheduled_at };
          const localUpdate = localCompletedRef.current.get(mapped.id);
          if (localUpdate) {
            const serverUpdatedAt = new Date(lead.updated_at).getTime();
            if (!isNaN(serverUpdatedAt) && serverUpdatedAt > localUpdate.timestamp) {
              localCompletedRef.current.delete(mapped.id);
            } else if (mapped.status === 'pending' && localUpdate.status !== 'pending') {
              mapped.status = localUpdate.status;
            }
          }
          return mapped;
        }));
        setDashboardFollowUps(dueFollowUpResponse.filter(item => !resolvedIds.current.has(item.id)));
        // This completed refresh is newer than every successful local mutation.
        resolvedIds.current.clear();
        setCallHistory(historyResponse.map(call => ({
          id: String(call.id), leadId: call.lead == null ? '' : String(call.lead), leadName: call.lead_name || call.phone_number || 'External call',
          phone: call.phone_number || call.lead_phone || '', isExternal: call.lead == null,
          direction: call.direction === 'INBOUND' ? 'INBOUND' : 'OUTBOUND',
          durationSeconds: call.duration_seconds, followUpDate: call.followup?.scheduled_at, followUpStatus: call.followup?.status, outcome: mapApiStatus(call.outcome),
          selectedCourse: call.selected_course, customCourse: call.selected_course_custom, admissionYear: call.expected_admission_year,
          courseClassification: call.course_classification, outcomePoints: call.outcome_points, whatsappMessage: call.whatsapp_message,
          notes: call.notes, startedAt: call.started_at, calledAt: call.ended_at || call.started_at,
          hasRecording: Boolean(call.has_recording),
          recordingDurationSeconds: call.recording_duration_seconds ?? undefined,
        })));
        setAvailableLeads(
          availableResponse
            .filter(item => (item.queue_category ? item.queue_category === 'WEBSITE' : true))
            .map(mapApiAvailableLead)
        );
        lastCompletedVersion = startVersion;
        lastCompletedAt = Date.now();
      } catch (error) {
        if (!cancelled) setRefreshError('Could not refresh. Check your connection and try again.');
      } finally { if (!cancelled && !reloadRequested) setRefreshing(false); }
    };
    const loadData = (): Promise<void> => {
      if (inFlight) {
        if (mutationVersionRef.current > inFlightVersion) {
          reloadRequested = true;
        }
        return inFlight;
      }
      if (
        lastCompletedAt > 0 &&
        mutationVersionRef.current === lastCompletedVersion &&
        Date.now() - lastCompletedAt < 15_000
      ) {
        return Promise.resolve();
      }
      inFlight = (async () => {
        do { reloadRequested = false; await performLoad(); }
        while (reloadRequested && !cancelled);
      })().finally(() => { inFlight = null; });
      return inFlight;
    };
    refreshRef.current = loadData;
    void loadData();
    const subscription = AppState.addEventListener('change', state => {
      // Do not trigger a 5-endpoint background refresh when returning from the native
      // Android Phone app directly into /dialer or /call-outcome.
      if (state === 'active' && callFlowActiveDepth === 0) void loadData();
    });
    return () => { cancelled = true; subscription.remove(); };
  }, [sessionToken, user?.role, user?.capabilities?.caller]);

  const removeResolvedFollowUps = useCallback((ids: number[]) => {
    if (!ids.length) return;
    mutationVersionRef.current += 1;
    ids.forEach(id => resolvedIds.current.add(id));
    setDashboardFollowUps(items => items.filter(item => !ids.includes(item.id)));
  }, []);
  const finishFollowUp = useCallback(async (id: number) => {
    if (!sessionToken) throw new Error('Please sign in again.');
    await completeFollowUp(sessionToken, id);
    removeResolvedFollowUps([id]);
    void refresh();
  }, [sessionToken, removeResolvedFollowUps, refresh]);

  // ------------------------------------------------
  // UPDATE LEAD
  // ------------------------------------------------

  const updateLead = useCallback(async (
    id: string,
    data: UpdateLeadData
  ) => {
    mutationVersionRef.current += 1;
    localCompletedRef.current.set(String(id), { status: data.status, timestamp: Date.now() });

    // ----------------------------------------------
    // UPDATE UI IMMEDIATELY
    // ----------------------------------------------

    setLeads(
      (currentLeads) =>
        currentLeads.map(
          (lead) => {
            if (lead.id !== id) {
              return lead;
            }

            return {
              ...lead,
              status: data.status,
              notes: data.notes,
              followUpDate:
                data.followUpDate,
            };
          }
        )
    );

    // ----------------------------------------------
    // UPDATE DJANGO
    // ----------------------------------------------

    try {
      const token =
        await getStoredToken();

      if (!token) {
        return;
      }

      const backendStatus =
        data.status
          .toUpperCase();

      await apiRequest(
        `/mobile/leads/${id}/update/`,
        {
          method: 'PATCH',
          token,
          body: {
            status:
              backendStatus,
            notes:
              data.notes ?? '',
          },
        }
      );

      console.log(
        `Student ${id} updated successfully.`
      );
    } catch (error) {
      console.error(
        'LEAD UPDATE ERROR:',
        error
      );
    }
  }, []);

  // ------------------------------------------------
  // ADD CALL HISTORY
  // ------------------------------------------------

  const addCallHistory = useCallback((
    call: CallHistory
  ) => {
    mutationVersionRef.current += 1;
    setCallHistory(
      (currentHistory) => [
        call,
        ...currentHistory.filter(item => item.id !== call.id),
      ]
    );
  }, []);

  // ------------------------------------------------
  // GET NEXT PENDING LEAD
  // ------------------------------------------------

  const getNextPendingLead = useCallback((
    currentLeadId?: string
  ) => {
    const currentIndex =
      currentLeadId
        ? leads.findIndex(
            (lead) =>
              lead.id ===
              currentLeadId
          )
        : -1;

    const nextLead =
      leads.find(
        (lead, index) =>
          index >
            currentIndex &&
          lead.status ===
            'pending' &&
          !localCompletedRef.current.has(lead.id)
      );

    if (nextLead) {
      return nextLead;
    }

    return leads.find(
      (lead, index) =>
        index < currentIndex &&
        lead.status ===
          'pending' &&
        lead.id !==
          currentLeadId &&
        !localCompletedRef.current.has(lead.id)
    );
  }, [leads]);

  // ------------------------------------------------
  // GET UPCOMING FOLLOW-UPS
  // ------------------------------------------------

  const getUpcomingFollowUps =
    () => {
      const today =
        new Date();

      today.setHours(
        0,
        0,
        0,
        0
      );

      return leads
        .filter((lead) => {
          if (
            !lead.followUpDate
          ) {
            return false;
          }

          const followUpDate =
            new Date(
              lead.followUpDate
            );

          followUpDate.setHours(
            0,
            0,
            0,
            0
          );

          return (
            followUpDate >=
              today
          );
        })
        .sort(
          (a, b) =>
            new Date(
              a.followUpDate!
            ).getTime() -
            new Date(
              b.followUpDate!
            ).getTime()
        );
    };

  // ------------------------------------------------
  // GET OVERDUE FOLLOW-UPS
  // ------------------------------------------------

  const getOverdueFollowUps =
    () => {
      const today =
        new Date();

      today.setHours(
        0,
        0,
        0,
        0
      );

      return leads
        .filter((lead) => {
          if (
            !lead.followUpDate
          ) {
            return false;
          }

          const followUpDate =
            new Date(
              lead.followUpDate
            );

          followUpDate.setHours(
            0,
            0,
            0,
            0
          );

          return (
            followUpDate <
              today
          );
        })
        .sort(
          (a, b) =>
            new Date(
              a.followUpDate!
            ).getTime() -
            new Date(
              b.followUpDate!
            ).getTime()
        );
    };

  // ------------------------------------------------
  // REFRESH AVAILABLE LEADS
  // ------------------------------------------------

  const refreshAvailableLeads = async () => {
    const token = sessionToken || (await getStoredToken());
    if (!token || !isCallerCapable(user)) return;
    setLoadingAvailable(true);
    setAvailableError(null);
    try {
      const response = await apiRequest<ApiAvailableLead[]>(
        '/mobile/leads/available/?category=WEBSITE',
        { token }
      );
      setAvailableLeads(
        response
          .filter(item => (item.queue_category ? item.queue_category === 'WEBSITE' : true))
          .map(mapApiAvailableLead)
      );
    } catch (error) {
      console.error('REFRESH AVAILABLE LEADS ERROR:', error);
      setAvailableError('Could not load available leads. Pull to refresh.');
    } finally {
      setLoadingAvailable(false);
    }
  };

  // ------------------------------------------------
  // CLAIM AVAILABLE LEAD
  // ------------------------------------------------

  const claimLead = async (leadId: string): Promise<Lead> => {
    const token = sessionToken || (await getStoredToken());
    if (!token) {
      throw new Error('Not authenticated');
    }

    try {
      const response = await apiRequest<{
        claimed_by: number;
        claimed_at: string;
        lead: ApiLead;
      }>(`/mobile/leads/${leadId}/claim/`, {
        method: 'POST',
        token,
      });

      const claimedLead: Lead = {
        ...mapApiLead(response.lead),
        isClaimed: true,
      };
      mutationVersionRef.current += 1;
      setLeads((prev) => [claimedLead, ...prev.filter((l) => l.id !== claimedLead.id)]);
      setAvailableLeads((prev) => prev.filter((l) => l.id !== leadId));
      return claimedLead;
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        setAvailableLeads((prev) => prev.filter((l) => l.id !== leadId));
      }
      throw error;
    }
  };

  // ------------------------------------------------
  // MARK CALL STARTED (OFFHOOK REACHED)
  // ------------------------------------------------

  const markCallStarted = async (leadId: string): Promise<void> => {
    const token = sessionToken || (await getStoredToken());
    if (!token) throw new Error('No authenticated session');

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    try {
      await apiRequest<{ call_started: boolean; lead_id: number }>(
        `/mobile/leads/${leadId}/call-started/`,
        {
          method: 'POST',
          signal: controller.signal,
          token,
        }
      );
      console.log(`[LeadContext] Call started marked on backend for lead ${leadId}`);
    } catch (error) {
      throw error;
    } finally { clearTimeout(timeout); }
  };

  // ------------------------------------------------
  // RELEASE CLAIMED LEAD
  // ------------------------------------------------

  const releaseClaim = async (leadId: string): Promise<void> => {
    const token = sessionToken || (await getStoredToken());
    if (!token) return;

    try {
      await apiRequest<{ released?: boolean; status: string; lead_id: number; message: string }>(
        `/mobile/leads/${leadId}/release-claim/`,
        {
          method: 'POST',
          token,
        }
      );
    } catch (error) {
      console.warn('RELEASE CLAIM ERROR:', error);
    } finally {
      mutationVersionRef.current += 1;
      setLeads((prev) => prev.filter((l) => l.id !== leadId));
      void refreshAvailableLeads();
    }
  };

  // ------------------------------------------------
  // CONTEXT VALUE
  // ------------------------------------------------

  const value =
    useMemo(
      () => ({
        refresh,
        refreshing,
        refreshError,
        leads,
        dashboardFollowUps,
        completeFollowUp: finishFollowUp,
        removeResolvedFollowUps,
        availableLeads,
        loadingAvailable,
        availableError,
        refreshAvailableLeads,
        claimLead,
        releaseClaim,
        markCallStarted,
        updateLead,
        markLeadCompleted,
        callHistory,
        addCallHistory,
        getNextPendingLead,
        getUpcomingFollowUps,
        getOverdueFollowUps,
      }),
      [
        refresh,
        refreshing,
        refreshError,
        leads,
        markLeadCompleted,
        getNextPendingLead,
        dashboardFollowUps,
        availableLeads,
        loadingAvailable,
        availableError,
        callHistory,
        claimLead,
        releaseClaim,
        markCallStarted,
      ]
    );

  return (
    <LeadContext.Provider
      value={value}
    >
      {children}
    </LeadContext.Provider>
  );
}

// --------------------------------------------------
// HOOK
// --------------------------------------------------

export function useLeads() {
  const context =
    useContext(
      LeadContext
    );

  if (!context) {
    throw new Error(
      'useLeads must be used inside LeadProvider'
    );
  }

  return context;
}
