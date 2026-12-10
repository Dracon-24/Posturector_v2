import { useEffect, useMemo, useRef, useState } from 'react';
import type { HistoricalSessionTrend } from '../../services/historyTypes';
import type { HardwareSession, HardwareSessionRow } from '../../services/hardwareApi';
import { hardwareHistory, hardwareTrend } from '../../ui/hardwareAnalytics';
import { dateLabel, groupHistoricalSessionsByDay, localDateKey, selectedDayAnalytics, selectedWeekAnalytics, shiftDateKey, weekKey, type HistoryDatum }
  from '../../ui/historyGrouping';
import { HistoryChart, chartMinutes } from './ReportCharts';
import { Panel, SystemDetails, Values, ViewPicker, duration, percent, seconds, words } from './ReportPanels';
import { SessionReport } from './SessionReport';
import { browserHistory, deleteSessions, getBackendStatus, getDemoSession, getSession, listSessions } from './sessionApi';
import type { VirtualSessionSelection } from '../../backend/src/hardware/virtualContract';
import type { HardwareSample } from '../../backend/src/hardware/protocol';
import { profileInfo, type ReplayReport, type ReplayReportMode } from './replay';

const monitoringMinutes = (milliseconds: number) => chartMinutes(milliseconds / 1000);
const periods = ['weekly', 'daily', 'sessions'] as const;
const errorText = (error: unknown) => error instanceof Error ? error.message : 'Session backend is unavailable';
type Trend = HistoricalSessionTrend & Pick<HardwareSession, 'replayProfile'> & { mode?: ReplayReportMode };
type Deletion = { selection: VirtualSessionSelection; label: string };

