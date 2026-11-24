import { apiRequest } from './api';

export type AttendanceRequestType = 'LATE_ARRIVAL' | 'EARLY_SHIFT_END';

export type AttendanceRequestItem = {
  id: number;
  date: string;
  request_type: AttendanceRequestType | string;
  request_type_display: string;
  reason: string;
  requested_start: string | null;
  requested_end: string | null;
  requested_net_hours: string | null;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | string;
  status_display: string;
  reviewed_by_name: string | null;
  reviewed_at: string | null;
  review_notes: string;
  created_at: string;
};

export type CreateAttendanceRequestPayload = {
  date: string;
  request_type: AttendanceRequestType | string;
  reason: string;
  requested_start?: string | null;
  requested_end?: string | null;
  requested_net_hours?: string | null;
  session_id?: string | number | null;
};

export type EmployeeShiftDayRecord = {
  id: number;
  date: string;
  date_formatted?: string;
  weekday_short?: string;
  month?: string;
  status: string;
  status_code?: string;
  status_label?: string;
  checked_in: string | null;
  checked_out: string | null;
  in_time?: string | null;
  out_time?: string | null;
  in_time_formatted?: string;
  out_time_formatted?: string;
  total_hours_seconds?: number;
  total_hours?: number;
  total_hours_formatted?: string;
  net_work_seconds?: number;
  net_work_hours?: number;
  net_work_formatted?: string;
  break_seconds?: number;
  break_formatted?: string;
  has_active_shift?: boolean;
  is_today?: boolean;
  exception_status?: string | null;
  notes?: string;
};

export type EmployeeAttendanceSummaryBucket = {
  present: number;
  full_shift: number;
  short_shift: number;
  active_shift: number;
  missing_checkout: number;
  absent: number;
  holiday: number;
  sunday: number;
  leave: number;
  not_started?: number;
  total_days: number;
  eligible_working_days: number;
  attendance_pct: number;
  total_shift_seconds: number;
  total_shift_hours: number;
  total_shift_formatted: string;
  total_net_seconds: number;
  total_net_hours: number;
  total_net_formatted: string;
  total_break_seconds: number;
  total_break_formatted: string;
  months_count?: number;
};

export type EmployeeMonthAttendanceSummary = EmployeeAttendanceSummaryBucket & {
  month: string;
  label: string;
  short_label: string;
};

export type EmployeeAttendanceOverview = {
  effective_start_date: string;
  current_month: string;
  today_shift: EmployeeShiftDayRecord | null;
  all_months: EmployeeAttendanceSummaryBucket;
  months: EmployeeMonthAttendanceSummary[];
  daily_records: EmployeeShiftDayRecord[];
};

export async function getEmployeeAttendanceOverview(
  token: string,
  month?: string,
): Promise<EmployeeAttendanceOverview> {
  const query = month ? `?month=${encodeURIComponent(month)}` : '';
  return apiRequest<EmployeeAttendanceOverview>(
    `/mobile/employee/attendance-overview/${query}`,
    { token },
  );
}

export async function getAttendanceRequests(
  token: string,
  status?: string,
): Promise<{ requests: AttendanceRequestItem[] }> {
  const query = status ? `?status=${encodeURIComponent(status)}` : '';
  return apiRequest<{ requests: AttendanceRequestItem[] }>(
    `/mobile/employee/attendance-requests/${query}`,
    { token },
  );
}

export async function submitAttendanceRequest(
  token: string,
  payload: CreateAttendanceRequestPayload,
): Promise<AttendanceRequestItem> {
  return apiRequest<AttendanceRequestItem>('/mobile/employee/attendance-requests/', {
    token,
    method: 'POST',
    body: payload,
  });
}

export async function cancelAttendanceRequest(token: string, id: number): Promise<void> {
  await apiRequest<void>(`/mobile/employee/attendance-requests/${id}/`, {
    token,
    method: 'DELETE',
  });
}

export * from './projects';
