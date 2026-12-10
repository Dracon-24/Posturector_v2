import { replayDurationUs, type RecordingMessage, type ReplayProfile } from '../../backend/src/hardware/virtualContract';
import { BeltController, type BeltOutput } from './beltController';
import type { MountChain } from './beltFrame';
import type { StudioSample } from './imuWorker';
import { restMotion } from './poseMotion';
import { replayPose, type ReplaySpeed, type ReplayStatus } from './replay';
import { ImuSampler, inputBufferUs, periodUs, type ImuSample } from './virtualImu';

const updateMs = 40;

/** Drives the same sensor and controller code with a fixed simulated clock. */
export class ReplayPlayer {
  private controller?: BeltController;
  private sampler: ImuSampler;
  private timer?: ReturnType<typeof setTimeout>;
  private closed = false;
  private completed = false;
  private startedUs = 0;
  private anchorMs = 0;
  private anchorUs = 0;
  private elapsedUs = 0;
  private posture?: Extract<BeltOutput, { kind: 'posture' }>;
  private adaptive?: Extract<BeltOutput, { kind: 'adaptive' }>;

  constructor(chain: MountChain, private profile: ReplayProfile, private speed: ReplaySpeed,
    private post: (message: StudioSample) => void, private record: (message: RecordingMessage) => void,
    private close: (error?: string) => void) {
    this.sampler = new ImuSampler(chain, restMotion, 0);
  }

  private publish(phase: ReplayStatus['phase']) {
    this.post({ kind: 'replay', state: { phase, profile: this.profile, speed: this.speed, elapsedUs: this.elapsedUs } });
  }

  async start() {
    this.publish('preparing');
    try {
      const controller = await BeltController.create(message => {
        if (message.kind === 'posture') this.posture = message;
        else if (message.kind === 'adaptive') this.adaptive = message;
        else if (message.kind === 'run-completed') {
          this.completed = true;
          this.post(message);
        } else if (message.kind === 'belt-event' && this.controller?.state === 'MONITORING') this.post(message);
      }, () => 0, this.record, Date.now(), this.profile);
      if (this.closed) return;
      this.controller = controller;
      this.acquire(0);
      this.acquire(0);
      if (!controller.control('demo')) throw new Error('Could not select Demo mode');
      if (!controller.control('calibrate')) throw new Error('Replay calibration could not start');
      for (let i = 0; i < 30_000_000 / periodUs; i++) this.acquire(0);
      if (!controller.control('start')) throw new Error('Replay calibration could not finish');
      this.startedUs = this.sampler.nextDeadlineUs - periodUs - inputBufferUs;
      this.anchorMs = performance.now();
      this.publish('playing');
      this.flush();
      this.schedule();
    } catch (error) {
      this.fail(error);
    }
  }

  private acquire(elapsedUs: number) {
    const frame = this.sampler.tick(this.sampler.nextDeadlineUs, replayPose(this.profile, elapsedUs));
    if (frame) this.controller?.input(frame);
    return frame;
  }

  private flush() {
    if (this.posture) this.post(this.posture);
    if (this.adaptive) this.post(this.adaptive);
    this.posture = undefined;
    this.adaptive = undefined;
  }

  private elapsedAt(now: number) {
    return Math.min(replayDurationUs, this.anchorUs + Math.round((now - this.anchorMs) * 1000 * this.speed));
  }

  private schedule() {
    this.timer = setTimeout(() => {
      try {
        const targetUs = this.elapsedAt(performance.now());
        const frames: ImuSample[] = [];
        // Bound each batch so controls can still respond if the worker falls behind.
        for (let i = 0; i < 100 && this.elapsedUs + periodUs <= targetUs && !this.completed; i++) {
          this.elapsedUs = this.sampler.nextDeadlineUs - inputBufferUs - this.startedUs;
          const frame = this.acquire(this.elapsedUs);
          if (frame) frames.push(frame);
        }
        this.publish('playing');
        if (frames.length) this.post({ kind: 'imu-batch', samples: frames });
        this.flush();
        if (this.completed) this.finish(); else this.schedule();
      } catch (error) {
        this.fail(error);
      }
    }, updateMs);
  }

  changeSpeed(speed: ReplaySpeed) {
    if (this.anchorMs) {
      const now = performance.now();
      this.anchorUs = this.elapsedAt(now);
      this.anchorMs = now;
    }
    this.speed = speed;
  }

  stop(hidden = false) {
    try {
      if (this.controller?.state === 'MONITORING') this.controller.control('stop', hidden ? 'page_hidden' : 'user_stopped');
      this.finish();
    } catch (error) {
      this.fail(error);
    }
  }

  private fail(error: unknown) {
    if (this.closed) return;
    console.error('Replay controller error', error);
    try {
      if (this.controller?.state === 'MONITORING') this.controller.control('stop', 'controller_stopped');
    } catch (stopError) {
      console.error('Could not finalize replay', stopError);
    } finally {
      this.finish(error instanceof Error ? error.message : 'Could not play the posture trace');
    }
  }

  private finish(error?: string) {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.timer);
    this.close(error);
  }
}
