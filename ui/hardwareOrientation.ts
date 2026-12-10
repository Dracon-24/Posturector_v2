import type { HardwareSample } from '../services/hardwareApi';

/** Signed displacement from this boot's neutral calibration; never a fixed 90° offset. */
export function relativeHardwareOrientation(sample: HardwareSample | null) {
  if (!sample || !['READY', 'MONITORING'].includes(sample.state)) return null;
  const wrap = (n: number) => ((n + 180) % 360 + 360) % 360 - 180;
  return { pitch: wrap(sample.pitch - sample.basePitch), roll: wrap(sample.roll - sample.baseRoll) };
}

export function hardwareAxisDescription(sample: HardwareSample | null | undefined) {
  if (!sample) return 'Axis mapping appears when the belt sends fresh telemetry.';
  if (sample.axisMapping === 'lumbar-upright-v2') return 'Pitch = sensor roll − 90°. Roll = −sensor pitch. Forward and right are positive. Posture differences use the measured calibration baseline in this body frame.';
  return sample?.axisMapping === 'lumbar-roll-pitch-v1'
    ? 'Body pitch = sensor roll; body roll = sensor pitch. Positive pitch means forward for the reported mounting.'
    : 'Original sensor axes. This recording predates the lumbar pitch/roll mapping; its data is unchanged.';
}
