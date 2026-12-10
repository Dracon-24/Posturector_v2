import type { HardwareSample } from '../backend/src/hardware/protocol';
import type { HardwareAdaptive, HardwareEvent } from '../backend/src/hardware/protocol';
import type { ReplayProfile, VirtualStart, virtualInput } from '../backend/src/hardware/virtualContract';
export type { HardwareSample };

export interface HardwareSessionRow {
  id: string; start_time: number; end_time: number; policy: string; end_reason: string;
}
export interface HardwareSession {
  adaptiveTuning?: VirtualStart['adaptiveTuning'];
  startedUs?: number; endedUs?: number; finalSequence?: number; virtualInput?: typeof virtualInput; calibration?: HardwareSample;
  replayProfile?: ReplayProfile;
  adaptive?: HardwareAdaptive[]; events?: HardwareEvent[];
  id: string; startTime: number; endTime: number; policy: string; endReason: string;
  algorithm: string; source: string; samples: HardwareSample[]; gaps: number;
  sampleCount: number; actualAcceptedRate: number; feedbackCount: number; corrections: number;
}
