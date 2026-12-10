import design from '../../assets/seated-mannequin/pose-design.json';

export type Pivot = 'pelvis' | 'lumbar' | 'chest';
export type Axis = 'pitch' | 'roll';
export type View = 'front' | 'side' | 'three-quarter';
export type Angles = Record<Axis, number>;
export type Pose = Record<Pivot, Angles>;

export const pivots: readonly Pivot[] = ['pelvis', 'lumbar', 'chest'];
export const pivotLabels: Record<Pivot, string> = {
  pelvis: 'Pelvis',
  lumbar: 'Lower back',
  chest: 'Chest',
};

export const neutralPose: Pose = {
  pelvis: { pitch: 0, roll: 0 },
  lumbar: { pitch: 0, roll: 0 },
  chest: { pitch: 0, roll: 0 },
};

export function clamp(value: number) {
  return Math.max(-1, Math.min(1, value));
}

export function jointAngles(pivot: Pivot, input: Angles): Angles {
  const pitch = clamp(input.pitch);
  const roll = clamp(input.roll);
  const magnitude = Math.max(1, Math.hypot(pitch, roll));
  const limits = design.limits[pivot];
  return {
    pitch: pitch * (pitch < 0 ? -limits.pitch[0] : limits.pitch[1]) / magnitude,
    roll: roll * (roll < 0 ? -limits.roll[0] : limits.roll[1]) / magnitude,
  };
}

export function dragAngles(view: View, start: Angles, x: number, y: number, travel: number): Angles {
  return {
    pitch: clamp(start.pitch + (view === 'front' ? 0 : (view === 'side' ? x : y) / travel)),
    roll: clamp(start.roll - (view === 'side' ? 0 : x / travel)),
  };
}

export function direction(axis: Axis, angle: number) {
  if (Math.abs(angle) < 0.05) return 'Neutral';
  if (axis === 'pitch') return angle < 0 ? 'Backward' : 'Forward';
  return angle < 0 ? 'Left' : 'Right';
}

export function formatAngle(angle: number) {
  return Math.abs(angle) < 0.05 ? '0.0°' : `${angle > 0 ? '+' : '−'}${Math.abs(angle).toFixed(1)}°`;
}
