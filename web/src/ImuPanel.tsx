import { useRef, useState } from 'react';
import type { MountChain } from './beltFrame';
import type { PoseMotion } from './poseMotion';
import type { StudioSample } from './imuWorker';
import type { BeltOperation, LocalRun } from './beltController';
import type { HardwareAdaptive, HardwareEvent, HardwareSample } from '../../backend/src/hardware/protocol';
import type { ReplayProfile } from '../../backend/src/hardware/virtualContract';
import { downloadJson } from './download';
import type { ReplaySpeed, ReplayStatus } from './replay';
import { imuProfile, inputBufferUs, mountFrame, periodUs, type ImuCommand, type ImuSample } from './virtualImu';

const traceWindowUs = 12_000_000;
const displayFreshMs = 150;
const axes = ['X', 'Y', 'Z'] as const;

export function useVirtualImu() {
  const worker = useRef<Worker | null>(null);
  const trace = useRef<ImuSample[]>([]);
  const lastUpdateUs = useRef<number | null>(null);
  const freshnessTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const replayClock = useRef(false);
  const [reading, setReading] = useState<ImuSample | null>(null);
  const [error, setError] = useState(false);
  const [posture, setPosture] = useState<HardwareSample | null>(null);
  const [adaptive, setAdaptive] = useState<HardwareAdaptive | null>(null);
  const [displayFresh, setDisplayFresh] = useState(false);
  const [visible, setVisible] = useState(true);
  const [run, setRun] = useState<LocalRun | null>(null);
  const [correction, setCorrection] = useState<HardwareEvent | null>(null);
  const [controllerError, setControllerError] = useState(false);
  const [commandError, setCommandError] = useState('');
  const [pending, setPending] = useState(false);
  const [replay, setReplay] = useState<ReplayStatus | null>(null);

  function visibility() {
    setVisible(!document.hidden);
    if (document.hidden) setDisplayFresh(false);
    send({ kind: 'visibility', hidden: document.hidden });
  }

  function send(command: ImuCommand) {
    worker.current?.postMessage(command);
  }

  return {
    reading,
    error,
    posture: posture && (!displayFresh || !visible) ? { ...posture, sensorFresh: false } : posture,
    adaptive: posture && displayFresh && visible && adaptive?.bootId === posture.bootId &&
      posture.tUs - adaptive.tUs < 2_500_000 ? adaptive : null,
    run,
    correction,
    controllerError,
    commandError,
    pending,
    replay,
    startReplay(profile: ReplayProfile, speed: ReplaySpeed) {
      setReplay({ profile, speed, phase: 'preparing', elapsedUs: 0 });
      setCommandError('');
      send({ kind: 'replay-start', profile, speed });
    },
    replaySpeed(speed: ReplaySpeed) { send({ kind: 'replay-speed', speed }); },
    stopReplay() { send({ kind: 'replay-stop' }); },
    control(operation: BeltOperation) {
      setPending(true);
      send({ kind: 'belt-control', operation });
    },
    start(chain: MountChain, motion: PoseMotion, recordingPort?: MessagePort) {
      try {
        const instance = new Worker(new URL('./imuWorker.ts', import.meta.url), { type: 'module' });
        worker.current = instance;
        instance.onmessage = ({ data }: MessageEvent<StudioSample>) => {
          switch (data.kind) {
            case 'imu':
            case 'imu-batch': {
              const batch = data.kind === 'imu' ? [data.sample] : data.samples;
              const sample = batch.at(-1);
              if (!sample) break;
              trace.current.push(...batch);
              while (trace.current[0].timestampUs < sample.timestampUs - traceWindowUs) trace.current.shift();
              if (lastUpdateUs.current === null || sample.timestampUs - lastUpdateUs.current >= 100_000 || sample.discontinuity) {
                lastUpdateUs.current = sample.timestampUs;
                setReading(sample);
              }
              break;
            }
            case 'posture': {
              const sample = data.sample;
              setPosture(sample);
              clearTimeout(freshnessTimer.current);
              const remaining = replayClock.current ? displayFreshMs : sample.lastSampleUs === undefined ? 0
                : displayFreshMs - (performance.now() - sample.lastSampleUs / 1000);
              const fresh = sample.sensorFresh === true && remaining > 0 && !document.hidden;
              setDisplayFresh(fresh);
              if (fresh) freshnessTimer.current = setTimeout(() => setDisplayFresh(false), remaining);
              break;
            }
            case 'belt-event':
              if (data.event.kind === 'correction') setCorrection(data.event);
              break;
            case 'adaptive':
              setAdaptive(data.snapshot);
              break;
            case 'belt-ack':
              setPending(false);
              setCommandError(data.ok ? '' : data.reason.replaceAll('_', ' '));
              if (data.ok && data.reason === 'monitoring') setCorrection(null);
              break;
            case 'run-completed':
              setRun(data.run);
              break;
            case 'replay': {
              const active = data.state !== null;
              if (active !== replayClock.current) {
                replayClock.current = active;
                trace.current = [];
                lastUpdateUs.current = null;
                clearTimeout(freshnessTimer.current);
                setReading(null);
                setDisplayFresh(false);
                setPosture(null);
                setAdaptive(null);
                setCorrection(null);
              }
              setReplay(data.state);
              if (data.error) setCommandError(data.error);
              break;
            }
            case 'controller-error':
              setPending(false);
              setControllerError(true);
              setDisplayFresh(false);
              setReplay(null);
              break;
          }
        };
        instance.onerror = () => { setError(true); setPending(false); setDisplayFresh(false); setReplay(null); };
        instance.postMessage({ kind: 'start', chain, motion, windowOriginMs: performance.timeOrigin, recordingPort } satisfies ImuCommand,
          recordingPort ? [recordingPort] : []);
        document.addEventListener('visibilitychange', visibility);
        visibility();
      } catch {
        setError(true);
      }
    },
    motion(motion: PoseMotion) {
      send({ kind: 'motion', motion });
    },
    close() {
      document.removeEventListener('visibilitychange', visibility);
      clearTimeout(freshnessTimer.current);
      worker.current?.terminate();
      worker.current = null;
    },
    download() {
      if (!trace.current.length) return;
      const data = {
        source: 'virtual-imu',
        profile: imuProfile,
        mount: mountFrame,
        periodUs,
        inputBufferUs,
        ...(replay && { replayProfile: replay.profile }),
        units: { acceleration: 'g', gyro: 'degrees/second', timestamp: replay ? 'microseconds on replay clock' : 'microseconds since page time origin' },
        samples: trace.current,
      };
      downloadJson('virtual-imu-trace.json', data);
    },
  };
}

