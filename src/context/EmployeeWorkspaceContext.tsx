import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import * as ImagePicker from 'expo-image-picker';
import { Alert } from 'react-native';
import { useAuth } from '@/context/AuthContext';
import { apiRequest } from '@/services/api';
import { type ProjectDueDateExtensionRequest } from '@/services/projects';
import {
  type AttendanceRequestItem,
  type CreateAttendanceRequestPayload,
  type EmployeeAttendanceOverview,
  type EmployeeAttendanceSummaryBucket,
  type EmployeeMonthAttendanceSummary,
  type EmployeeShiftDayRecord,
  submitAttendanceRequest as submitRequestApi,
  cancelAttendanceRequest as cancelRequestApi,
} from '@/services/employee';

export type {
  AttendanceRequestItem,
  CreateAttendanceRequestPayload,
  EmployeeAttendanceOverview,
  EmployeeAttendanceSummaryBucket,
  EmployeeMonthAttendanceSummary,
  EmployeeShiftDayRecord,
};

export type ProjectReportItem = {
  entry_id?: string;
  client_entry_id?: string;
  project_id?: number | null;
  project_name: string;
  duration: string;
  duration_minutes?: number;
  status: 'Completed' | 'In Progress' | 'Pending' | string;
  expected_completion_date: string;
  notes?: string;
  reference_link?: string;
};

export type Workspace = {
  role?: string;
  role_label: string;
  date: string;
  attendance: EmployeeShiftDayRecord[];
  attendance_overview?: EmployeeAttendanceOverview;
  attendance_requests?: AttendanceRequestItem[];
  leaves: { id: number; start_date: string; end_date: string; reason: string; status: string; review_note: string }[];
  projects: {
    id: number;
    title: string;
    description: string;
    due_date: string | null;
    status: string;
    status_display?: string;
    priority?: string;
    priority_display?: string;
    self_created?: boolean;
    is_overdue?: boolean;
    can_request_completion?: boolean;
    can_request_due_date_extension?: boolean;
    pending_due_date_request?: ProjectDueDateExtensionRequest | null;
    latest_due_date_request?: ProjectDueDateExtensionRequest | null;
  }[];
  reports: {
    id: number;
    date: string;
    notes: string;
    work_link: string;
    work_links?: string[];
    project_reports?: ProjectReportItem[];
    has_photo: boolean;
  }[];
  holidays: { id: number; name: string; date: string }[];
  photo_requests: { id: number; action: string; status: string; created_at: string; review_note: string }[];
  enrolled: boolean;
};

type EmployeeWorkspaceState = {
  data: Workspace | null;
  refreshing: boolean;
  busy: boolean;
  error: string;
  load: () => Promise<void>;
  run: (action: () => Promise<void>) => Promise<void>;
  request: (path: string, body?: unknown, method?: 'POST' | 'PATCH' | 'DELETE') => Promise<unknown>;
  photo: (action: string) => Promise<void>;
  submitAttendanceRequest: (payload: CreateAttendanceRequestPayload) => Promise<AttendanceRequestItem>;
  cancelAttendanceRequest: (id: number) => Promise<void>;
};

const EmployeeWorkspaceContext = createContext<EmployeeWorkspaceState | null>(null);

// Shared across the Home / Attendance / Leave / My work tabs so switching
// tabs never re-fetches — one load(), one busy lock, one workspace snapshot.
export function EmployeeWorkspaceProvider({ children }: { children: ReactNode }) {
  const { token, refreshUser } = useAuth();
  const [data, setData] = useState<Workspace | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const locked = useRef(false);

  const load = useCallback(async () => {
    if (!token) return;
    setRefreshing(true);
    try { setData(await apiRequest<Workspace>('/mobile/employee/', { token })); setError(''); }
    catch (e) { setError(e instanceof Error ? e.message : 'Unable to load workspace.'); }
    finally { setRefreshing(false); }
  }, [token]);

  const run = useCallback(async (action: () => Promise<void>) => {
    if (locked.current) return;
    locked.current = true; setBusy(true);
    try { await action(); await load(); }
    catch (e) { Alert.alert('Unable to complete', e instanceof Error ? e.message : 'Please try again.'); }
    finally { locked.current = false; setBusy(false); }
  }, [load]);

  const request = useCallback(
    (path: string, body?: unknown, method: 'POST' | 'PATCH' | 'DELETE' = 'POST') =>
      apiRequest('/mobile/employee/' + path, { token: token!, method, body }),
    [token],
  );

  const photo = useCallback((action: string) => run(async () => {
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (!permission.granted) throw new Error('Camera permission is required. Enable it in phone settings.');
    const challenge = await apiRequest<{ id: string }>('/mobile/employee/photo-challenge/', { token: token!, method: 'POST', body: { action } });
    const result = await ImagePicker.launchCameraAsync({ cameraType: ImagePicker.CameraType.front, mediaTypes: ['images'], quality: 0.4, base64: true, allowsEditing: false });
    if (result.canceled) return;
    const image = result.assets[0].base64;
    if (!image) throw new Error('Photo could not be read. Please try again.');
    await request('photo-attendance/', { challenge: challenge.id, photo: image });
    await refreshUser();
    Alert.alert('Photo submitted', 'Your photo is awaiting administrator review. Attendance is confirmed after approval.');
  }), [run, request, refreshUser, token]);

  const submitAttendanceRequest = useCallback(async (payload: CreateAttendanceRequestPayload) => {
    if (!token) throw new Error('Not authenticated.');
    const result = await submitRequestApi(token, payload);
    await load();
    return result;
  }, [token, load]);

  const cancelAttendanceRequest = useCallback(async (id: number) => {
    if (!token) throw new Error('Not authenticated.');
    await cancelRequestApi(token, id);
    await load();
  }, [token, load]);

  const value = useMemo(() => ({
    data,
    refreshing,
    busy,
    error,
    load,
    run,
    request,
    photo,
    submitAttendanceRequest,
    cancelAttendanceRequest,
  }), [data, refreshing, busy, error, load, run, request, photo, submitAttendanceRequest, cancelAttendanceRequest]);

  return <EmployeeWorkspaceContext.Provider value={value}>{children}</EmployeeWorkspaceContext.Provider>;
}

export function useOptionalEmployeeWorkspace(): EmployeeWorkspaceState | null {
  return useContext(EmployeeWorkspaceContext);
}

const noopPromise = async () => {};
const fallbackWorkspaceState: EmployeeWorkspaceState = {
  data: null,
  refreshing: false,
  busy: false,
  error: '',
  load: noopPromise,
  run: noopPromise,
  request: async () => null,
  photo: noopPromise,
  submitAttendanceRequest: async () => {
    throw new Error('Employee workspace is not available.');
  },
  cancelAttendanceRequest: noopPromise,
};

export function useEmployeeWorkspace(): EmployeeWorkspaceState {
  const ctx = useContext(EmployeeWorkspaceContext);
  if (!ctx) {
    return fallbackWorkspaceState;
  }
  return ctx;
}
