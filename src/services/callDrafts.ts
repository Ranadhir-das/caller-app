import AsyncStorage from '@react-native-async-storage/async-storage';
import { getApiBaseUrl } from './api';

export type CallPayload = {
  client_event_id: string; lead?: number; phone_number?: string;
  started_at: string; ended_at: string; duration_seconds: number;
  outcome: string; notes: string; callback_at?: string;
  selected_course?: string; selected_course_custom?: string; expected_admission_year?: number;
  whatsapp_message?: string; whatsapp_template?: number;
  create_lead?: boolean;
  student_name?: string;
  preferred_course?: string;
  preferred_course_custom?: string;
  lead_source?: string;
};
export type CallDraft = {
  serviceCode?: string;
  id: string; userId: number; phone: string; name: string; leadId?: string;
  direct: boolean; startedAt?: string; endedAt?: string; durationSeconds?: number;
  outcome?: string; notes?: string; callbackAt?: string; payload?: CallPayload;
  selectedCourse?: string; customCourse?: string; admissionYear?: string;
  whatsappMessage?: string; whatsappTemplate?: number;
  createLead?: boolean;
  studentName?: string;
  preferredCourse?: string;
  preferredCourseCustom?: string;
  leadSource?: string;

  recordingPath?: string;
  savedCallId?: number;
  recordingStatus?: 'pending' | 'uploaded';
  recordingAttempts?: number;
  recordingError?: string;
  recordingQueuedAt?: string;
};
const prefix = (userId: number) => `@call-draft:${encodeURIComponent(getApiBaseUrl())}:${userId}:`;
const key = (userId: number, id: string) => prefix(userId) + id;
const memoryDrafts = new Map<string, CallDraft>();
let writes: Promise<unknown> = Promise.resolve();
function serialize<T>(action: () => Promise<T>): Promise<T> {
  const next = writes.then(action, action);
  writes = next.catch(() => {});
  return next;
}
// A random UUID for deduplication only; never used as a credential.
export const newCallId = () => 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
  const n = Math.floor(Math.random() * 16);
  return (c === 'x' ? n : (n & 3) | 8).toString(16);
});
export function getCachedCallDraft(userId: number, id: string): CallDraft | null {
  return memoryDrafts.get(key(userId, id)) ?? null;
}
export async function readCallDraft(userId: number, id: string): Promise<CallDraft | null> {
  const k = key(userId, id);
  const cached = memoryDrafts.get(k);
  if (cached) return cached;
  await writes;
  const afterWrites = memoryDrafts.get(k);
  if (afterWrites) return afterWrites;
  const value = await AsyncStorage.getItem(k);
  if (!value) return null;
  const parsed: CallDraft = JSON.parse(value);
  memoryDrafts.set(k, parsed);
  return parsed;
}
export function saveCallDraft(draft: CallDraft) {
  const k = key(draft.userId, draft.id);
  memoryDrafts.set(k, draft);
  return serialize(() => AsyncStorage.setItem(k, JSON.stringify(draft)));
}
export function patchCallDraft(userId: number, id: string, patch: Partial<CallDraft>) {
  const k = key(userId, id);
  const cached = memoryDrafts.get(k);
  if (cached) {
    memoryDrafts.set(k, { ...cached, ...patch, id, userId });
  }
  return serialize(async () => {
    let draft = memoryDrafts.get(k);
    if (!draft) {
      const value = await AsyncStorage.getItem(k);
      if (!value) throw new Error('Call draft is missing. Please return to the dialer.');
      draft = JSON.parse(value) as CallDraft;
    }
    const merged: CallDraft = { ...draft, ...patch, id, userId };
    memoryDrafts.set(k, merged);
    await AsyncStorage.setItem(k, JSON.stringify(merged));
  });
}
export function removeCallDraft(userId: number, id: string) {
  const k = key(userId, id);
  memoryDrafts.delete(k);
  return serialize(() => AsyncStorage.removeItem(k));
}
export async function listCallDrafts(userId: number): Promise<CallDraft[]> {
  await writes;
  const keys = (await AsyncStorage.getAllKeys()).filter(k => k.startsWith(prefix(userId)));
  return (await AsyncStorage.multiGet(keys)).flatMap(([k, value]) => {
    if (!value) return [];
    const parsed = JSON.parse(value) as CallDraft;
    memoryDrafts.set(k, parsed);
    return [parsed];
  });
}
