/// <reference lib="webworker" />
import { BeltController, type BeltOutput } from './beltController';
import { ImuSampler, inputBufferUs, type ImuCommand, type ImuSample } from './virtualImu';
import type { ReplayStatus } from './replay';
import { ReplayPlayer } from './replayPlayer';
import type { MountChain } from './beltFrame';
import type { RecordingMessage } from '../../backend/src/hardware/virtualContract';

export type StudioSample = BeltOutput | { kind: 'imu'; sample: ImuSample } | { kind: 'imu-batch'; samples: ImuSample[] }
  | { kind: 'replay'; state: ReplayStatus | null; error?: string };

const scope = self as unknown as DedicatedWorkerGlobalScope;
let sampler: ImuSampler | undefined;
let controller: BeltController | undefined;
let windowOriginMs = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let hidden = false;
let chain: MountChain | undefined;
let record: (message: RecordingMessage) => void;
let replay: ReplayPlayer | undefined;
const clockUs = () => Math.round((performance.timeOrigin - windowOriginMs + performance.now()) * 1000);
const post = (message: StudioSample) => scope.postMessage(message);

function controllerFailed(error: unknown) {
  controller = undefined;
  console.error('Posture controller error', error);
  post({ kind: 'controller-error' });
}

function sample() {
  if (!sampler) return;
  const measurement = sampler.tick(clockUs());
  if (measurement) {
    if (!replay) post({ kind: 'imu', sample: measurement });
    try {
      controller?.input(measurement);
    } catch (error) {
      controllerFailed(error);
    }
  }
  timer = setTimeout(sample, Math.max(1, (sampler.nextDeadlineUs - clockUs()) / 1000));
}

scope.onmessage = ({ data }: MessageEvent<ImuCommand>) => {
  try {
    switch (data.kind) {
      case 'start':
        clearTimeout(timer);
        windowOriginMs = data.windowOriginMs;
        chain = data.chain;
        record = message => data.recordingPort?.postMessage(message);
        sampler = new ImuSampler(chain, data.motion, clockUs());
        sample();
        void BeltController.create(message => { if (!replay) post(message); }, () => clockUs() - inputBufferUs,
          record, windowOriginMs)
          .then(value => { controller = value; }).catch(controllerFailed);
        break;
      case 'motion':
        sampler?.enqueue(data.motion);
        break;
      case 'belt-control':
        if (replay) {
          post({ kind: 'belt-ack', ok: false, reason: 'Stop the replay before using manual controls' });
        } else if (!hidden || data.operation === 'stop') {
          controller?.control(data.operation);
        } else {
          post({ kind: 'belt-ack', ok: false, reason: 'Posture controls require a visible page' });
        }
        break;
      case 'replay-start':
        if (hidden || replay || !chain || !controller || controller.state === 'MONITORING' || controller.state === 'CALIBRATING') {
          post({ kind: 'replay', state: null, error: 'Replay requires an idle controller on a visible page' });
          break;
        }
        replay = new ReplayPlayer(chain, data.profile, data.speed, post, record, error => {
          replay = undefined;
          post({ kind: 'replay', state: null, error });
        });
        void replay.start();
        break;
      case 'replay-speed':
        replay?.changeSpeed(data.speed);
        break;
      case 'replay-stop':
        replay?.stop();
        break;
      case 'visibility':
        hidden = data.hidden;
        if (hidden) {
          replay?.stop(true);
          controller?.suspend();
        }
        break;
    }
  } catch (error) {
    controllerFailed(error);
  }
};
