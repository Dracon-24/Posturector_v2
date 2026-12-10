import { useEffect, useRef, useState } from 'react';
import { duration } from './ReportPanels';
import { profileInfo } from './replay';
import type { SaveDecision, SaveDraft } from './sessionWorker';

function UndoNotice({ until, onUndo }: { until: number; onUndo: () => void }) {
  const remaining = () => Math.max(0, until - (performance.timeOrigin + performance.now()));
  const [seconds, setSeconds] = useState(() => Math.ceil(remaining() / 1000));

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    function update() {
      const timeLeft = remaining();
      const next = Math.ceil(timeLeft / 1000);
      setSeconds(next);
      if (next > 0) timer = setTimeout(update, timeLeft - (next - 1) * 1000);
    }
    update();
    return () => clearTimeout(timer);
  }, [until]);

  if (!seconds) return null;
  return <div className="session-undo__item">
    <span>Session skipped · <span role="timer">{seconds}s left</span></span>
    <button className="monitor-button" type="button" onClick={onUndo}>Undo</button>
  </div>;
}

export function SaveSessionPrompt({ drafts, decide }: { drafts: SaveDraft[]; decide: (decision: SaveDecision) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const yes = useRef<HTMLButtonElement>(null);
  const offer = drafts.find(draft => draft.undoUntil === undefined);
  const offeredId = offer?.id;

  useEffect(() => {
    const modal = dialog.current;
    if (!modal) return;
    if (offeredId) {
      if (!modal.open) modal.showModal();
      yes.current?.focus();
    } else if (modal.open) modal.close();
  }, [offeredId]);

  return <>
    <dialog ref={dialog} className="replay-dialog" aria-labelledby="save-session-title" aria-describedby="save-session-description"
      onCancel={event => { event.preventDefault(); if (offer) decide({ kind: 'decline', id: offer.id }); }}>
      <h2 id="save-session-title">Save this session to History?</h2>
      {offer && <p id="save-session-description">{offer.profile ? profileInfo[offer.profile].title : 'Monitoring session'} · {duration(offer.durationMs)}</p>}
      <div className="report-actions deletion-actions">
        <button className="monitor-button" type="button" onClick={() => { if (offer) decide({ kind: 'decline', id: offer.id }); }}>No</button>
        <button ref={yes} className="monitor-button monitor-button--primary" type="button"
          onClick={() => { if (offer) decide({ kind: 'approve', id: offer.id }); }}>Yes, save</button>
      </div>
    </dialog>
    {drafts.some(draft => draft.undoUntil !== undefined) && <div className="session-undo">
      {drafts.map(draft => draft.undoUntil !== undefined && <UndoNotice key={draft.id} until={draft.undoUntil}
        onUndo={() => decide({ kind: 'undo', id: draft.id })} />)}
    </div>}
  </>;
}
