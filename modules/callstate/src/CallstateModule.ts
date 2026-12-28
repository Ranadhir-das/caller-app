import { NativeModule, requireNativeModule } from 'expo';

export type CallState =
  | 'RINGING'
  | 'OFFHOOK'
  | 'IDLE'
  | 'UNKNOWN';

export type CallStateEvent = {
  state: CallState;
  phoneNumber?: string;
};

export type CallLogMatch = {
  found: boolean;
  startedAtMs: number;
  endedAtMs: number;
  durationSeconds: number;
};

export type CallAttemptSnapshot = {
  currentState: CallState;
  launchedAtMs: number;
  sawOffhook: boolean;
  offhookAtMs: number;
  endedAtMs: number;
  callLogMatch?: CallLogMatch;
};

declare class CallstateModule extends NativeModule<{
  onCallStateChanged: (event: CallStateEvent) => void;
}> {
  startMonitoring(): void;
  getCurrentState(): CallState;
  getCallAttemptSnapshot?(): CallAttemptSnapshot;
  clearCallAttemptSnapshot?(): void;
  startCall(phoneNumber: string): void;
  /** Android: prepare microphone foreground service BEFORE opening the Phone app. */
  prepareRecording(): Promise<boolean>;
  startRecording(): Promise<string | null>;
  stopRecording(): Promise<string | null>;
  setSpeakerphoneAssist?(enabled: boolean): void;
  isRecording(): boolean;
  /** Current/last successful recording path in this process; null after failure. */
  getRecordingPath(): string | null;
  /** Optional until the updated native development build is installed. */
  getRecordingWarning?(): string | null;
}

export default requireNativeModule<CallstateModule>('Callstate');
