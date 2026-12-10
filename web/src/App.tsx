import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { clamp, direction, dragAngles, formatAngle, jointAngles, neutralPose,
  pivots, pivotLabels, type Angles, type Axis, type Pivot, type Pose, type View } from './pose';
import { mountStudioScene, type SceneStatus } from './studioScene';
import { dragBlendUs, poseAt, poseClockUs, restMotion, type PoseMotion } from './poseMotion';
import { ImuPanel, useVirtualImu } from './ImuPanel';
import { MonitorDashboard, MonitoringControls } from './MonitoringPanel';
import { SaveIndicator } from './ReportPanels';
import { History, SavedSession, Settings } from './SavedWorkspace';
import { useSessionStore } from './useSessionStore';
import { replayPose, type ReplayReport } from './replay';
import { ReplayPicker, ReplayProgress } from './ReplayControls';
import { SaveSessionPrompt } from './SaveSessionPrompt';

const destinations = ['Monitor', 'Session', 'History', 'Settings'] as const;
type Destination = typeof destinations[number];

const viewOptions: { value: View; label: string }[] = [
  { value: 'front', label: 'Front' },
  { value: 'side', label: 'Side' },
  { value: 'three-quarter', label: 'Three-quarter' },
];

const instructions: Record<View, string> = {
  front: 'Drag a pivot left or right to tilt.',
  side: 'Drag a pivot left or right to bend.',
  'three-quarter': 'Drag a pivot sideways to tilt, or up and down to bend.',
};

const about: Record<Pivot, string> = {
  pelvis: 'Seated base',
  lumbar: 'Belt-mounted joint',
  chest: 'Upper torso',
};

interface Drag {
  pointer: number;
  pivot: Pivot;
  target: HTMLButtonElement;
  view: View;
  x: number;
  y: number;
  travel: number;
}

function AxisControl({ axis, pivot, input, disabled, onChange }: {
  axis: Axis; pivot: Pivot; input: Angles; disabled: boolean; onChange: (axis: Axis, value: number) => void;
}) {
  const angle = jointAngles(pivot, input)[axis];
  const description = axis === 'pitch'
    ? { name: 'Pitch', low: 'Backward', high: 'Forward' }
    : { name: 'Roll', low: 'Left', high: 'Right' };
  return (
    <div className="axis-control">
      <div className="axis-control__heading">
        <label htmlFor={axis}>{description.name}</label>
        <output htmlFor={axis}>{formatAngle(angle)}</output>
      </div>
      <div className="axis-control__track">
        <input id={axis} type="range" min={-100} max={100} step={1} disabled={disabled} value={Math.round(input[axis] * 100)}
          aria-valuetext={`${direction(axis, angle)}, ${Math.abs(angle).toFixed(1)} degrees`}
          onChange={event => onChange(axis, Number(event.target.value) / 100)} />
        <span aria-hidden="true" className="axis-control__center" />
      </div>
      <div className="axis-control__labels"><span>{description.low}</span><span>{description.high}</span></div>
    </div>
  );
}

