import { apiRequest } from './api';
import { isCallerCapable, isCounselorCapable, isDualRole, isAdminCapable, type UserCapabilities } from './capabilities';

/** Counselor workflow API + pure helpers. Counselors never touch caller outcomes, course or year. */

export type CounselorAvailability = 'ONLINE' | 'CHECKED_IN' | 'ON_LEAVE' | 'OFFLINE';

export type CounselorOption = {
  id: number;
  name: string;
  initials: string;
  designation?: string;
  availability: CounselorAvailability;
  availability_label: string;
  active_leads: number;
};

export type EligibleCaller = {
  id: number;
  name: string;
  username: string;
  phone: string;
  designation: string;
};

export type CreateLeadPayload = {
  phone: string;
  name?: string;
  assigned_caller_id?: number | null;
  email?: string;
  location?: string;
  college?: string;
  neet_status?: string;
  pcb_percentage?: string | number;
  preferred_intake?: string;
  preferred_course?: string;
  preferred_course_custom?: string;
  notes?: string;
  source?: string;
};

export type CreateLeadResult = {
  success: boolean;
  message: string;
  lead: {
    id: number;
    name: string;
    phone: string;
    status: string;
    status_display: string;
    assigned_caller_id: number | null;
    assigned_caller_name: string | null;
    created_at: string;
  };
};

export type BatchCreateLeadItem = {
  phone: string;
  name?: string;
  preferred_course?: string;
  preferred_course_custom?: string;
  notes?: string;
  source?: string;
  assigned_caller_id?: number | null;
};

export type BatchCreateLeadsPayload = {
  leads: BatchCreateLeadItem[];
  assigned_caller_id?: number | null;
  preferred_course?: string;
  preferred_course_custom?: string;
  source?: string;
};

export type BatchCreateLeadsResult = {
  success: boolean;
  total: number;
  created_count: number;
  failed_count: number;
  results: {
    phone: string;
    normalized_phone?: string;
    success: boolean;
    error?: string;
    lead?: {
      id: number;
      name: string;
      phone: string;
      status: string;
      status_display: string;
      assigned_caller_id: number | null;
      assigned_caller_name: string | null;
      created_at: string;
    };
  }[];
};

export type DuplicateCheckItem = {
  exists: boolean;
  valid: boolean;
  lead_id?: number | null;
  name?: string;
  assigned_caller_name?: string | null;
  can_view?: boolean;
};

export type DuplicateCheckResult = {
  results: Record<string, DuplicateCheckItem>;
};

export type CounselorCreatedLeadSummary = {
  id: number;
  name: string;
  phone: string;
  status: string;
  status_display: string;
  assigned_caller_id: number | null;
  assigned_caller_name: string | null;
  course_label: string;
  location: string;
  created_at: string;
};

export type CounselorCreatedLeadAssignmentHistory = {
  id: number;
  previous_caller_id: number | null;
  previous_caller_name: string | null;
  new_caller_id: number | null;
  new_caller_name: string | null;
  assigned_by_id: number | null;
  assigned_by_name: string | null;
  assigned_at: string;
  reason: string;
};

export type CounselorCreatedLeadDetail = {
  id: number;
  name: string;
  phone: string;
  email: string;
  location: string;
  college: string;
  neet_status: string;
  pcb_percentage: string | null;
  preferred_intake: string;
  preferred_course: string | null;
  preferred_course_custom: string;
  course_label: string;
  status: string;
  status_display: string;
  source: string;
  campaign: string;
  service: string;
  notes: string;
  assigned_caller_id: number | null;
  assigned_caller_name: string | null;
  assigned_caller_phone: string;
  assigned_at: string | null;
  created_at: string;
  updated_at: string;
  assignment_history: CounselorCreatedLeadAssignmentHistory[];
};

export type ReassignLeadResult = {
  success: boolean;
  message: string;
  lead: {
    id: number;
    assigned_caller_id: number;
    assigned_caller_name: string;
    assigned_at: string;
  };
};

