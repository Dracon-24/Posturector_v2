import { parseHardwareLine, type HardwareAck, type HardwareAdaptive, type HardwareEvent, type HardwareSample }
  from '../../backend/src/hardware/protocol';
import { recordingLimits } from '../../backend/src/hardware/recording';
import { demoAdaptiveTuning, replayDurationUs, virtualInput, type RecordingFrame, type RecordingMessage, type ReplayProfile, type VirtualEndReason } from '../../backend/src/hardware/virtualContract';
import createBeltCore, { type BeltCore } from './generated/belt-core.mjs';
import binaryUrl from './generated/belt-core.wasm?url';
import type { ImuSample } from './virtualImu';

const operations = { heartbeat: 1, calibrate: 2, start: 3, stop: 4, demo: 5, production: 6, reset: 7 } as const;
type Operation = keyof typeof operations;
export type BeltOperation = Exclude<Operation, 'heartbeat'>;
type EndReason = VirtualEndReason;

export interface LocalRun {
  source: 'virtual-imu';
  replayProfile?: ReplayProfile;
  calibration: Pick<HardwareSample, 'calibrationId' | 'calibrationDurationMs' | 'calibrationSamples' |
    'basePitch' | 'baseRoll' | 'pitchStd' | 'rollStd'>;
  mode: 'PRODUCTION' | 'DEMO';
  startedUs: number;
  endedUs: number;
  endReason: EndReason;
  sampleCount: number;
  feedbackCount: number;
  corrections: number;
  events: HardwareEvent[];
}

export type BeltOutput =
  | { kind: 'posture'; sample: HardwareSample }
  | { kind: 'belt-event'; event: HardwareEvent }
  | { kind: 'adaptive'; snapshot: HardwareAdaptive }
  | { kind: 'belt-ack'; ok: boolean; reason: string }
  | { kind: 'run-completed'; run: LocalRun }
  | { kind: 'controller-error' };

type CurrentRun = Omit<LocalRun, 'endedUs' | 'endReason' | 'feedbackCount' | 'corrections'>;
const noAxes = [0, 0, 0] as const;

export class BeltController {
  private core!: BeltCore;
  private lastTimeUs = 0;
  private nextHeartbeatUs = 0;
  private latest: HardwareSample | null = null;
  private lastPublishedUs = 0;
  private ack: HardwareAck | null = null;
  private run: CurrentRun | null = null;
  private ending: EndReason | null = null;
  private snapshot = false;
  private batch: RecordingFrame[] = [];
  private adaptiveCount = 0;

  private constructor(private emit: (message: BeltOutput) => void,
    private record: (message: RecordingMessage) => void, private timeOriginMs: number, private replayProfile?: ReplayProfile) {}

  static async create(emit: (message: BeltOutput) => void, clockUs: () => number,
    record: (message: RecordingMessage) => void, timeOriginMs: number, replayProfile?: ReplayProfile) {
    const controller = new BeltController(emit, record, timeOriginMs, replayProfile);
    controller.core = await createBeltCore({
      locateFile: () => binaryUrl,
      print: line => controller.receive(line),
      printErr: line => console.error(line),
    });
    const seed = crypto.getRandomValues(new Uint32Array(2));
    controller.lastTimeUs = Math.max(0, clockUs());
    controller.core._belt_init(controller.lastTimeUs, seed[0], seed[1]);
    return controller;
  }

  get state() { return this.latest?.state; }

  private receive(line: string) {
    const frame = parseHardwareLine(line);
    if (!frame) throw new Error('Invalid virtual firmware output');
    switch (frame.type) {
      case 'ack':
        this.ack = frame;
        break;
      case 'adaptive':
        if (this.run && this.adaptiveCount < recordingLimits.adaptive) {
          this.adaptiveCount++;
          this.recordFrame(frame);
        }
        this.emit({ kind: 'adaptive', snapshot: frame });
        break;
      case 'event':
        if (this.run) {
          this.run.events.push(frame);
          this.recordFrame(frame);
        }
        this.emit({ kind: 'belt-event', event: frame });
        break;
      case 'sample':
        this.receiveSample(frame);
        break;
    }
  }

  private recordFrame(frame: RecordingFrame) {
    this.batch.push(frame);
    if (this.batch.length >= 50) this.flush();
  }

  private flush() {
    if (!this.batch.length) return;
    this.record({ kind: 'frames', frames: this.batch });
    this.batch = [];
  }

