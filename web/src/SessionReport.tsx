import { useMemo, useState } from 'react';
import type { HardwareSession } from '../../services/hardwareApi';
import type { HardwareSample } from '../../backend/src/hardware/protocol';
import { analyzeHardwareSession, consecutive, hardwareTrend } from '../../ui/hardwareAnalytics';
import { relativeHardwareOrientation } from '../../ui/hardwareOrientation';
import { DEMO_ADAPTIVE_THRESHOLD_CONFIG, PRODUCTION_ADAPTIVE_THRESHOLD_CONFIG } from '../../processing/adaptiveThresholdConfig';
import { demoAdaptiveTuning } from '../../backend/src/hardware/virtualContract';
import { SESSION_SECTIONS } from '../../ui/sessionAnalytics';
import { AdaptiveDetails, Panel, Values, ViewPicker, duration, percent, seconds, words } from './ReportPanels';
import { Bars, TraceChart, chartColor, chartMinutes, type Series } from './ReportCharts';
import { downloadJson } from './download';
import { profileInfo } from './replay';

const axes = ['pitch', 'roll'] as const;
const directions = ['forward', 'backward', 'left', 'right'] as const;

export function SessionReport({ session, demo = false, switchDemo }: { session: HardwareSession; demo?: boolean; switchDemo?: () => void }) {
  const [tab, setTab] = useState<typeof SESSION_SECTIONS[number]>('overview');
  const [eventPage, setEventPage] = useState(0);
  const a = useMemo(() => analyzeHardwareSession(session), [session]);
  const directionTimes = tab === 'corrections' ? hardwareTrend(session).directionCorrectionTimes : undefined;
  const samples = session.samples, last = samples.at(-1), baseline = session.calibration ?? samples[0];
  const events = session.events ?? [], diagnostics = session.adaptive ?? [];
  const origin = samples[0]?.tUs ?? session.startedUs ?? 0;
  const source = session.replayProfile ? `${demo ? 'Pre-saved demo' : 'Demo playback'} · ${profileInfo[session.replayProfile].title}` : 'Virtual IMU';
  const mode = baseline?.adaptiveMode;
  const modeLabel = mode === 'DEMO' ? 'Demo' : 'Production';
  const activation = session.adaptiveTuning === demoAdaptiveTuning
    ? DEMO_ADAPTIVE_THRESHOLD_CONFIG.evidenceActivationThreshold : PRODUCTION_ADAPTIVE_THRESHOLD_CONFIG.evidenceActivationThreshold;
  const activationLabel = activation.toFixed(2);
  const x = (time: number) => (time - origin) / 1e6;
  const angle = (value: number | undefined) => value === undefined ? '—' : `${value.toFixed(2)}°`;
  const series = (label: string, color: string, value: (sample: HardwareSample) => number): Series => ({ label, color,
    points: samples.map((sample, i) => ({ x: x(sample.tUs), y: value(sample), breakBefore: i > 0 && !consecutive(samples[i - 1], sample) })) });
  const canonical = (axis: typeof axes[number]) => 4 + 2 * (axis === 'pitch' ? baseline?.pitchStd ?? 0 : baseline?.rollStd ?? 0);
  const effective = (sample: HardwareSample, axis: typeof axes[number]) => axis === 'pitch' ? sample.pitchThreshold : sample.rollThreshold;
  const thresholds = (axis: typeof axes[number]) => [series('Effective threshold', chartColor.effective, sample => effective(sample, axis)),
    { ...series('Canonical threshold', chartColor.base, () => canonical(axis)), dashed: true }];
  return <>
    <div className="page-heading report-heading"><h1>Session</h1><p>{demo ? source : `${new Date(session.startTime).toLocaleString()} · ${source} · ${words(session.endReason)}`}{mode && ` · ${modeLabel} mode`}</p>
      {switchDemo && <button type="button" className="monitor-button report-mode-switch" onClick={switchDemo}>Open {mode === 'DEMO' ? 'Production' : 'Demo'} version</button>}</div>
    <ViewPicker label="Session panels" options={SESSION_SECTIONS} current={tab} select={setTab} />
    <div className="report-grid">
      {tab === 'overview' && <>
        <Panel title="Session overview"><Values rows={[
          ['Elapsed duration', duration(session.endTime - session.startTime)], ['Observed monitoring time', duration(a.observedMs)],
          ['Posture consistency', percent(a.consistency)], ['Good posture time', duration(a.goodMs)], ['Poor posture time', duration(a.poorMs)],
          ['Unclassified time', duration(a.unknownMs)], ['Longest good-posture period', duration(a.longestGoodMs)],
        ]} /></Panel>
        <Panel title="Recording summary"><Values rows={[
          ['Feedback events', session.feedbackCount], ['Completed corrections', session.corrections],
          ['Correction completion rate', percent(session.feedbackCount ? session.corrections / session.feedbackCount * 100 : null)],
          ['Average correction time', seconds(a.averageCorrectionTime)], ['Accepted sampling rate', `${session.actualAcceptedRate.toFixed(1)} Hz`],
          ['Accepted samples', session.sampleCount], ['Timing evidence', 'Firmware events'],
        ]} /></Panel>
      </>}
      {tab === 'posture' && <>
        <TraceChart title="Signed posture from calibrated neutral" unit="Degrees" series={axes.map(axis => series(axis, chartColor[axis], sample => relativeHardwareOrientation(sample)?.[axis] ?? 0))} />
        <TraceChart title="Posture acceptability" unit="Within thresholds = 1" series={[series('Both axes within threshold', chartColor.state,
          sample => Number(sample.pitchDeviation <= sample.pitchThreshold && sample.rollDeviation <= sample.rollThreshold))]} />
        {axes.map(axis => <TraceChart key={axis} title={`${axis === 'pitch' ? 'Pitch' : 'Roll'} deviation and threshold`} unit="Degrees" series={[
          series('Absolute deviation', chartColor[axis], sample => axis === 'pitch' ? sample.pitchDeviation : sample.rollDeviation), ...thresholds(axis),
        ]} />)}
        <Bars title="Deviation magnitude distribution" format={String} rows={['0–2°', '2–4°', '4–6°', '6–8°', '8°+'].map((label, index) => ({ label,
          value: samples.filter(sample => Math.min(4, Math.floor(Math.max(sample.pitchDeviation, sample.rollDeviation) / 2)) === index).length }))} />
      </>}
      {tab === 'corrections' && <>
        <Panel title="Correction response"><Values rows={[
          ['Firmware feedback events', session.feedbackCount], ['Completed corrections', session.corrections],
          ['Complete response pairs', a.corrections.length], ['Average correction time', seconds(a.averageCorrectionTime)],
        ]} /></Panel>
        <TraceChart title="Correction response time" unit="Minutes" series={[{ label: 'Completed response', color: chartColor.roll,
          scatter: true, points: a.corrections.map(correction => ({ x: correction.seconds, y: correction.responseTime / 60 })) }]} />
        <Bars title="Feedback by direction" format={String} rows={directions.map(label => ({ label, value: a.completeFeedbackCoverage ? a.directions[label] : null }))} />
        <Bars title="Average correction time by direction" format={chartMinutes} rows={directions.map(label => ({ label,
          value: directionTimes?.[label] ?? null }))} />
        <Panel title="Firmware event timeline">
          {events.length ? <><table className="report-table"><thead><tr><th scope="col">Time</th><th scope="col">Event</th><th scope="col">Axis</th><th scope="col">Direction</th><th scope="col">Response</th></tr></thead>
            <tbody>{events.slice(eventPage * 15, (eventPage + 1) * 15).map(event => <tr key={event.id}><td>{seconds(x(event.tUs))}</td>
              <td>{words(event.kind)}</td><td>{event.axis}</td><td>{event.direction}</td><td>{event.responseSec ? seconds(event.responseSec) : '—'}</td></tr>)}</tbody></table>
            {events.length > 15 && <div className="report-actions"><button className="monitor-button" disabled={eventPage === 0} onClick={() => setEventPage(eventPage - 1)}>Previous events</button>
              <button className="monitor-button" disabled={(eventPage + 1) * 15 >= events.length} onClick={() => setEventPage(eventPage + 1)}>Next events</button></div>}</>
            : <p className="report-note">No correction events in this run.</p>}
        </Panel>
      </>}
      {tab === 'adaptive' && <>
        <p className="report-note adaptive-guide">Thresholds are the limits the controller uses to judge posture. A threshold can increase when smoothed evidence is above {activationLabel} and the controller’s safety and observation checks pass.</p>
        {axes.map((axis, i) => {
          const name = axis === 'pitch' ? 'Pitch' : 'Roll';
          const limits = thresholds(axis);
          let minimum = Infinity, maximum = -Infinity;
          for (const { y } of limits[0].points) {
            minimum = Math.min(minimum, y);
            maximum = Math.max(maximum, y);
          }
          const limitNote = !limits[0].points.length ? undefined : minimum === maximum
            ? `Effective threshold stayed at ${angle(minimum)}.${minimum === canonical(axis) ? ' It matched the calibrated limit.' : ''}`
            : `Effective threshold ranged from ${angle(minimum)} to ${angle(maximum)}.`;
          const smoothed = diagnostics.map(d => ({ x: x(d.tUs), y: d.axes[i].evidence }));
          const evidence: Series[] = [
            { label: 'Combined evidence', color: chartColor[axis], points: diagnostics.map(d => ({ x: x(d.tUs), y: d.axes[i].combined })) },
            { label: 'Smoothed evidence (EMA)', color: chartColor.effective, points: smoothed },
          ];
          const peak = smoothed.reduce((max, point) => Math.max(max, point.y), 0);
          if (smoothed.length > 1) evidence.push({ label: 'Activation level', color: chartColor.base, dashed: true, reference: true,
            points: [{ x: smoothed[0].x, y: activation }, { x: smoothed[smoothed.length - 1].x, y: activation }] });
          return <div className="report-stack" key={axis}>
            <TraceChart title={`${name} adaptive threshold`} unit="Degrees" note={limitNote} series={[...limits,
              series('Adjustment', chartColor[axis], sample => effective(sample, axis) - canonical(axis))]} />
            <TraceChart title={`${name} behavioral evidence`} unit="Normalized evidence" series={evidence}
              note={smoothed.length ? `Peak smoothed evidence was ${peak.toFixed(3)}. Activation requires a value above ${activationLabel}.` : undefined} />
          </div>;
        })}
        <Panel title="Final adaptive result"><p className="report-note">{diagnostics.length} recorded diagnostic frames</p>
          <AdaptiveDetails sample={last ?? null} diagnostics={diagnostics.at(-1) ?? null} />
        </Panel>
      </>}
      {tab === 'stability' && <>
        <Panel title="Stability summary"><Values rows={[
          ['Stable observed time', duration(a.stableMs)], ['Unstable observed time', duration(a.unstableMs)],
          ['Stable share of observed time', percent(a.observedMs ? a.stableMs * 100 / a.observedMs : null)], ['Unclassified time', duration(a.unknownMs)],
        ]} /></Panel>
        <TraceChart title="Recorded stability" unit="Stable = 1" series={[series('Stable flag', chartColor.state, sample => Number(sample.stable))]} />
        <TraceChart title="Correction and virtual belt output" unit="Recorded state" series={[series('Correction active', chartColor.roll, sample => Number(sample.observing)),
          series('Commanded duty / 255', chartColor.effective, sample => sample.pwm / 255)]} />
      </>}
      {tab === 'technical' && <>
        <Panel title="Recording details"><Values rows={[
          ['Session ID', session.id], ['Source', source], ['Virtual IMU profile', session.virtualInput?.profile ?? '—'],
          ['Firmware revision', session.virtualInput?.firmwareRevision ?? '—'], ['Algorithm', session.algorithm], ['Mount', baseline?.axisMapping ?? '—'],
          ['Policy', session.policy], ['Packet sequence gaps', session.gaps], ['End reason', words(session.endReason)],
          ['Started', new Date(session.startTime).toLocaleString()], ['Ended', new Date(session.endTime).toLocaleString()],
        ]} /><button type="button" className="monitor-button" onClick={() => downloadJson(`posture-session-${session.id}.json`, session)}>Download saved evidence</button></Panel>
        <Panel title="Calibration snapshot"><Values rows={[
          ['Measured pitch baseline', angle(baseline?.basePitch)], ['Measured roll baseline', angle(baseline?.baseRoll)],
          ['Pitch standard deviation', angle(baseline?.pitchStd)], ['Roll standard deviation', angle(baseline?.rollStd)],
          ['Pitch threshold', angle(baseline?.pitchThreshold)], ['Roll threshold', angle(baseline?.rollThreshold)],
          ['Calibration samples', baseline?.calibrationSamples ?? '—'], ['Calibration duration', baseline?.calibrationDurationMs === undefined ? '—' : duration(baseline.calibrationDurationMs)],
        ]} /><p className="report-note">Angles use degrees, acceleration uses g, gyro uses degrees per second, and firmware timestamps use microseconds.</p></Panel>
      </>}
    </div>
  </>;
}
