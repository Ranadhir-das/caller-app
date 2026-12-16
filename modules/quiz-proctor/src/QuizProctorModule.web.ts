import * as React from 'react';
import type { ViewProps } from 'react-native';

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

export const isNativeProctorAvailable = false;
export const QuizProctorCameraView: React.ComponentType<QuizProctorCameraViewProps> | null = null;

export function addProctorStatusListener(
  _listener: (event: ProctorStatusEvent) => void,
): { remove: () => void } {
  return { remove: () => {} };
}

export function addProctorViolationListener(
  _listener: (event: ProctorViolationEvent) => void,
): { remove: () => void } {
  return { remove: () => {} };
}

export function addProctorEvidenceListener(
  _listener: (event: ProctorEvidenceEvent) => void,
): { remove: () => void } {
  return { remove: () => {} };
}

export function addProctorErrorListener(
  _listener: (event: ProctorCameraErrorEvent) => void,
): { remove: () => void } {
  return { remove: () => {} };
}

export async function setProctorSecureFlag(_enabled: boolean): Promise<void> {}
export async function captureLatestProctorSnapshot(): Promise<string> {
  return '';
}
