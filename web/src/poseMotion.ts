import { neutralPose, type Pose, type Pivot } from './pose';

export interface PoseMotion {
  startUs: number;
  durationUs: number;
  from: Pose;
  to: Pose;
  curve: 'linear' | 'ease-out';
}

export const restMotion: PoseMotion = {
  startUs: 0, durationUs: 0, from: neutralPose, to: neutralPose, curve: 'linear',
};

export const poseClockUs = () => Math.round(performance.now() * 1000);
export const dragBlendUs = 20_000;

export function poseAt(motion: PoseMotion, timeUs: number): Pose {
  if (timeUs >= motion.startUs + motion.durationUs) return motion.to;
  if (timeUs <= motion.startUs) return motion.from;
  const progress = (timeUs - motion.startUs) / motion.durationUs;
  const t = motion.curve === 'ease-out' ? 1 - (1 - progress) ** 3 : progress;
  const joint = (pivot: Pivot) => ({
    pitch: motion.from[pivot].pitch + (motion.to[pivot].pitch - motion.from[pivot].pitch) * t,
    roll: motion.from[pivot].roll + (motion.to[pivot].roll - motion.from[pivot].roll) * t,
  });
  return { pelvis: joint('pelvis'), lumbar: joint('lumbar'), chest: joint('chest') };
}
