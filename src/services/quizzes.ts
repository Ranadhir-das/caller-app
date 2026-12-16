import { apiRequest } from './api';

export type QuizAssignmentStatus = 'ASSIGNED' | 'IN_PROGRESS' | 'COMPLETED' | 'AUTO_SUBMITTED';
export type ProctorStatus = 'NOT_REQUIRED' | 'CLEAN' | 'FLAGGED' | 'HIGH_RISK';

export type QuizAttemptSummary = {
  id: number;
  is_submitted: boolean;
  started_at: string | null;
  submitted_at: string | null;
  total_duration_seconds: number;
  total_duration_display: string;
  total_questions: number;
  answered_count: number;
  correct_count: number;
  wrong_count: number;
  skipped_count: number;
  score_points: number;
  max_points: number;
  score_percentage: number;
  passed: boolean;
  submission_reason: string;
  warning_count: number;
  integrity_score: number;
  proctor_status: ProctorStatus;
  proctor_status_display: string;
  rank: number | null;
  total_participants: number | null;
};

export type QuizSummary = {
  id: number;
  assignment_id: number;
  title: string;
  description: string;
  instructions: string;
  question_count: number;
  camera_proctoring_enabled: boolean;
  max_warnings: number;
  auto_submit_on_max_warnings: boolean;
  reveal_answers_after_submit: boolean;
  show_leaderboard_to_employees: boolean;
  pass_percentage: number;
  due_at: string | null;
  is_overdue: boolean;
  assignment_status: QuizAssignmentStatus;
  assignment_status_display: string;
  assigned_at: string | null;
  attempt: QuizAttemptSummary | null;
};

export type QuizListResponse = {
  quizzes: QuizSummary[];
  pending_count: number;
  completed_count: number;
};

export type QuizQuestionOption = {
  key: 'A' | 'B' | 'C' | 'D';
  text: string;
};

export type QuizActiveQuestion = {
  number: number;
  id: number;
  question_type: 'MCQ' | 'TRUE_FALSE';
  question_text: string;
  points: number;
  options: QuizQuestionOption[];
  selected_option: string;
  duration_seconds: number;
};

export type QuizStartResponse = {
  attempt_id: number;
  quiz_id: number;
  title: string;
  instructions: string;
  camera_proctoring_enabled: boolean;
  max_warnings: number;
  auto_submit_on_max_warnings: boolean;
  warning_count: number;
  integrity_score: number;
  started_at: string;
  total_recorded_seconds: number;
  questions: QuizActiveQuestion[];
};

export type ProctorEventPayload = {
  event_type:
    | 'BASELINE'
    | 'CHECKPOINT'
    | 'NO_FACE'
    | 'MULTIPLE_FACES'
    | 'LOOKING_AWAY'
    | 'FACE_MOVEMENT'
    | 'CAMERA_COVERED'
    | 'APP_SWITCH'
    | 'CAMERA_DENIED';
  question_id?: number;
  face_count?: number;
  head_yaw?: number;
  head_pitch?: number;
  details?: string;
  snapshot_base64?: string;
};

export type ProctorEventResponse = {
  recorded: boolean;
  event_id?: number;
  event_type?: string;
  severity?: string;
  warning_count: number;
  max_warnings: number;
  integrity_score: number;
  proctor_status: ProctorStatus;
  should_auto_submit: boolean;
};

export type QuizResultQuestion = {
  number: number;
  id: number;
  question_text: string;
  selected_option: string;
  selected_text: string;
  is_correct: boolean | null;
  duration_seconds: number;
  duration_display: string;
  points: number;
  points_earned: number | null;
  correct_option?: string;
  correct_text?: string;
  explanation?: string;
};

export type QuizLeaderboardEntry = {
  rank: number;
  employee_id: number;
  employee_name: string;
  employee_role: string;
  is_me: boolean;
  score_percentage: number;
  correct_count: number;
  total_questions: number;
  total_duration_seconds: number;
  total_duration_display: string;
  passed: boolean;
};

export type QuizResultResponse = {
  quiz_id: number;
  title: string;
  pass_percentage: number;
  reveal_answers_after_submit: boolean;
  show_leaderboard_to_employees: boolean;
  attempt: {
    id: number;
    rank: number | null;
    total_participants: number;
    total_questions: number;
    answered_count: number;
    correct_count: number;
    wrong_count: number;
    skipped_count: number;
    score_points: number;
    max_points: number;
    score_percentage: number;
    passed: boolean;
    total_duration_seconds: number;
    total_duration_display: string;
    avg_seconds_per_question: number;
    submission_reason: string;
    proctoring_enabled: boolean;
    warning_count: number;
    integrity_score: number;
    proctor_status: ProctorStatus;
    proctor_status_display: string;
    submitted_at: string | null;
  };
  questions: QuizResultQuestion[];
  leaderboard: QuizLeaderboardEntry[];
};

export function formatStopwatch(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}

export async function getAssignedQuizzes(
  token: string,
  signal?: AbortSignal,
): Promise<QuizListResponse> {
  return apiRequest<QuizListResponse>('/mobile/quizzes/', { token, signal });
}

export async function getQuizOverview(
  token: string,
  quizId: number,
  signal?: AbortSignal,
): Promise<{ quiz: QuizSummary }> {
  return apiRequest<{ quiz: QuizSummary }>(`/mobile/quizzes/${quizId}/`, { token, signal });
}

export async function startQuizAttempt(
  token: string,
  quizId: number,
): Promise<QuizStartResponse> {
  return apiRequest<QuizStartResponse>(`/mobile/quizzes/${quizId}/start/`, {
    method: 'POST',
    token,
    body: {},
  });
}

export async function saveQuizAnswer(
  token: string,
  quizId: number,
  payload: {
    question_id: number;
    selected_option: string;
    duration_seconds: number;
  },
): Promise<{ ok: boolean; question_id: number; selected_option: string; duration_seconds: number }> {
  return apiRequest(`/mobile/quizzes/${quizId}/answer/`, {
    method: 'POST',
    token,
    body: payload,
    suppressErrorLog: true,
  });
}

export async function sendProctorEvent(
  token: string,
  quizId: number,
  payload: ProctorEventPayload,
): Promise<ProctorEventResponse> {
  return apiRequest<ProctorEventResponse>(`/mobile/quizzes/${quizId}/proctor-event/`, {
    method: 'POST',
    token,
    body: payload,
    suppressErrorLog: true,
    timeoutMs: 15_000,
  });
}

export async function submitQuizAttempt(
  token: string,
  quizId: number,
  payload: {
    answers: Array<{ question_id: number; selected_option: string; duration_seconds: number }>;
    total_duration_seconds: number;
    submission_reason?: 'USER_SUBMIT' | 'MAX_WARNINGS_AUTO_SUBMIT';
  },
): Promise<QuizResultResponse> {
  return apiRequest<QuizResultResponse>(`/mobile/quizzes/${quizId}/submit/`, {
    method: 'POST',
    token,
    body: payload,
    timeoutMs: 25_000,
  });
}

export async function getQuizResult(
  token: string,
  quizId: number,
  signal?: AbortSignal,
): Promise<QuizResultResponse> {
  return apiRequest<QuizResultResponse>(`/mobile/quizzes/${quizId}/result/`, { token, signal });
}