function fixed(value: number, digits: number) {
  return (Math.abs(value) < 0.5 * 10 ** -digits ? 0 : value).toFixed(digits);
}

export function ImuPanel({ reading, error, download }: Pick<ReturnType<typeof useVirtualImu>, 'reading' | 'error' | 'download'>) {
  const rate = reading?.actualRateHz;
  const metric = error ? 'Unavailable' : rate == null ? 'Starting…' : `${rate.toFixed(1)} Hz`;
  return (
    <section className="imu-panel" aria-labelledby="imu-title">
      <div className="imu-heading">
        <h2 id="imu-title">Virtual IMU</h2>
        <span className="imu-rate">{metric}</span>
      </div>
      <table className="imu-readings">
        <thead>
          <tr><td /><th scope="col">X</th><th scope="col">Y</th><th scope="col">Z</th></tr>
        </thead>
        <tbody>
          <tr>
            <th scope="row">Accel <span>g</span></th>
            {axes.map((axis, i) => <td key={axis}>{reading && !error ? fixed(reading.accelerationG[i], 3) : '—'}</td>)}
          </tr>
          <tr>
            <th scope="row">Gyro <span>°/s</span></th>
            {axes.map((axis, i) => <td key={axis}>{reading?.gyroscopeDps && !error ? fixed(reading.gyroscopeDps[i], 1) : '—'}</td>)}
          </tr>
        </tbody>
      </table>
      <p className="imu-tilt">
        Belt tilt <span>Pitch {reading && !error ? fixed(reading.gravityTiltDeg.pitch, 1) + '°' : '—'}</span>
        <span>Roll {reading && !error ? fixed(reading.gravityTiltDeg.roll, 1) + '°' : '—'}</span>
      </p>
      <button type="button" className="trace-button" disabled={!reading} onClick={download}>Download trace <span>Last 12 s</span></button>
    </section>
  );
}