export type CounselorAssignment = {
  id: number;
  counselor_id: number;
  counselor_name: string;
  counselor_initials: string;
  forwarded_at: string;
  forwarded_by_name: string;
};

export type CallerVisibleCounselorNote = {
  id: number;
  content: string;
  body: string;
  author_name: string;
  counselor_name: string;
  kind: 'CALL' | 'MESSAGE' | 'NOTE';
  kind_display: string;
  duration_seconds: number;
  call_started_at?: string | null;
  created_at: string;
};

export type CallerVisibleAdmissionRequest = {
  id: number;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  status_display: string;
  message: string;
  counselor_name: string;
  reviewed_at: string | null;
  created_at: string;
};

export type LeadCounselorState = {
  lead_id: number;
  lead_status?: string;
  lead_status_display?: string;
  assignment: CounselorAssignment | null;
  can_forward: boolean;
  reason: string;
  counselor_contact_status?: CounselorContactStatus;
  counselor_contact_status_display?: string;
  last_contacted_at?: string | null;
  last_call_duration?: number | null;
  counselor_call_count?: number;
  counselor_message_count?: number;
  has_pending_admission_request?: boolean;
  latest_admission_request_status?: 'PENDING' | 'APPROVED' | 'REJECTED' | null;
  latest_admission_request_status_display?: string | null;
  admission_requests?: CallerVisibleAdmissionRequest[];
  counselor_notes?: CallerVisibleCounselorNote[];
};

export type CounselorContactStatus = 'PENDING' | 'CONTACTED' | 'CONTACTED_BY_MESSAGE';

export type CounselorLeadSummary = {
  id: number;
  name: string;
  phone: string;
  status: string;
  status_display: string;
  source: string;
  location: string;
  course_label: string;
  expected_admission_year: number | null;
  caller_name: string;
  forwarded_at: string;
  counselled: boolean | null;
  counselor_contact_status: CounselorContactStatus;
  last_contacted_at: string | null;
  last_call_duration: number | null;
  counselor_call_count: number;
  counselor_message_count?: number;
};

export type CounselorActivity = { type: string; lead_id: number; lead_name: string; text: string; at: string };

export type CounselorDashboard = {
  counselor: { id: number; name: string; initials: string; can_contact_via_message?: boolean };
  stats: {
    forwarded_leads: number;
    assigned_leads?: number;
    pending_leads?: number;
    contacted_leads?: number;
    contacted_by_message?: number;
    today_contacted: number;
    pending_counselling: number;
    admission_requests: number;
  };
  recent_leads: CounselorLeadSummary[];
  activity: CounselorActivity[];
};

export type CounselorNote = {
  id: number;
  kind: 'CALL' | 'NOTE' | 'MESSAGE';
  kind_display: string;
  body: string;
  counselor_name: string;
  duration_seconds: number;
  call_started_at: string | null;
  created_at: string;
};

export type AdmissionRequestItem = {
  id: number;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  status_display: string;
  message: string;
  review_note: string;
  reviewed_at: string | null;
  created_at: string;
};

export type CounselorLeadDetail = {
  lead: {
    id: number; name: string; phone: string; email: string; location: string; college: string; source: string;
    campaign: string; service: string; preferred_intake: string; status: string; status_display: string;
    notes: string; created_at: string;
    counselor_contact_status?: CounselorContactStatus;
    last_contacted_at?: string | null;
    last_call_duration?: number | null;
    counselor_call_count?: number;
    counselor_message_count?: number;
  };
  counselor_contact_status: CounselorContactStatus;
  last_contacted_at: string | null;
  last_call_duration: number | null;
  counselor_call_count: number;
  counselor_message_count?: number;
  interested: {
    call_id: number; course_label: string; expected_admission_year: number | null; recorded_at: string;
  } | null;
  caller: { id: number | null; name: string; forwarded_by_name: string };
  assignment: CounselorAssignment;
  calls: {
    id: number; outcome: string; outcome_display: string; notes: string; caller_name: string;
    started_at: string; duration_seconds: number; course_label: string; expected_admission_year: number | null;
  }[];
  counsellings: { id: number; type_display: string; notes: string; course: string; college: string; caller_name: string; conducted_at: string }[];
  counselor_notes: CounselorNote[];
  admission_requests: AdmissionRequestItem[];
  has_pending_admission_request: boolean;
  permissions: { can_edit_lead: false; can_forward: false; can_contact_via_message?: boolean };
};

