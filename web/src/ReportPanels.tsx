import type { ReactNode } from 'react';
import type { HardwareAdaptive, HardwareSample } from '../../backend/src/hardware/protocol';
import { hardwareAxisDescription } from '../../ui/hardwareOrientation';
import type { SaveState } from './sessionWorker';
import { mountFrame, imuProfile } from './virtualImu';

export const duration = (ms: number) => ms < 60_000 ? `${(ms / 1000).toFixed(1)} s`
  : `${Math.floor(ms / 60_000)} min ${Math.floor(ms / 1000) % 60} s`;
export const percent = (value: number | null) => value === null ? '—' : `${value.toFixed(1)}%`;
export const seconds = (value: number | null) => value === null ? '—' : `${value.toFixed(2)} s`;
export const words = (value: string) => value.replaceAll('_', ' ');

export function Panel({ title, children }: { title: string; children: ReactNode }) {
  return <section className="report-card"><h2>{title}</h2>{children}</section>;
}

export function Values({ rows }: { rows: ReadonlyArray<readonly [string, ReactNode]> }) {
  return <dl className="values">{rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>;
}

export function ViewPicker<T extends string>({ label, options, current, select }: {
  label: string; options: readonly T[]; current: T; select: (value: T) => void;
}) {
  return <div className="report-tabs" role="group" aria-label={label}>
    {options.map(value => <button key={value} type="button" aria-pressed={current === value} onClick={() => select(value)}>{value[0].toUpperCase() + value.slice(1)}</button>)}
  </div>;
}

export function SaveIndicator({ save, onRetry, onOpen }: { save: SaveState; onRetry: () => void; onOpen?: () => void }) {
  if (save.phase === 'idle') return null;
  const label = { saving: 'Saving session', pending: 'Save pending', failed: 'Save failed', saved: 'Session saved' }[save.phase];
  return <div className="save-indicator" data-save={save.phase}>
    <span role="status"><strong>{label}</strong>{save.pending > 1 && ` · ${save.pending} runs`}{save.message && <small>{save.message}</small>}</span>
    {(save.phase === 'pending' || save.phase === 'failed') && <button className="monitor-button" type="button" onClick={onRetry}>Retry save</button>}
    {save.phase === 'saved' && onOpen && <button className="monitor-button" type="button" onClick={onOpen}>View saved session</button>}
  </div>;
}

const features = ['Deviation trend', 'Deviation frequency', 'Correction response', 'Good-posture duration decline', 'Near-threshold exposure'];

export function AdaptiveDetails({ sample, diagnostics }: { sample: HardwareSample | null; diagnostics: HardwareAdaptive | null }) {
  const usable = sample?.state === 'READY' || sample?.state === 'MONITORING';
  return <>
    <Values rows={[
      ['Timing mode', sample?.adaptiveMode ?? '—'], ['Feedback mode', sample?.feedbackMode ? words(sample.feedbackMode) : '—'],
      ['Valid adaptive samples', diagnostics?.validSamples ?? '—'], ['Response history count', diagnostics?.responseCount ?? '—'],
      ['Adaptive observation time', diagnostics ? duration(diagnostics.observationMs) : '—'],
      ['Feedback reassertion', diagnostics ? diagnostics.reassertMs ? duration(diagnostics.reassertMs) : 'None' : '—'],
    ]} />
    {(['Pitch', 'Roll'] as const).map((label, i) => {
      const axis = diagnostics?.axes[i];
      const canonical = usable ? (4 + 2 * (i === 0 ? sample.pitchStd : sample.rollStd)) : null;
      const effective = usable ? i === 0 ? sample.pitchThreshold : sample.rollThreshold : null;
      return <details className="report-details" key={label}><summary>{label} adaptation</summary>
        <Values rows={[
          ['Canonical threshold', canonical === null ? '—' : `${canonical.toFixed(2)}°`],
          ['Effective threshold', effective === null ? '—' : `${effective.toFixed(2)}°`],
          ['Adjustment', axis ? `${axis.adjustment.toFixed(2)}°` : '—'],
          ['Combined evidence', axis?.combined.toFixed(3) ?? '—'], ['Evidence EMA', axis?.evidence.toFixed(3) ?? '—'],
          ['Sufficient samples', axis ? axis.sufficient ? 'Yes' : 'No' : '—'], ['Severe deviation', axis ? axis.severe ? 'Yes' : 'No' : '—'],
          ['Instability gate', axis ? axis.unstable ? 'Active' : 'Clear' : '—'], ['Deterioration gate', axis ? axis.deterioration ? 'Active' : 'Clear' : '—'],
        ]} />
        {axis && <table className="report-table"><thead><tr><th scope="col">Feature</th><th scope="col">Current</th><th scope="col">Short EMA</th><th scope="col">Long EMA</th></tr></thead>
          <tbody>{features.map((feature, index) => <tr key={feature}><th scope="row">{feature}</th><td>{axis.features[index].toFixed(3)}</td>
            <td>{axis.short[index].toFixed(3)}</td><td>{axis.long[index].toFixed(3)}</td></tr>)}</tbody></table>}
      </details>;
    })}
  </>;
}

export function SystemDetails({ sample }: { sample: HardwareSample | null }) {
  return <>
    <Values rows={[
      ['Input source', 'Virtual IMU'], ['Model', imuProfile], ['Mount', mountFrame], ['Target sample rate', '50 Hz'],
      ['Accepted sampling rate', sample?.sensorFresh ? `${sample.rateHz.toFixed(1)} Hz` : '—'],
      ['Sensor freshness', sample?.sensorFresh ? 'Fresh' : 'Waiting for data'], ['Firmware state', sample?.state ?? '—'],
      ['Read failures', sample?.readFailures ?? '—'], ['Recoveries', sample?.recoveries ?? '—'],
      ['Feedback duty', sample?.sensorFresh ? `${sample.pwm} / 255` : '0 / 255'],
    ]} />
    <p className="report-note">{sample ? hardwareAxisDescription(sample) : 'Axis mapping appears with firmware telemetry.'}</p>
  </>;
}
