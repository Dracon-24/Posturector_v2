import type { HardwareAdaptive, HardwareEvent, HardwareSample } from './protocol';

export const recordingLimits = { samples: 90_000, adaptive: 3_000, events: 10_000 } as const;

export interface Recording {
  id: string;
  startTime: number;
  policy: string;
  bootId: string;
  samples: HardwareSample[];
  gaps: number;
  adaptive: HardwareAdaptive[];
  events: HardwareEvent[];
}

export const recordingUnits = { angles: 'deg', acceleration: 'g', angularVelocity: 'deg/s', deviceTime: 'us' } as const;

export function finalizeRecording(recording: Recording, endTime: number, endReason: string, source: string, algorithm?: string) {
  const { samples } = recording;
  const first = samples[0], last = samples[samples.length - 1];
  const elapsedUs = first && last ? last.tUs - first.tUs : 0;
  return { ...recording, endTime, endReason, source,
    algorithm: first?.algorithm ?? algorithm ?? 'esp32-baseline-v1', units: recordingUnits,
    sampleCount: samples.length, actualAcceptedRate: elapsedUs > 0 ? (samples.length - 1) * 1e6 / elapsedUs : 0,
    feedbackCount: last?.feedbackCount ?? 0, corrections: last?.corrections ?? 0 };
}