export type CounselorCallTiming = { started_at: string; ended_at: string; duration_seconds: number };

export function isCounselor(user?: { role?: string | null; capabilities?: UserCapabilities | null } | null): boolean {
  return isCounselorCapable(user);
}

/** Admins land in Admin Portal; Counselors land in their own workspace; callers and dual-role keep '/employee'. */
export function homeRouteFor(user?: { role?: string | null; capabilities?: UserCapabilities | null; needs_onboarding?: boolean } | null): '/admin' | '/counselor' | '/employee' {
  if (isAdminCapable(user) && !user?.needs_onboarding) {
    return '/admin';
  }
  return isCounselorCapable(user) && !isCallerCapable(user) && !user?.needs_onboarding ? '/counselor' : '/employee';
}

/** Routes an admin may open in the admin portal. */
export const ADMIN_ROUTES = ['/admin', '/admin/index', '/admin/performance', '/admin/notices', '/admin/notifications'];

/** Routes a counselor may open: their workspace plus shared employee/account screens. */
export const COUNSELOR_ROUTES = ['/counselor', '/counselor/index', '/counselor/add-lead', '/counselor/quick-capture', '/counselor/leads', '/counselor/more',
  '/counselor-lead', '/counselor-note', '/counselor-created-lead'];

/** Mirrors the backend rule; the server remains the authority. */
export function canOfferForward(user: { role?: string | null; capabilities?: UserCapabilities | null } | null | undefined, outcome: string, leadId: number | null | undefined): boolean {
  const norm = (outcome || '').toUpperCase();
  return isCallerCapable(user) && (norm === 'INTERESTED' || norm === 'B2B') && leadId != null;
}

export function availabilityTone(availability: CounselorAvailability): 'success' | 'warning' | 'danger' | 'muted' {
  if (availability === 'ONLINE') return 'success';
  if (availability === 'CHECKED_IN') return 'warning';
  if (availability === 'ON_LEAVE') return 'danger';
  return 'muted';
}

export function contactStatusTone(status?: CounselorContactStatus | string | null): 'warning' | 'success' | 'info' {
  const s = (status || '').toUpperCase();
  if (s === 'CONTACTED') return 'success';
  if (s === 'CONTACTED_BY_MESSAGE') return 'info';
  return 'warning';
}

export function formatContactTime(iso?: string | null): string {
  if (!iso) return 'Never contacted';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'Never contacted';

  const now = new Date();
  const isToday = date.toDateString() === now.toDateString();

  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const isYesterday = date.toDateString() === yesterday.toDateString();

  const timeStr = date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', hour12: true });

  if (isToday) return `Today, ${timeStr}`;
  if (isYesterday) return `Yesterday, ${timeStr}`;
  return `${date.toLocaleDateString(undefined, { day: '2-digit', month: 'short' })}, ${timeStr}`;
}

export function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds || 0));
  const minutes = Math.floor(total / 60);
  return minutes ? `${minutes}m ${total % 60}s` : `${total}s`;
}

/** Notes-only payload: never includes outcome, course, year or follow-up fields. */
export function buildCounselorNotePayload(notes: string, clientEventId: string, call?: CounselorCallTiming | null) {
  const body: { notes: string; client_event_id: string; call?: CounselorCallTiming } = {
    notes: notes.trim(), client_event_id: clientEventId,
  };
  if (call) body.call = { ...call, duration_seconds: Math.max(0, Math.floor(call.duration_seconds || 0)) };
  return body;
}