export default function App() {
  const [destination, setDestination] = useState<Destination>('Monitor');
  const [selectedSession, setSelectedSession] = useState<{ id: string } | { demo: ReplayReport }>();
  const [pose, setPose] = useState<Pose>(neutralPose);
  const [view, setView] = useState<View>('three-quarter');
  const [activePivot, setActivePivot] = useState<Pivot>('lumbar');
  const [dragging, setDragging] = useState<Pivot | null>(null);
  const [status, setStatus] = useState<SceneStatus>('loading');
  const current = useRef(pose);
  const canvas = useRef<HTMLCanvasElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const scene = useRef<ReturnType<typeof mountStudioScene> | null>(null);
  const markers = useRef<Partial<Record<Pivot, HTMLButtonElement>>>({});
  const drag = useRef<Drag | null>(null);
  const motion = useRef(restMotion);
  const renderedMotion = useRef(restMotion);
  const imu = useVirtualImu();
  const sessions = useSessionStore();
  const lastSavedId = sessions.lastSaved?.id;
  const replay = imu.replay;
  const replaying = replay !== null;
  const displayedPose = replay ? replayPose(replay.profile, replay.elapsedUs) : pose;

  function navigate(next: Destination) {
    setDestination(next);
    window.scrollTo(0, 0);
  }

  function openSession(id: string) {
    setSelectedSession({ id });
    navigate('Session');
  }

  function openDemo(demo: ReplayReport) {
    setSelectedSession({ demo });
    navigate('Session');
  }

  function forgetSessions(ids: string[]) {
    sessions.forget(ids);
    setSelectedSession(selection => selection && 'id' in selection && ids.includes(selection.id) ? undefined : selection);
  }

  function publish(next: Pose, durationUs = dragBlendUs, curve: PoseMotion['curve'] = 'linear', startUs = poseClockUs()) {
    motion.current = { startUs, durationUs, from: poseAt(motion.current, startUs), to: next, curve };
    current.current = next;
    imu.motion(motion.current);
    setPose(next);
  }

  function holdMotion() {
    const timeUs = poseClockUs();
    if (timeUs < motion.current.startUs + motion.current.durationUs) {
      publish(poseAt(motion.current, timeUs), 0, 'linear', timeUs);
    }
  }

  function endDrag() {
    const active = drag.current;
    if (!active) return;
    drag.current = null;
    if (active.target.hasPointerCapture(active.pointer)) active.target.releasePointerCapture(active.pointer);
    setDragging(null);
    holdMotion();
  }

  useEffect(() => {
    let mounted: ReturnType<typeof mountStudioScene> | undefined;
    try {
      mounted = mountStudioScene(canvas.current!, viewport.current!, markers.current, setStatus,
        chain => imu.start(chain, motion.current, sessions.recordingPort()));
      scene.current = mounted;
    } catch (error) {
      console.error('Could not start the posture viewer', error);
      setStatus('unavailable');
    }
    window.addEventListener('blur', endDrag);
    return () => {
      scene.current = null;
      mounted?.dispose();
      window.removeEventListener('blur', endDrag);
      imu.close();
    };
  }, []);

  useLayoutEffect(() => {
    if (replay) {
      const startUs = poseClockUs();
      renderedMotion.current = { startUs, durationUs: 40_000, from: poseAt(renderedMotion.current, startUs),
        to: replayPose(replay.profile, replay.elapsedUs), curve: 'linear' };
    } else {
      renderedMotion.current = motion.current;
    }
    scene.current?.update(renderedMotion.current, view);
  }, [pose, view, replay]);

  function beginDrag(event: PointerEvent<HTMLButtonElement>, pivot: Pivot) {
    if (event.button !== 0 || drag.current) return;
    holdMotion();
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      pointer: event.pointerId, target: event.currentTarget, pivot, view,
      x: event.clientX, y: event.clientY,
      travel: Math.max(100, (viewport.current?.clientHeight ?? 500) * 0.28),
    };
    setActivePivot(pivot);
    setDragging(pivot);
  }

  function moveDrag(event: PointerEvent<HTMLButtonElement>) {
    const active = drag.current;
    if (!active || active.pointer !== event.pointerId) return;
    const previous = current.current[active.pivot];
    const next = dragAngles(active.view, previous, event.clientX - active.x, event.clientY - active.y, active.travel);
    active.x = event.clientX;
    active.y = event.clientY;
    if (next.pitch !== previous.pitch || next.roll !== previous.roll) {
      publish({ ...current.current, [active.pivot]: next });
    }
  }

  function finishPointer(event: PointerEvent<HTMLButtonElement>) {
    if (drag.current?.pointer === event.pointerId) endDrag();
  }

  function nudge(event: KeyboardEvent<HTMLButtonElement>, pivot: Pivot) {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft' &&
        event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    const horizontal = event.key === 'ArrowRight' || event.key === 'ArrowLeft';
    if (!horizontal && view !== 'three-quarter') return;
    event.preventDefault();
    endDrag();
    setActivePivot(pivot);
    const sign = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : -1;
    const move = dragAngles(view, current.current[pivot], horizontal ? sign : 0, horizontal ? 0 : sign, 20);
    publish({ ...current.current, [pivot]: move });
  }

  function reset() {
    endDrag();
    const durationUs = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 320_000;
    publish(neutralPose, durationUs, 'ease-out');
  }

  function updateAxis(axis: Axis, value: number) {
    endDrag();
    publish({ ...current.current, [activePivot]: { ...current.current[activePivot], [axis]: clamp(value) } });
  }

  const saveIndicator = sessions.save.phase === 'saved' && !lastSavedId ? null : <SaveIndicator save={sessions.save} onRetry={sessions.retry}
    onOpen={lastSavedId ? () => openSession(lastSavedId) : undefined} />;

  return (
    <>
      <header className="app-header">
        <div className="app-header__inner">
          <div className="wordmark"><span className="brand-mark" aria-hidden="true"><i /><i /><i /></span> Posturector</div>
          <nav className="app-nav" aria-label="Main navigation">
            {destinations.map(next => <button type="button" key={next} aria-current={destination === next ? 'page' : undefined}
              onClick={() => navigate(next)}>{next}</button>)}
          </nav>
          <button className="reset" type="button" onClick={reset} disabled={replaying} hidden={destination !== 'Monitor'}><span aria-hidden="true">↺</span> Reset pose</button>
        </div>
      </header>
      <main className={`main${destination === 'Monitor' ? ' main--monitor' : ''}`}>
        {destination !== 'Monitor' && saveIndicator}
        <div className="monitor-screen" hidden={destination !== 'Monitor'}>
          <div className="monitor-top">
            <h1>Monitor</h1>
            {replay ? <ReplayProgress state={replay} changeSpeed={imu.replaySpeed} stop={imu.stopReplay} /> : <MonitoringControls sample={imu.posture} pending={imu.pending} error={imu.commandError}
              unavailable={imu.controllerError || imu.error || status === 'failed' || status === 'unavailable'}
              control={imu.control} />}
          </div>
          <div className="workspace">
            <section className="stage" aria-label="3D seated mannequin" aria-describedby="stage-tip">
              <div className="stage-toolbar">
                <div className="view-picker" role="group" aria-label="Camera view">
                  {viewOptions.map(option => (
                    <button type="button" key={option.value} aria-pressed={view === option.value}
                      onClick={() => { endDrag(); setView(option.value); }}>{option.label}</button>
                  ))}
                </div>
                <p id="stage-tip" className="stage-tip">{replaying ? 'The demo drives the figure.' : instructions[view]}</p>
                <ReplayPicker canPlay={!replaying && !imu.pending && imu.posture?.sensorFresh === true && status === 'ready' &&
                  imu.posture.state !== 'MONITORING' && imu.posture.state !== 'CALIBRATING'} openSaved={openDemo}
                  start={(profile, speed) => { endDrag(); imu.startReplay(profile, speed); }} />
              </div>
              <div className="viewport" ref={viewport} data-status={status}
                data-pwm={imu.posture?.sensorFresh ? imu.posture.pwm : 0}
                data-observing={imu.posture?.sensorFresh && imu.posture.observing ? 'true' : 'false'}>
                <canvas ref={canvas} aria-hidden="true" />
                {pivots.map(pivot => (
                  <button key={pivot} type="button"
                    ref={node => { if (node) markers.current[pivot] = node; else delete markers.current[pivot]; }}
                    hidden={status !== 'ready'}
                    disabled={replaying}
                    className={`pivot-marker${dragging === pivot ? ' pivot-marker--dragging' : ''}`}
                    aria-label={`Drag ${pivotLabels[pivot].toLowerCase()} pivot`} aria-pressed={activePivot === pivot}
                    onClick={() => setActivePivot(pivot)} onPointerDown={event => beginDrag(event, pivot)}
                    onPointerMove={moveDrag} onPointerUp={finishPointer}
                    onPointerCancel={finishPointer} onLostPointerCapture={finishPointer}
                    onKeyDown={event => nudge(event, pivot)}>
                    <span className="pivot-marker__dot" aria-hidden="true" />
                    <span className="pivot-marker__label" aria-hidden="true">{pivotLabels[pivot]}</span>
                  </button>
                ))}
                {status !== 'ready' && (
                  <div className="viewer-status" role="status">
                    {status === 'loading' ? 'Loading the 3D figure…' :
                      status === 'paused' ? 'Graphics are paused. Waiting for the viewer to recover…' :
                      status === 'failed' ? 'The 3D figure could not load. Reload the page to try again.' :
                      'The 3D viewer requires WebGL. Open this page in a WebGL-enabled browser.'}
                  </div>
                )}
              </div>
            </section>
            <div className="control-rail">
              <section className="controls" aria-labelledby="controls-title">
                <h2 id="controls-title">Joint controls</h2>
                <div className="joint-picker" role="group" aria-label="Joint selection">
                  {[...pivots].reverse().map(pivot => (
                    <button key={pivot} type="button" aria-pressed={activePivot === pivot}
                      aria-label={`${pivotLabels[pivot]} ${about[pivot]}`}
                      onClick={() => { endDrag(); setActivePivot(pivot); }}>{pivotLabels[pivot]}</button>
                  ))}
                </div>
                <div className="axis-controls" role="group" aria-label={`${pivotLabels[activePivot]} angles`}>
                  <AxisControl axis="pitch" pivot={activePivot} input={displayedPose[activePivot]} disabled={replaying} onChange={updateAxis} />
                  <AxisControl axis="roll" pivot={activePivot} input={displayedPose[activePivot]} disabled={replaying} onChange={updateAxis} />
                </div>
              </section>
              <MonitorDashboard sample={imu.posture} diagnostics={imu.adaptive} run={imu.run} correction={imu.correction}
                imuPanel={<ImuPanel reading={imu.reading} error={imu.error || status === 'failed' || status === 'unavailable'} download={imu.download} />} />
              {destination === 'Monitor' && saveIndicator}
            </div>
          </div>
        </div>
        {destination === 'Session' && <div data-destination="session">
          <SavedSession id={selectedSession ? 'id' in selectedSession ? selectedSession.id : undefined : lastSavedId}
            demo={selectedSession && 'demo' in selectedSession ? selectedSession.demo : undefined} openDemo={openDemo} openHistory={() => navigate('History')} />
        </div>}
        <History active={destination === 'History'} latestId={lastSavedId} onOpen={openSession} onDeleted={forgetSessions} />
        {destination === 'Settings' && <Settings sample={imu.posture} />}
      </main>
      <SaveSessionPrompt drafts={sessions.drafts} decide={sessions.decide} />
    </>
  );
}
