export type LeadStatus =
  | 'pending'
  | 'called'
  | 'interested'
  | 'not_interested'
  | 'no_answer'
  | 'busy'
  | 'call_back'
  | 'wrong_number'
  | 'forwarded_calls'
  | 'no_candidate'
  | 'disconnected'
  | 'admission_done'
  | 'all_waiting'
  | 'not_reachable'
  | 'ringing'
  | 'admission_done_by_other_consultancy'
  | 'b2b'
  | 'converted'
  | 'follow_up_required';

export type InterestedDetails = { selected_course?: string | null; selected_course_custom?: string;
  course_label?: string; expected_admission_year?: number | null; course_classification?: string; outcome_points?: number };

export type CounselorProgressSummary = {
  is_forwarded: boolean;
  counselor_id: number | null;
  counselor_name: string;
  forwarded_at: string | null;
  contact_status: 'PENDING' | 'CONTACTED' | 'CONTACTED_BY_MESSAGE';
  contact_status_display: string;
  last_contacted_at: string | null;
  last_call_duration: number | null;
  call_count: number;
  message_count: number;
  notes_count: number;
  latest_note_body: string | null;
  latest_note_kind: 'CALL' | 'MESSAGE' | 'NOTE' | null;
  latest_note_kind_display: string | null;
  latest_note_author: string | null;
  latest_note_at: string | null;
  admission_request_status: 'PENDING' | 'APPROVED' | 'REJECTED' | null;
  admission_request_status_display: string | null;
};

export type Lead = {
  serviceCode?: string;
  preferredCourse?: string | null; preferredCourseCustom?: string; interestedDetails?: InterestedDetails | null;
  counselorProgress?: CounselorProgressSummary | null;
  batchId?: number | null;
  batchName?: string;
  id: string;
  name: string;
  phone: string;
  status: LeadStatus;
  college?: string;
  location?: string;
  notes?: string;
  followUpDate?: string;
  isClaimed?: boolean;
  createdAt: string;
};

export type CallHistory = {
  selectedCourse?: string | null; customCourse?: string; admissionYear?: number | null;
  courseClassification?: string; outcomePoints?: number; whatsappMessage?: string;
  direction?: 'OUTBOUND' | 'INBOUND';
  isExternal?: boolean;
  durationSeconds?: number;
  followUpStatus?: string;
  id: string;
  leadId: string;
  leadName: string;
  phone: string;
  outcome: LeadStatus;
  notes?: string;
  startedAt?: string;
  calledAt: string;
  followUpDate?: string;
  hasRecording?: boolean;
  recordingDurationSeconds?: number;
};

export type AvailableLeadService = {
  id: number;
  name: string;
  code: string;
  description?: string;
};

export type AvailableLead = {
  id: string;
  name: string;
  phone?: string;
  phoneMasked?: string;
  service?: AvailableLeadService | null;
  source?: string;
  campaign?: string;
  status?: string;
  statusDisplay?: string;
  queueCategory?: string;
  queuePriority?: number;
  createdAt: string;
};