export const counselorApi = {
  callers: (token: string) => apiRequest<{ callers: EligibleCaller[] }>('/mobile/counselor/callers/', { token }),
  createLead: (token: string, payload: CreateLeadPayload) =>
    apiRequest<CreateLeadResult>('/mobile/counselor/leads/create/', { token, method: 'POST', body: payload }),
  checkDuplicates: (token: string, phones: string[]) =>
    apiRequest<DuplicateCheckResult>('/mobile/counselor/leads/check-duplicates/', {
      token,
      method: 'POST',
      body: { phones },
    }),
  batchCreateLeads: (token: string, payload: BatchCreateLeadsPayload) =>
    apiRequest<BatchCreateLeadsResult>('/mobile/counselor/leads/batch-create/', {
      token,
      method: 'POST',
      body: payload,
    }),
  createdLeads: (token: string, search = '') =>
    apiRequest<{ total: number; leads: CounselorCreatedLeadSummary[] }>(
      `/mobile/counselor/created-leads/${search.trim() ? `?search=${encodeURIComponent(search.trim())}` : ''}`,
      { token }
    ),
  createdLeadDetail: (token: string, leadId: number | string) =>
    apiRequest<{ lead: CounselorCreatedLeadDetail }>(
      `/mobile/counselor/created-leads/${encodeURIComponent(String(leadId))}/`,
      { token }
    ),
  reassignCreatedLead: (token: string, leadId: number | string, callerId: number) =>
    apiRequest<ReassignLeadResult>(
      `/mobile/counselor/created-leads/${encodeURIComponent(String(leadId))}/reassign/`,
      { token, method: 'POST', body: { caller_id: callerId } }
    ),
  directory: (token: string) => apiRequest<{ counselors: CounselorOption[] }>('/mobile/counselors/', { token }),
  leadState: (token: string, leadId: number | string) =>
    apiRequest<LeadCounselorState>(`/mobile/leads/${encodeURIComponent(String(leadId))}/counselor/`, { token }),
  forward: (token: string, leadId: number | string, counselorId: number) =>
    apiRequest<{ success: boolean; changed: boolean; message: string; assignment: CounselorAssignment }>(
      `/mobile/leads/${encodeURIComponent(String(leadId))}/forward-counselor/`,
      { token, method: 'POST', body: { counselor_id: counselorId } }),
  dashboard: (token: string) => apiRequest<CounselorDashboard>('/mobile/counselor/dashboard/', { token }),
  leads: (token: string, search = '') =>
    apiRequest<{ total: number; leads: CounselorLeadSummary[] }>(
      `/mobile/counselor/leads/${search.trim() ? `?search=${encodeURIComponent(search.trim())}` : ''}`, { token }),
  lead: (token: string, leadId: number | string) =>
    apiRequest<CounselorLeadDetail>(`/mobile/counselor/leads/${encodeURIComponent(String(leadId))}/`, { token }),
  addNote: (token: string, leadId: number | string, body: ReturnType<typeof buildCounselorNotePayload>) =>
    apiRequest<{ success: boolean; created: boolean; note: CounselorNote }>(
      `/mobile/counselor/leads/${encodeURIComponent(String(leadId))}/notes/`, { token, method: 'POST', body }),
  markContactedByMessage: (
    token: string,
    leadId: number | string,
    payload: { notes?: string; client_event_id?: string }
  ) =>
    apiRequest<{
      success: boolean;
      created: boolean;
      note: CounselorNote;
      counselor_contact_status: CounselorContactStatus;
      message: string;
    }>(`/mobile/counselor/leads/${encodeURIComponent(String(leadId))}/message-contact/`, {
      token,
      method: 'POST',
      body: payload,
    }),
  requestAdmission: (token: string, leadId: number | string, message: string) =>
    apiRequest<{ success: boolean; message: string; admission_request: AdmissionRequestItem }>(
      `/mobile/counselor/leads/${encodeURIComponent(String(leadId))}/admission-request/`,
      { token, method: 'POST', body: { message: message.trim() } }),
};

/** Calm teal palette that visually separates the counselor workspace from the blue caller app. */
export const COUNSELOR_TEAL = '#0F766E';
export const COUNSELOR_TEAL_SOFT_LIGHT = '#E6F4F1';
export const COUNSELOR_TEAL_SOFT_DARK = '#0B2A27';
