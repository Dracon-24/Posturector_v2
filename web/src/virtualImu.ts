import { MathUtils, Quaternion, Vector3 } from 'three';
import { createMountOrientation, type MountChain } from './beltFrame';
import { poseAt, type PoseMotion } from './poseMotion';
import type { Pose } from './pose';
import type { BeltOperation } from './beltController';
import type { ReplaySpeed } from './replay';
import { virtualInput, type ReplayProfile } from '../../backend/src/hardware/virtualContract';

export const imuProfile = virtualInput.profile;
export const mountFrame = virtualInput.mount;
export const periodUs = 20_000;
export const inputBufferUs = 10_000;
type Triplet = [number, number, number];

export interface ImuSample {
  sequence: number;
  timestampUs: number;
  accelerationG: Triplet;
  gyroscopeDps: Triplet | null;
  firmwareGyroscopeDps: Triplet | null;
  gravityTiltDeg: { pitch: number; roll: number };
  skippedTicks: number;
  discontinuity: 'start' | 'clock-gap' | 'late-pose' | null;
  actualRateHz: number | null;
}

export type ImuCommand =
  | { kind: 'start'; windowOriginMs: number; chain: MountChain; motion: PoseMotion; recordingPort?: MessagePort }
  | { kind: 'motion'; motion: PoseMotion }
  | { kind: 'belt-control'; operation: BeltOperation }
  | { kind: 'replay-start'; profile: ReplayProfile; speed: ReplaySpeed }
  | { kind: 'replay-speed'; speed: ReplaySpeed }
  | { kind: 'replay-stop' }
  | { kind: 'visibility'; hidden: boolean };

const worldUp = new Vector3(0, 1, 0);
const wrap = (degrees: number) => ((degrees + 180) % 360 + 360) % 360 - 180;

/** Gravity-only preview of the firmware's accelerometer mapping. */
export function gravityTilt([x, y, z]: Triplet) {
  return {
    pitch: wrap(MathUtils.radToDeg(Math.atan2(y, z)) - 90),
    roll: -MathUtils.radToDeg(Math.atan2(-x, Math.hypot(y, z))),
  };
}

export function rotationRate(previous: Quaternion, next: Quaternion, seconds: number): Triplet {
  const delta = previous.clone().invert().multiply(next).normalize();
  const norm = Math.hypot(delta.x, delta.y, delta.z);
  if (norm < 1e-10) return [0, 0, 0];
  // Opposite quaternion signs describe the same pose. Choose the shorter arc.
  const scale = Math.sign(delta.w || 1) * MathUtils.radToDeg(2 * Math.atan2(norm, Math.abs(delta.w))) / (norm * seconds);
  return [delta.x * scale, delta.y * scale, delta.z * scale];
}

export class ImuSampler {
  private motion: PoseMotion;
  private queued: PoseMotion[] = [];
  private orientation: ReturnType<typeof createMountOrientation>;
  private current = new Quaternion();
  private last = new Quaternion();
  private down = new Vector3();
  private lastTilt: ImuSample['gravityTiltDeg'] = { pitch: 0, roll: 0 };
  private lastUs: number | undefined;
  private lateMotion = false;
  private sequence = 0;
  private rateTimes: number[] = [];
  nextDeadlineUs: number;

  constructor(chain: MountChain, initial: PoseMotion, startUs: number) {
    this.motion = initial;
    this.orientation = createMountOrientation(chain);
    this.nextDeadlineUs = startUs + periodUs;
  }

  enqueue(motion: PoseMotion) {
    // Messages from the window are FIFO. A late edit cannot rewrite prior samples.
    if (this.lastUs !== undefined && motion.startUs <= this.lastUs) this.lateMotion = true;
    this.queued.push(motion);
  }

  tick(nowUs: number, replayPose?: Pose): ImuSample | null {
    if (nowUs < this.nextDeadlineUs) return null;
    const skippedTicks = Math.floor((nowUs - this.nextDeadlineUs) / periodUs);
    this.nextDeadlineUs += (skippedTicks + 1) * periodUs;
    this.sequence += skippedTicks + 1;

    const timestampUs = nowUs - inputBufferUs;
    while (this.queued.length && this.queued[0].startUs <= timestampUs) {
      this.motion = this.queued.shift()!;
    }
    this.orientation(replayPose ?? poseAt(this.motion, timestampUs), this.current);
    const accel = this.down.copy(worldUp).applyQuaternion(this.current.clone().invert()).toArray();
    const tilt = gravityTilt(accel);
    const lastUs = this.lastUs;
    const discontinuity = lastUs === undefined ? 'start'
      : skippedTicks > 0 ? 'clock-gap' : this.lateMotion ? 'late-pose' : null;
    let gyroscopeDps: Triplet | null = null;
    let firmwareGyroscopeDps: Triplet | null = null;
    if (!discontinuity && lastUs !== undefined) {
      const seconds = (timestampUs - lastUs) / 1_000_000;
      gyroscopeDps = rotationRate(this.last, this.current, seconds);
      // The device filter integrates X for pitch and negative Y for roll.
      // Keep that adapter separate from the physical sensor-frame rotation.
      firmwareGyroscopeDps = [
        wrap(tilt.pitch - this.lastTilt.pitch) / seconds,
        -wrap(tilt.roll - this.lastTilt.roll) / seconds,
        gyroscopeDps[2],
      ];
    }

    this.last.copy(this.current);
    this.lastUs = timestampUs;
    this.lastTilt = tilt;
    this.lateMotion = false;
    this.rateTimes.push(timestampUs);
    // Keep the observation immediately before the trailing window to expose stalls.
    while (this.rateTimes.length > 2 && this.rateTimes[1] <= timestampUs - 2_000_000) {
      this.rateTimes.shift();
    }
    const elapsedUs = timestampUs - this.rateTimes[0];
    return {
      sequence: this.sequence, timestampUs, accelerationG: accel,
      gyroscopeDps, firmwareGyroscopeDps, gravityTiltDeg: tilt, skippedTicks, discontinuity,
      actualRateHz: elapsedUs > 0 ? (this.rateTimes.length - 1) * 1_000_000 / elapsedUs : null,
    };
  }
}
