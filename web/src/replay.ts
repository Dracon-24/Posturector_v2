import { replayDurationUs, type ReplayProfile } from '../../backend/src/hardware/virtualContract';
import { neutralPose, type Pose } from './pose';
import traces from './replayTraces.json';

export const replaySpeeds = [1, 2, 5, 10, 30] as const;
export type ReplaySpeed = typeof replaySpeeds[number];
export type ReplayReportMode = 'PRODUCTION' | 'DEMO';
export type ReplayReport = { profile: ReplayProfile; mode: ReplayReportMode };
export interface ReplayStatus {
  profile: ReplayProfile;
  speed: ReplaySpeed;
  phase: 'preparing' | 'playing';
  elapsedUs: number;
}

export const profileInfo = {
  fit: { title: 'Fit · Low deviation', description: 'Mostly upright with small shifts and a few brief reaches.' },
  moderate: { title: 'Moderate deviation', description: 'Regular forward and sideways leans, followed by recovery.' },
  frequent: { title: 'Frequent deviation', description: 'Deeper combined leans and longer periods away from upright.' },
} satisfies Record<ReplayProfile, { title: string; description: string }>;

/** Trace rows hold elapsed seconds and normalized lumbar pitch and roll. */
export function replayPose(profile: ReplayProfile, elapsedUs: number): Pose {
  if (elapsedUs <= 0 || elapsedUs >= replayDurationUs) return neutralPose;
  const frames = traces[profile];
  const seconds = elapsedUs / 1_000_000;
  let first = 0, last = frames.length - 1;
  while (last - first > 1) {
    const middle = Math.floor((first + last) / 2);
    if (frames[middle][0] <= seconds) first = middle; else last = middle;
  }
  const [start, pitchStart, rollStart] = frames[first];
  const [end, pitchEnd, rollEnd] = frames[last];
  const t = (seconds - start) / (end - start);
  const blend = t * t * (3 - 2 * t);
  const pitch = pitchStart + (pitchEnd - pitchStart) * blend;
  const roll = rollStart + (rollEnd - rollStart) * blend;
  return {
    pelvis: { pitch: pitch * 0.35, roll: roll * 0.40 },
    lumbar: { pitch, roll },
    chest: { pitch: pitch * 0.62, roll: roll * 0.55 },
  };
}

export function replayTime(elapsedUs: number) {
  const seconds = Math.floor(elapsedUs / 1_000_000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}