export function History({ active, latestId, onOpen, onDeleted }: {
  active: boolean; latestId?: string; onOpen: (id: string) => void; onDeleted: (ids: string[]) => void;
}) {
  const [period, setPeriod] = useState<typeof periods[number]>('sessions');
  const [mode, setMode] = useState<ReplayReportMode | 'all'>('all');
  const [periodKey, setPeriodKey] = useState<string>();
  const [reload, setReload] = useState(0);
  const [rows, setRows] = useState<HardwareSessionRow[]>([]);
  const [trends, setTrends] = useState<Trend[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [deletion, setDeletion] = useState<Deletion>();
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [deleteNotice, setDeleteNotice] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const cache = useRef(new Map<string, Trend>());

  useEffect(() => {
    if (!active) return;
    let canceled = false;
    setLoading(true); setError('');
    void listSessions().then(async records => {
      if (canceled) return;
      setRows(records);
      const collected: Trend[] = [];
      let next = 0, failed = 0;
      await Promise.all(Array.from({ length: Math.min(2, records.length) }, async () => {
        while (!canceled && next < records.length) {
          const row = records[next++];
          const key = `${row.id}:${row.end_time}`;
          try {
            let trend = cache.current.get(key);
            if (!trend) {
              const session = await getSession(row.id);
              trend = { ...hardwareTrend(session), replayProfile: session.replayProfile, mode: session.calibration?.adaptiveMode ?? session.samples[0]?.adaptiveMode };
            }
            if (canceled) return;
            cache.current.set(key, trend);
            collected.push(trend);
          } catch { failed++; }
        }
      }));
      if (canceled) return;
      const current = new Set(records.map(row => `${row.id}:${row.end_time}`));
      for (const key of cache.current.keys()) if (!current.has(key)) cache.current.delete(key);
      setTrends(collected.sort((a, b) => b.startTime - a.startTime));
      if (failed) setError(`${failed} saved sessions could not be analyzed. Refresh to retry.`);
    }).catch(error => { if (!canceled) setError(errorText(error)); })
      .finally(() => { if (!canceled) setLoading(false); });
    return () => { canceled = true; };
  }, [active, latestId, reload]);

  const byId = useMemo(() => new Map(trends.map(trend => [trend.id, trend])), [trends]);
  const matchingTrends = useMemo(() => mode === 'all' ? trends : trends.filter(trend => trend.mode === mode), [trends, mode]);
  const days = useMemo(() => groupHistoricalSessionsByDay(matchingTrends), [matchingTrends]);
  const matchingRows = mode === 'all' ? rows : rows.filter(row => byId.get(row.id)?.mode === mode);
  const anchor = matchingRows[0]?.start_time ?? rows[0]?.start_time ?? Date.now();
  const key = periodKey ?? (period === 'weekly' ? weekKey(anchor) : localDateKey(anchor));
  const week = period === 'weekly' ? selectedWeekAnalytics(days, key) : null;
  const day = period === 'daily' ? selectedDayAnalytics(days, key) : null;
  const selected = week ?? day;
  const endKey = period === 'weekly' ? shiftDateKey(key, 7) : shiftDateKey(key, 1);
  const periodLabel = week ? `${dateLabel(key)} – ${dateLabel(week.endKey)}` : dateLabel(key);
  const visible = period === 'sessions' ? matchingRows : matchingRows.filter(row => localDateKey(row.start_time) >= key && localDateKey(row.start_time) < endKey);
  const all = hardwareHistory(matchingTrends, matchingRows.length).summary;
  const group = selected?.aggregate;
  const axisLabels = (points: HistoryDatum[]) => day ? points.map(point => ({ ...point, label: point.detail?.split(' · ')[0] ?? point.label })) : points;
  const postureTime = week?.charts.postureTime ?? day?.charts.duration.map((point, i) => ({ ...point,
    values: [day.aggregate.sessions[i].timeInGoodPosture, day.aggregate.sessions[i].timeInPoorPosture ?? null],
  })) ?? [];

  function askToDelete(selection: VirtualSessionSelection, label: string) {
    setDeleteError('');
    setDeletion({ selection, label });
    dialog.current?.showModal();
  }

  async function confirmDeletion() {
    if (!deletion || deleting) return;
    setDeleting(true);
    setDeleteError('');
    try {
      const { deletedIds } = await deleteSessions(deletion.selection);
      const deleted = new Set(deletedIds);
      setRows(current => current.filter(row => !deleted.has(row.id)));
      setTrends(current => current.filter(trend => !deleted.has(trend.id)));
      setDeleteNotice(deleted.size === 0 ? 'No saved sessions matched.' : `${deleted.size} ${deleted.size === 1 ? 'session' : 'sessions'} deleted.`);
      onDeleted(deletedIds);
      setReload(current => current + 1);
      dialog.current?.close();
    } catch (error) {
      setDeleteError(errorText(error));
    } finally { setDeleting(false); }
  }

  return <div hidden={!active}>
    <div className="page-heading report-heading"><h1>History</h1><p>{browserHistory ? 'Saved virtual IMU sessions in this browser.' : 'Saved virtual IMU sessions on this backend.'}</p></div>
    <div className="report-toolbar">
      <ViewPicker label="History period" options={periods} current={period} select={value => { setPeriod(value); setPeriodKey(undefined); }} />
      <div className="report-actions">
        <label className="mode-control history-mode"><span>Controller mode</span><select value={mode} onChange={event => {
          const value = event.target.value;
          setMode(value === 'DEMO' || value === 'PRODUCTION' ? value : 'all');
          setPeriodKey(undefined);
        }}><option value="all">All modes</option><option value="PRODUCTION">Production</option><option value="DEMO">Demo</option></select></label>
        <button type="button" className="monitor-button" disabled={loading} onClick={() => setReload(reload + 1)}>Refresh history</button>
        <button type="button" className="monitor-button monitor-button--danger" onClick={() => askToDelete({ all: true }, 'all saved History sessions')}>Clear history</button>
      </div>
    </div>
    {loading && <p role="status" className="report-note">Loading history…</p>}
    {deleteNotice && <p role="status" className="report-note">{deleteNotice}</p>}
    {error && <p role="alert" className="report-alert">{error}</p>}
    <div className="history-layout" data-period={period}>
      <Panel title={period === 'sessions' ? 'Saved session summary' : period === 'weekly' ? 'Selected week' : 'Selected day'}>
        {selected && <div className="report-toolbar"><p>{periodLabel}</p>
          <div className="report-actions">
            <button className="monitor-button" type="button" onClick={() => setPeriodKey(shiftDateKey(key, week ? -7 : -1))}>Previous {week ? 'week' : 'day'}</button>
            <button className="monitor-button" type="button" onClick={() => setPeriodKey(endKey)}>Next {week ? 'week' : 'day'}</button>
            <button className="monitor-button monitor-button--danger" type="button" onClick={() => {
              setPeriodKey(key);
              askToDelete({ from: new Date(`${key}T00:00:00`).getTime(), until: new Date(`${endKey}T00:00:00`).getTime() }, `sessions that started during ${periodLabel} in both modes`);
            }}>Delete this {week ? 'week' : 'day'}</button>
          </div></div>}
        <div className="history-overview"><Values rows={[
          ['Saved sessions', visible.length], ['Observed time', duration(group?.monitoredDuration ?? all.totalMonitoredDuration)],
          ['Posture consistency', percent(group ? group.consistency : all.averageConsistency)],
          ['Feedback events', group?.feedbackEvents ?? all.totalFeedbackEvents],
          ['Completed corrections', group?.completedCorrections ?? all.totalCompletedCorrections],
          ['Average correction time', seconds(group ? group.averageCorrectionTime : all.averageCorrectionTime)],
          ['Correction completion rate', percent(group ? group.completionRate : all.totalFeedbackEvents ? all.overallCompletionRate : null)],
          ['Average sampling rate', (group ? group.averageSamplingRate : all.averageSamplingRate)?.toFixed(1).concat(' Hz') ?? '—'],
        ]} /></div>
      </Panel>
      {selected && <section className="history-trends" aria-labelledby="history-trends-title">
        <h2 id="history-trends-title">{week ? 'Trends by day' : 'Trends by session'}</h2>
        <div className="report-grid history-charts">
          <HistoryChart title="Posture consistency" points={axisLabels(selected.charts.consistency)} format={percent} scale={100} />
          <HistoryChart title="Observed monitoring time" points={axisLabels(postureTime)} format={monitoringMinutes} series={['Within limits', 'Outside limits']} stacked />
          <HistoryChart title="Feedback and corrections" points={axisLabels(selected.charts.feedback.map((point, i) => ({ ...point,
            values: [point.values[0], selected.charts.corrections[i].values[0]],
          })))} format={String} series={['Feedback', 'Corrections']} />
          <HistoryChart title="Average correction time" points={axisLabels(selected.charts.correctionTime)} format={chartMinutes} />
          <HistoryChart title="Feedback by direction" points={selected.charts.direction} format={String} />
          {day ? <HistoryChart title="Observed time by time of day" points={day.usage.series} format={monitoringMinutes} />
            : <HistoryChart title="Correction completion rate" points={selected.charts.feedback.map((point, i) => ({ ...point,
              values: [point.values[0] ? (selected.charts.corrections[i].values[0] ?? 0) / point.values[0] * 100 : null],
            }))} format={percent} scale={100} />}
        </div>
      </section>}
      <Panel title="Sessions">
        {!loading && !visible.length && <p className="report-note">{error && rows.length === 0 ? 'History is temporarily unavailable.' : 'No saved sessions for this period.'}</p>}
        <ul className="session-list">{visible.map(row => {
          const trend = byId.get(row.id);
          const profile = trend?.replayProfile;
          return <li key={row.id}><div><strong>{new Date(row.start_time).toLocaleString()}</strong>
            <small>{profile ? `Demo playback · ${profileInfo[profile].title}` : 'Virtual IMU'}{trend?.mode && ` · ${trend.mode === 'DEMO' ? 'Demo' : 'Production'} mode`} · {duration(row.end_time - row.start_time)} · {words(row.end_reason)}</small></div>
            <div className="report-actions">
              <button type="button" className="monitor-button" onClick={() => onOpen(row.id)}>Open session</button>
              <button type="button" className="monitor-button monitor-button--danger" aria-label={`Delete session from ${new Date(row.start_time).toLocaleString()}`}
                onClick={() => askToDelete({ id: row.id }, `the session from ${new Date(row.start_time).toLocaleString()}`)}>Delete</button>
            </div></li>;
        })}</ul>
      </Panel>
    </div>
    <dialog ref={dialog} className="replay-dialog" aria-labelledby="delete-title" aria-describedby="delete-description"
      onCancel={event => { if (deleting) event.preventDefault(); }}>
      <form onSubmit={event => { event.preventDefault(); void confirmDeletion(); }}>
        <h2 id="delete-title">Delete saved sessions?</h2>
        <p id="delete-description">Permanently delete {deletion?.label} from the database.</p>
        {deleteError && <p className="report-alert" role="alert">{deleteError}</p>}
        <div className="report-actions deletion-actions">
          <button className="monitor-button" type="button" disabled={deleting} autoFocus onClick={() => dialog.current?.close()}>Cancel</button>
          <button className="monitor-button monitor-button--danger" type="submit" disabled={deleting}>{deleting ? 'Deleting…' : 'Delete permanently'}</button>
        </div>
      </form>
    </dialog>
  </div>;
}

export function SavedSession({ id, demo, openHistory, openDemo }: {
  id?: string; demo?: ReplayReport; openHistory: () => void; openDemo: (report: ReplayReport) => void;
}) {
  const [session, setSession] = useState<HardwareSession | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let canceled = false;
    const request = new AbortController();
    setLoading(true); setSession(null); setError('');
    void (async () => {
      if (demo) {
        const result = await getDemoSession(demo, request.signal);
        if (!canceled) setSession(result);
        return;
      }
      const selected = id ?? (await listSessions())[0]?.id;
      if (selected && !canceled) {
        const result = await getSession(selected);
        if (!canceled) setSession(result);
      }
    })().catch(error => { if (!canceled) setError(errorText(error)); }).finally(() => { if (!canceled) setLoading(false); });
    return () => { canceled = true; request.abort(); };
  }, [id, demo, retry]);
  if (session) return <SessionReport session={session} demo={Boolean(demo)} key={session.id}
    switchDemo={demo && (() => openDemo({ ...demo, mode: demo.mode === 'DEMO' ? 'PRODUCTION' : 'DEMO' }))} />;
  return <><div className="page-heading report-heading"><h1>Session</h1></div>
    <Panel title="Saved session"><p className={error ? 'report-alert' : 'report-note'} role={error ? 'alert' : 'status'}>
      {loading ? demo ? 'Loading pre-saved demo…' : 'Loading session…' : error || 'Complete a monitoring run to see its results here.'}</p>
      <div className="report-actions">{error && <button type="button" className="monitor-button" onClick={() => setRetry(retry + 1)}>Retry session</button>}
        <button type="button" className="monitor-button" onClick={openHistory}>Browse History</button></div></Panel></>;
}

export function Settings({ sample }: { sample: HardwareSample | null }) {
  const [backend, setBackend] = useState('Checking…');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let canceled = false;
    setBackend('Checking…');
    void getBackendStatus().then(status => { if (!canceled) setBackend(status.available ? 'Available' : 'Unavailable'); })
      .catch(() => { if (!canceled) setBackend('Unavailable'); });
    return () => { canceled = true; };
  }, [retry]);
  return <><div className="page-heading report-heading"><h1>Settings</h1><p>Virtual input and browser session storage.</p></div>
    <div className="report-grid"><Panel title="Virtual controller"><SystemDetails sample={sample} /></Panel>
      <Panel title="Browser and storage"><Values rows={[
        ['Session storage', backend], ['Storage', browserHistory ? 'This browser (IndexedDB)' : 'SQLite'], ['Browser network', navigator.onLine ? 'Online' : 'Offline'],
        ['Reduced motion', matchMedia('(prefers-reduced-motion: reduce)').matches ? 'On' : 'Off'],
      ]} /><button className="monitor-button" type="button" onClick={() => setRetry(retry + 1)}>Check storage</button></Panel>
    </div></>;
}