  private receiveSample(sample: HardwareSample) {
    const previous = this.latest;
    this.latest = sample;
    if (this.run) {
      if (sample.state === 'MONITORING') {
        if (sample.sensorFresh && !this.snapshot) {
          this.run.sampleCount++;
          this.recordFrame(sample);
        }
      } else {
        const finished: LocalRun = {
          ...this.run, endedUs: sample.tUs,
          endReason: this.ending ?? (sample.state === 'FAULT' ? 'device_fault'
            : !sample.sensorFresh ? 'sensor_unavailable' : 'controller_stopped'),
          feedbackCount: sample.feedbackCount, corrections: sample.corrections,
        };
        this.run = null;
        this.flush();
        this.record({ kind: 'finish', finish: { endedUs: finished.endedUs, endReason: finished.endReason, finalSequence: sample.seq } });
        this.emit({ kind: 'run-completed', run: finished });
      }
    }
    if (this.snapshot || !previous || sample.tUs - this.lastPublishedUs >= 100_000 ||
        previous.state !== sample.state || previous.sensorFresh !== sample.sensorFresh ||
        previous.pwm !== sample.pwm || previous.observing !== sample.observing) {
      this.lastPublishedUs = sample.tUs;
      this.emit({ kind: 'posture', sample });
    }
  }

  private publishSnapshot() {
    this.snapshot = true;
    try {
      this.core._belt_snapshot();
    } finally {
      this.snapshot = false;
    }
  }

  private issue(operation: Operation) {
    this.ack = null;
    this.core._belt_command(this.lastTimeUs, operations[operation]);
    // The compiled controller calls print synchronously during a command.
    return this.ack as HardwareAck | null;
  }

  input(sample: ImuSample) {
    this.lastTimeUs = Math.max(this.lastTimeUs, sample.timestampUs);
    const { accelerationG: a, firmwareGyroscopeDps: gyro } = sample;
    if (gyro) {
      // Match the decoded signed 16-bit MPU input range at ±250 dps.
      const limit = (value: number) => Math.min(32767 / 131, Math.max(-32768 / 131, value));
      this.core._belt_step(this.lastTimeUs, 0, ...a, limit(gyro[0]), limit(gyro[1]), limit(gyro[2]));
    } else if (sample.discontinuity !== 'start') {
      this.core._belt_step(this.lastTimeUs, 2, ...noAxes, ...noAxes);
      this.publishSnapshot();
    }
    if (this.run?.replayProfile && this.lastTimeUs - this.run.startedUs >= replayDurationUs) this.control('stop', 'replay_completed');
    else if (this.run && this.run.events.length >= recordingLimits.events - 6) this.control('stop', 'evidence_limit');
    else if (this.run && this.run.sampleCount >= recordingLimits.samples) this.control('stop', 'recording_limit');
    // Execute the controller at the new clock before renewing the host lease.
    // A suspended worker cannot conceal a gap by acknowledging first.
    if (this.lastTimeUs >= this.nextHeartbeatUs) {
      this.issue('heartbeat');
      this.nextHeartbeatUs = this.lastTimeUs + 700_000;
    }
  }

  control(operation: BeltOperation, reason: EndReason = 'user_stopped') {
    const previous = this.latest;
    if (!previous) {
      this.emit({ kind: 'belt-ack', ok: false, reason: 'Waiting for a virtual IMU sample' });
      return false;
    }
    this.ending = operation === 'stop' ? reason : null;
    const ack = this.issue(operation);
    if (operation === 'start' && ack?.ok) {
      const { calibrationId, calibrationDurationMs, calibrationSamples, basePitch, baseRoll, pitchStd, rollStd } = previous;
      this.run = {
        source: 'virtual-imu',
        ...(this.replayProfile && { replayProfile: this.replayProfile }),
        calibration: { calibrationId, calibrationDurationMs, calibrationSamples, basePitch, baseRoll, pitchStd, rollStd },
        mode: previous.adaptiveMode ?? 'PRODUCTION', startedUs: this.lastTimeUs, sampleCount: 0, events: [],
      };
      this.adaptiveCount = 0;
      this.record({ kind: 'begin', start: { id: crypto.randomUUID(), timeOriginMs: this.timeOriginMs,
        startedUs: this.lastTimeUs, baseline: previous, virtualInput, ...(this.replayProfile && { replayProfile: this.replayProfile }),
        ...(previous.adaptiveMode === 'DEMO' && { adaptiveTuning: demoAdaptiveTuning }) } });
    }
    this.emit({ kind: 'belt-ack', ok: ack?.ok ?? false, reason: ack?.reason ?? 'No controller acknowledgement' });
    this.publishSnapshot();
    this.ending = null;
    return ack?.ok ?? false;
  }

  suspend() {
    if (this.latest?.state === 'MONITORING' || this.latest?.state === 'CALIBRATING') {
      this.control('stop', 'page_hidden');
    }
  }
}
