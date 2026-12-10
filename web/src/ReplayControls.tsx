import { useRef, useState } from 'react';
import { replayDurationUs, replayProfiles, type ReplayProfile } from '../../backend/src/hardware/virtualContract';
import { profileInfo, replaySpeeds, replayTime, type ReplayReport, type ReplayReportMode, type ReplaySpeed, type ReplayStatus } from './replay';

function SpeedSelect({ speed, change }: { speed: ReplaySpeed; change: (speed: ReplaySpeed) => void }) {
  return <label className="mode-control replay-speed">
    <span>Speed</span>
    <select value={speed} onChange={event => {
      const next = replaySpeeds.find(value => String(value) === event.target.value);
      if (next) change(next);
    }}>
      {replaySpeeds.map(value => <option key={value} value={value}>{value}×</option>)}
    </select>
  </label>;
}

export function ReplayPicker({ canPlay, start, openSaved }: {
  canPlay: boolean; start: (profile: ReplayProfile, speed: ReplaySpeed) => void; openSaved: (report: ReplayReport) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [profile, setProfile] = useState<ReplayProfile>('moderate');
  const [speed, setSpeed] = useState<ReplaySpeed>(1);
  const [reportMode, setReportMode] = useState<ReplayReportMode>('DEMO');
  return <>
    <button type="button" className="monitor-button replay-trigger" aria-haspopup="dialog"
      onClick={() => dialog.current?.showModal()}>Demo Sessions</button>
    <dialog className="replay-dialog" ref={dialog} aria-labelledby="replay-title" aria-describedby="replay-description">
      <form onSubmit={event => { event.preventDefault(); if (canPlay) { dialog.current?.close(); start(profile, speed); } }}>
        <h2 id="replay-title">Demo Sessions</h2>
        <p id="replay-description">Play a 30-minute trace in Demo mode, or open a pre-saved report in either mode.</p>
        <fieldset>
          <legend>Choose a profile</legend>
          {replayProfiles.map(id => <label className="replay-option" key={id}>
            <input type="radio" name="profile" value={id} checked={profile === id} onChange={() => setProfile(id)} />
            <span><strong>{profileInfo[id].title}</strong><small>{profileInfo[id].description}</small></span>
          </label>)}
        </fieldset>
        <div className="replay-footer">
          <label className="mode-control report-mode"><span>Saved report mode</span>
            <select value={reportMode} onChange={event => setReportMode(event.target.value === 'PRODUCTION' ? 'PRODUCTION' : 'DEMO')}>
              <option value="PRODUCTION">Production</option><option value="DEMO">Demo</option>
            </select>
          </label>
          <button type="button" className="monitor-button" onClick={() => { dialog.current?.close(); openSaved({ profile, mode: reportMode }); }}>Open saved demo</button>
        </div>
        <div className="replay-footer">
          <SpeedSelect speed={speed} change={setSpeed} />
          <div className="report-actions">
            <button type="button" className="monitor-button" onClick={() => dialog.current?.close()}>Cancel</button>
            <button type="submit" className="monitor-button monitor-button--primary" disabled={!canPlay}>Play demo</button>
          </div>
        </div>
        {!canPlay && <p className="replay-note">Live playback is available when the controller is idle and ready.</p>}
      </form>
    </dialog>
  </>;
}

export function ReplayProgress({ state, changeSpeed, stop }: { state: ReplayStatus; changeSpeed: (speed: ReplaySpeed) => void; stop: () => void }) {
  return <section className="monitor-controls replay-progress" aria-label="Demo playback" data-phase={state.phase}>
    <div className="monitor-status">
      <span className="monitor-status__dot" data-live={state.phase === 'playing'} aria-hidden="true" />
      <div><strong role="status">{state.phase === 'preparing' ? 'Calibrating demo' : profileInfo[state.profile].title}</strong>
        <p className="replay-time">{replayTime(state.elapsedUs)} / {replayTime(replayDurationUs)}</p></div>
    </div>
    <div className="monitor-actions"><SpeedSelect speed={state.speed} change={changeSpeed} />
      <button type="button" className="monitor-button monitor-button--stop" onClick={stop}>Stop demo</button></div>
    <progress aria-label="Demo progress" value={state.elapsedUs} max={replayDurationUs} />
  </section>;
}
