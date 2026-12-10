import { useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import type { AdaptiveAxis, HardwareAdaptive, HardwareEvent, HardwareSample } from '../../backend/src/hardware/protocol';
import type { BeltOperation, LocalRun } from './beltController';
import { downloadJson } from './download';
import { formatAngle } from './pose';
import { relativeHardwareOrientation } from '../../ui/hardwareOrientation';
import { DEMO_ADAPTIVE_THRESHOLD_CONFIG, PRODUCTION_ADAPTIVE_THRESHOLD_CONFIG } from '../../processing/adaptiveThresholdConfig';
import { AdaptiveDetails, Values, duration } from './ReportPanels';

interface ControlProps {
  sample: HardwareSample | null;
  unavailable: boolean;
  pending: boolean;
  error: string;
  control: (operation: BeltOperation) => void;
}

const modeSettings = [PRODUCTION_ADAPTIVE_THRESHOLD_CONFIG, DEMO_ADAPTIVE_THRESHOLD_CONFIG];

function ModeGuide() {
  const dialog = useRef<HTMLDialogElement>(null);
  return <>
    <button type="button" className="monitor-button mode-guide" aria-label="Compare Production and Demo modes"
      aria-haspopup="dialog" onClick={() => dialog.current?.showModal()}>i</button>
    <dialog ref={dialog} className="replay-dialog" aria-labelledby="mode-guide-title">
      <h2 id="mode-guide-title">Production and Demo</h2>
      <table className="report-table">
        <thead><tr><td /><th scope="col">Production</th><th scope="col">Demo</th></tr></thead>
        <tbody>
          <tr><th scope="row">Minimum observation</th>{modeSettings.map(config => <td key={config.mode}>{duration(config.minimumObservationDuration)}</td>)}</tr>
          <tr><th scope="row">Evidence smoothing</th>{modeSettings.map(config => <td key={config.mode}>{duration(config.evidenceEmaTau)}</td>)}</tr>
          <tr><th scope="row">Evidence activation</th>{modeSettings.map(config => <td key={config.mode}>{config.evidenceActivationThreshold.toFixed(2)}</td>)}</tr>
          <tr><th scope="row">Maximum threshold change</th>{modeSettings.map(config => <td key={config.mode}>{config.maximumAdjustmentRatePerMinute}°/min</td>)}</tr>
          <tr><th scope="row">Maximum increase</th>{modeSettings.map(config => <td key={config.mode}>{config.maximumAdaptiveAdjustment}°</td>)}</tr>
        </tbody>
      </table>
      <p className="mode-guide-note">Both use 30-second calibration and require 3 seconds of stable deviation for initial feedback. Demo Sessions playback uses Demo mode automatically.</p>
      <div className="report-actions deletion-actions"><button type="button" className="monitor-button" onClick={() => dialog.current?.close()}>Done</button></div>
    </dialog>
  </>;
}

export function MonitoringControls({ sample, unavailable, pending, error, control }: ControlProps) {
  const state = sample?.state;
  const active = state === 'MONITORING' || state === 'CALIBRATING';
  const canEdit = !unavailable && !pending;
  const fresh = sample?.sensorFresh === true;
  const status = unavailable ? 'Controller unavailable'
    : !sample ? 'Starting controller'
    : state === 'FAULT' ? 'Controller needs reset'
    : !fresh ? 'Waiting for fresh belt data'
    : state === 'CALIBRATING' ? 'Calibrating'
    : state === 'MONITORING' ? 'Monitoring'
    : state === 'READY' ? 'Ready'
    : 'Calibration required';
  return (
    <section className="monitor-controls" aria-label="Posture monitoring" data-state={state ?? 'loading'}>
      <div className="monitor-status">
        <span className="monitor-status__dot" data-live={fresh && active ? 'true' : 'false'} aria-hidden="true" />
        <div>
          <strong role="status">{status}</strong>
          {state === 'CALIBRATING' && <p>Hold upright · {Math.floor((sample?.calibrationProgress ?? 0) * 30)} / 30 s</p>}
          {(sample?.fault || error) && <p className="monitor-error">{sample?.fault.replaceAll('_', ' ') || error}</p>}
        </div>
      </div>
      <div className="monitor-actions">
        <div className="mode-choice"><label className="mode-control">
          <span>Mode</span>
          <select value={sample?.adaptiveMode ?? 'PRODUCTION'}
            disabled={!canEdit || !fresh || active || state === 'FAULT'}
            onChange={event => control(event.target.value === 'DEMO' ? 'demo' : 'production')}>
            <option value="PRODUCTION">Production</option>
            <option value="DEMO">Demo</option>
          </select>
        </label><ModeGuide /></div>
        {active ? (
          <button type="button" className="monitor-button monitor-button--stop" disabled={!canEdit} onClick={() => control('stop')}>
            {state === 'CALIBRATING' ? 'Cancel calibration' : 'Stop monitoring'}
          </button>
        ) : state === 'FAULT' ? (
          <button type="button" className="monitor-button" disabled={!canEdit} onClick={() => control('reset')}>Reset controller</button>
        ) : (
          <>
            <button type="button" className="monitor-button" disabled={!canEdit || !fresh}
              onClick={() => control('calibrate')}>{state === 'READY' ? 'Recalibrate' : 'Calibrate'}</button>
            {state === 'READY' && <button type="button" className="monitor-button monitor-button--primary"
              disabled={!canEdit || !fresh} onClick={() => control('start')}>Start monitoring</button>}
          </>
        )}
      </div>
      {state === 'CALIBRATING' && <progress aria-label="Calibration progress" value={sample?.calibrationProgress ?? 0} />}
    </section>
  );
}

const views = ['Summary', 'Posture', 'Adaptive', 'IMU'] as const;
type DashboardView = typeof views[number];
const axes = ['pitch', 'roll'] as const;
const feedbackModes = { NORMAL: 'Normal', PERSISTENT: 'Persistent', HIGH_PERSISTENCE: 'High persistence' };

function adaptiveGate(axis: AdaptiveAxis) {
  if (axis.severe) return 'Severe deviation';
  if (axis.deterioration) return 'Deterioration';
  if (axis.unstable) return 'Unstable';
  return axis.sufficient ? 'Eligible' : 'Learning';
}

function offset(axis: AdaptiveAxis | undefined) {
  return axis ? `${axis.adjustment > 0 ? '+' : ''}${axis.adjustment.toFixed(2)}°` : '—';
}

function PostureReadout({ sample }: { sample: HardwareSample | null }) {
  const fresh = sample?.sensorFresh === true;
  const relative = fresh ? relativeHardwareOrientation(sample) : null;
  const angle = (value: number | undefined) => value === undefined ? '—' : formatAngle(value);
  return <table className="monitor-readings processing-readings" aria-label="Processed posture by axis">
    <thead><tr><td /><th scope="col">Pitch</th><th scope="col">Roll</th></tr></thead>
    <tbody>
      <tr><th scope="row">Filtered</th><td>{angle(fresh ? sample.pitch : undefined)}</td><td>{angle(fresh ? sample.roll : undefined)}</td></tr>
      <tr><th scope="row">Baseline</th><td>{angle(relative ? sample?.basePitch : undefined)}</td><td>{angle(relative ? sample?.baseRoll : undefined)}</td></tr>
      <tr><th scope="row">From baseline</th><td>{angle(relative?.pitch)}</td><td>{angle(relative?.roll)}</td></tr>
      <tr><th scope="row">Deviation / limit</th>
        {relative && sample ? axes.map(axis => {
          const deviation = axis === 'pitch' ? sample.pitchDeviation : sample.rollDeviation;
          const threshold = axis === 'pitch' ? sample.pitchThreshold : sample.rollThreshold;
          return <td key={axis} className="angle-pair" data-outside={deviation > threshold}>
            <strong>{deviation.toFixed(1)}°</strong><span> / {threshold.toFixed(1)}°</span>
          </td>;
        }) : <><td>—</td><td>—</td></>}
      </tr>
    </tbody>
  </table>;
}

function SummaryReadout({ sample, diagnostics, run, correction }: Omit<DashboardProps, 'imuPanel'>) {
  const fresh = sample?.sensorFresh === true;
  const relative = fresh ? relativeHardwareOrientation(sample) : null;
  const active = sample?.state === 'MONITORING';
  const counts = active ? sample : run;
  return <>
    <div className="metric-grid">
      {axes.map((axis, index) => {
        const pitch = axis === 'pitch';
        const angle = fresh ? relative?.[axis] ?? sample[axis] : null;
        const deviation = relative && sample ? pitch ? sample.pitchDeviation : sample.rollDeviation : null;
        const limit = relative && sample ? pitch ? sample.pitchThreshold : sample.rollThreshold : null;
        const outside = deviation !== null && limit !== null && deviation > limit;
        return <div className="metric-card" data-outside={outside} key={axis}>
          <h2>{pitch ? 'Pitch' : 'Roll'}</h2>
          <strong className="metric-value">{angle === null ? '—' : formatAngle(angle)}</strong>
          <span className="metric-caption">{limit === null ? 'Limit —' : `Limit ${limit.toFixed(1)}°`}</span>
          <div className="metric-bar" aria-hidden="true">
            <span style={{ width: limit && deviation !== null ? `${Math.min(1, deviation / limit) * 100}%` : '0%' }} />
          </div>
          <p className="metric-caption">Adaptive offset <strong>{offset(diagnostics?.axes[index])}</strong></p>
        </div>;
      })}
    </div>
    {counts && <div className="run-summary">
      <span>{!active && 'Last run · '}{counts.feedbackCount} feedback · {counts.corrections} {counts.corrections === 1 ? 'correction' : 'corrections'}</span>
      {correction && <span className="last-correction">Last correction {correction.responseSec.toFixed(2)} s</span>}
    </div>}
  </>;
}

function AdaptiveReadout({ sample, diagnostics }: Pick<DashboardProps, 'sample' | 'diagnostics'>) {
  const fresh = sample?.sensorFresh === true;
  const monitoring = fresh && sample.state === 'MONITORING';
  const mode = fresh && sample.feedbackMode ? feedbackModes[sample.feedbackMode] : null;
  return <>
    <div className="metric-grid">
      {axes.map((axis, index) => {
        const reading = diagnostics?.axes[index];
        return <div className="metric-card" key={axis}>
          <div className="metric-heading">
            <h2>{axis === 'pitch' ? 'Pitch' : 'Roll'}</h2>
            {reading && <span className="metric-caption">{monitoring ? adaptiveGate(reading) : 'Standby'}</span>}
          </div>
          <strong className="metric-value">{offset(reading)}</strong>
          <span className="metric-caption">Threshold offset</span>
          <div className="metric-bar" aria-hidden="true"><span style={{ width: `${(reading?.evidence ?? 0) * 100}%` }} /></div>
          <p className="metric-caption">Evidence <strong>{reading?.evidence.toFixed(3) ?? '—'}</strong></p>
        </div>;
      })}
    </div>
    {mode && <p className="adaptive-context">{mode} feedback{monitoring && diagnostics ? ` · ${diagnostics.validSamples} samples · ${duration(diagnostics.observationMs)}` : ''}</p>}
    {monitoring && diagnostics && <Values rows={[
      ['Responses tracked', diagnostics.responseCount],
      ['Feedback reassertion', diagnostics.reassertMs ? duration(diagnostics.reassertMs) : 'None'],
    ]} />}
    <details className="dashboard-disclosure">
      <summary>Full adaptive diagnostics</summary>
      <AdaptiveDetails sample={sample} diagnostics={diagnostics} />
    </details>
  </>;
}

interface DashboardProps {
  sample: HardwareSample | null;
  diagnostics: HardwareAdaptive | null;
  run: LocalRun | null;
  correction: HardwareEvent | null;
  imuPanel: ReactNode;
}

export function MonitorDashboard({ sample, diagnostics, run, correction, imuPanel }: DashboardProps) {
  const [view, setView] = useState<DashboardView>('Summary');
  const pages = useRef<HTMLDivElement>(null);
  const swipe = useRef<{ id: number; x: number; y: number } | null>(null);
  const correctionNeeded = sample?.sensorFresh === true && sample.observing;

  function select(next: DashboardView) {
    if (next === view) return;
    setView(next);
    if (pages.current) pages.current.scrollTop = 0;
  }

  function navigateTabs(event: KeyboardEvent<HTMLDivElement>) {
    const current = views.indexOf(view);
    const index = event.key === 'ArrowRight' ? (current + 1) % views.length
      : event.key === 'ArrowLeft' ? (current + views.length - 1) % views.length
      : event.key === 'Home' ? 0 : event.key === 'End' ? views.length - 1 : -1;
    if (index === -1) return;
    event.preventDefault();
    select(views[index]);
    event.currentTarget.querySelectorAll('button')[index]?.focus();
  }

  function beginSwipe(event: PointerEvent<HTMLDivElement>) {
    if (event.pointerType !== 'touch' || (event.target instanceof Element && event.target.closest('button, input, select, summary, a'))) return;
    swipe.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
  }

  function finishSwipe(event: PointerEvent<HTMLDivElement>) {
    const start = swipe.current;
    if (start?.id !== event.pointerId) return;
    swipe.current = null;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (Math.abs(dx) < 45 || Math.abs(dx) <= Math.abs(dy) * 1.5) return;
    const next = views[views.indexOf(view) + (dx < 0 ? 1 : -1)];
    if (next) select(next);
  }

  const panels: Record<DashboardView, ReactNode> = {
    Summary: <SummaryReadout sample={sample} diagnostics={diagnostics} run={run} correction={correction} />,
    Posture: <PostureReadout sample={sample} />,
    Adaptive: <AdaptiveReadout sample={sample} diagnostics={diagnostics} />,
    IMU: imuPanel,
  };

  return <section className="live-dashboard" aria-label="Live dashboard">
    <div className="dashboard-toolbar">
      <div className="dashboard-tabs" role="tablist" aria-label="Live readings" onKeyDown={navigateTabs}>
        {views.map(item => <button key={item} type="button" role="tab" id={`dashboard-tab-${item}`}
          aria-controls={`dashboard-panel-${item}`} aria-selected={view === item} tabIndex={view === item ? 0 : -1}
          onClick={() => select(item)}>{item}</button>)}
      </div>
      <span className="feedback-text" role="status" data-active={correctionNeeded}>{correctionNeeded ? 'Correction needed' : 'Feedback idle'}</span>
    </div>
    <div className="dashboard-pages" ref={pages} onPointerDown={beginSwipe} onPointerUp={finishSwipe} onPointerCancel={() => { swipe.current = null; }}>
      {views.map(item => <div key={item} id={`dashboard-panel-${item}`} className="dashboard-view" role="tabpanel"
        aria-labelledby={`dashboard-tab-${item}`} tabIndex={0} hidden={view !== item}>{panels[item]}</div>)}
    </div>
    {run && sample?.state !== 'MONITORING' && <button className="trace-button dashboard-download" type="button"
      onClick={() => downloadJson('posture-run.json', run)}>Download last run</button>}
  </section>;
}
