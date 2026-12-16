import * as React from 'react';
import { Platform, ViewProps } from 'react-native';
import { NativeModule, requireNativeModule, requireNativeView } from 'expo';

export type ProctorStatusEvent = {
  status: 'INITIALIZING' | 'OK' | 'NO_FACE' | 'MULTIPLE_FACES' | 'LOOKING_AWAY' | 'CAMERA_COVERED';
  faceCount: number;
  yaw: number;
  pitch: number;
  brightness: number;
};

export type ProctorViolationEvent = {
  eventType: 'NO_FACE' | 'MULTIPLE_FACES' | 'LOOKING_AWAY' | 'CAMERA_COVERED';
  faceCount: number;
  yaw: number;
  pitch: number;
  details: string;
  snapshotBase64: string;
};

export type ProctorEvidenceEvent = {
  eventType: 'FACE_MOVEMENT';
  faceCount: number;
  yaw: number;
  pitch: number;
  details: string;
  snapshotBase64: string;
};

export type ProctorCameraErrorEvent = {
  code: string;
  message: string;
};

export type QuizProctorCameraViewProps = ViewProps & {
  active: boolean;
  retryNonce?: number;
  onStatusChange?: (event: { nativeEvent: ProctorStatusEvent }) => void;
  onViolation?: (event: { nativeEvent: ProctorViolationEvent }) => void;
  onEvidenceSnapshot?: (event: { nativeEvent: ProctorEvidenceEvent }) => void;
  onCameraError?: (event: { nativeEvent: ProctorCameraErrorEvent }) => void;
};

declare class QuizProctorNativeModule extends NativeModule<{
  onProctorStatus: (event: ProctorStatusEvent) => void;
  onProctorViolation: (event: ProctorViolationEvent) => void;
  onProctorEvidence: (event: ProctorEvidenceEvent) => void;
  onProctorError: (event: ProctorCameraErrorEvent) => void;
}> {
  setSecureFlag(enabled: boolean): Promise<boolean>;
  captureLatestSnapshot(): Promise<string>;
}

let nativeModule: QuizProctorNativeModule | null = null;
let NativeCameraView: React.ComponentType<QuizProctorCameraViewProps> | null = null;

if (Platform.OS === 'android') {
  try {
    nativeModule = requireNativeModule<QuizProctorNativeModule>('QuizProctor');
    NativeCameraView = requireNativeView<QuizProctorCameraViewProps>('QuizProctor');
  } catch {
    nativeModule = null;
    NativeCameraView = null;
  }
}

export const isNativeProctorAvailable = Boolean(nativeModule && NativeCameraView);

export const QuizProctorCameraView = NativeCameraView;

export function addProctorStatusListener(
  listener: (event: ProctorStatusEvent) => void,
): { remove: () => void } {
  if (!nativeModule) return { remove: () => {} };
  return nativeModule.addListener('onProctorStatus', listener);
}

export function addProctorViolationListener(
  listener: (event: ProctorViolationEvent) => void,
): { remove: () => void } {
  if (!nativeModule) return { remove: () => {} };
  return nativeModule.addListener('onProctorViolation', listener);
}

export function addProctorEvidenceListener(
  listener: (event: ProctorEvidenceEvent) => void,
): { remove: () => void } {
  if (!nativeModule) return { remove: () => {} };
  return nativeModule.addListener('onProctorEvidence', listener);
}

export function addProctorErrorListener(
  listener: (event: ProctorCameraErrorEvent) => void,
): { remove: () => void } {
  if (!nativeModule) return { remove: () => {} };
  return nativeModule.addListener('onProctorError', listener);
}

export async function setProctorSecureFlag(enabled: boolean): Promise<void> {
  if (!nativeModule) return;
  try {
    await nativeModule.setSecureFlag(enabled);
  } catch {
    // Non-fatal fallback
  }
}

export async function captureLatestProctorSnapshot(): Promise<string> {
  if (!nativeModule) return '';
  try {
    return (await nativeModule.captureLatestSnapshot()) || '';
  } catch {
    return '';
  }
}
