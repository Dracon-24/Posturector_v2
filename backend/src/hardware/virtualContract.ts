import type { HardwareAdaptive, HardwareEvent, HardwareSample } from './protocol';

export const virtualInput = {
  profile: 'gravity-and-rotation-v1',
  mount: 'lumbar-upright-v2',
  firmwareRevision: '68b510d66021c40497d4d0e4a59164f5825bcb84',
} as const;

export const virtualEndReasons = [
  'user_stopped', 'page_hidden', 'sensor_unavailable', 'device_fault', 'controller_stopped',
  'recording_limit', 'evidence_limit', 'replay_completed',
] as const;
export type VirtualEndReason = typeof virtualEndReasons[number];
export const replayProfiles = ['fit', 'moderate', 'frequent'] as const;
export type ReplayProfile = typeof replayProfiles[number];
export const demoAdaptiveTuning = 'demo-v2' as const;
export const replayDurationUs = 1_800_000_000;
export type RecordingFrame = HardwareSample | HardwareAdaptive | HardwareEvent;

export interface VirtualStart {
  id: string;
  timeOriginMs: number;
  startedUs: number;
  baseline: HardwareSample;
  virtualInput: typeof virtualInput;
  replayProfile?: ReplayProfile;
  adaptiveTuning?: typeof demoAdaptiveTuning;
}

export interface VirtualFinish { endedUs: number; endReason: VirtualEndReason; finalSequence: number; }
export interface VirtualUpload extends VirtualStart, VirtualFinish { frames: RecordingFrame[]; }
export type VirtualSessionSelection = { id: string } | { from: number; until: number } | { all: true };
export type RecordingMessage = { kind: 'begin'; start: VirtualStart }
  | { kind: 'frames'; frames: RecordingFrame[] }
  | { kind: 'finish'; finish: VirtualFinish };
