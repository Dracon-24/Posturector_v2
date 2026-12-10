/// <reference lib="webworker" />
import type { RecordingFrame, RecordingMessage, ReplayProfile, VirtualStart, VirtualUpload } from '../../backend/src/hardware/virtualContract';
import { sendSession, SessionRequestError } from './sessionApi';

export type SaveState = { pending: number; phase: 'idle' | 'saving' | 'pending' | 'failed' | 'saved'; message?: string };
export type SaveDraft = { id: string; durationMs: number; profile?: ReplayProfile; undoUntil?: number };
export type SaveDecision = { kind: 'approve' | 'decline' | 'undo'; id: string };
export type SaveOutput = { kind: 'status'; status: SaveState } | { kind: 'saved'; id: string } | { kind: 'drafts'; drafts: SaveDraft[] };
export type SaveCommand = { kind: 'connect'; port: MessagePort } | { kind: 'retry' } | SaveDecision;

const scope = self as DedicatedWorkerGlobalScope;
const storeName = 'outbox';
let opening: Promise<IDBDatabase> | undefined;
const memory = new Map<string, VirtualUpload>();
const blocked = new Map<string, string>();
const drafts = new Map<string, { upload: VirtualUpload; undo?: { until: number; timer: ReturnType<typeof setTimeout> } }>();
const undoMs = 10_000;
let active: { start: VirtualStart; frames: RecordingFrame[] } | undefined;
let saving = false;
let requested = false;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let retryDelay = 2_000;
let lastPhase: SaveState['phase'] = 'idle';
const send = (message: SaveOutput) => scope.postMessage(message);
function status(phase: SaveState['phase'], pending: number, message?: string) {
  lastPhase = phase;
  send({ kind: 'status', status: { phase, pending, message } });
}

function publishDrafts() {
  send({ kind: 'drafts', drafts: Array.from(drafts.values(), ({ upload, undo }) => ({
    id: upload.id, durationMs: (upload.endedUs - upload.startedUs) / 1000, profile: upload.replayProfile,
    undoUntil: undo && performance.timeOrigin + undo.until,
  })) });
}

function openOutbox() {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('posture-belt-web', 1);
    request.onupgradeneeded = () => request.result.createObjectStore(storeName, { keyPath: 'id' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Browser storage is busy'));
  });
  return opening;
}

async function outbox<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const database = await openOutbox();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(storeName, mode);
    const request = action(transaction.objectStore(storeName));
    transaction.oncomplete = () => resolve(request.result);
    transaction.onabort = transaction.onerror = () => reject(transaction.error ?? request.error);
  });
}

function queue() {
  requested = true;
  if (!saving) void drain();
}

async function drain() {
  saving = true;
  requested = false;
  clearTimeout(retryTimer);
  const ids = new Set(memory.keys());
  try {
    const stored = await outbox('readonly', store => store.getAllKeys());
    for (const id of stored) ids.add(String(id));
  } catch { /* In-memory jobs can still upload when browser storage is unavailable. */ }
  for (const id of blocked.keys()) if (!ids.has(id)) blocked.delete(id);

  let transient = false, sent = false;
  for (const id of ids) {
    if (blocked.has(id)) continue;
    const pending = memory.get(id);
    const discard = async () => {
      try { await outbox('readwrite', store => store.delete(id)); }
      catch (error) { if (!pending) throw error; }
      memory.delete(id);
      ids.delete(id);
    };
    try {
      const upload = pending ?? await outbox<VirtualUpload | undefined>('readonly', store => store.get(id));
      if (!upload) { ids.delete(id); continue; }
      status('saving', ids.size);
      const result = await sendSession(upload);
      if (result.id !== id) throw new Error('Unexpected session acknowledgement');
      await discard();
      sent = true;
      send({ kind: 'saved', id });
    } catch (error) {
      if (error instanceof SessionRequestError && error.status === 410) {
        try { await discard(); continue; }
        catch { transient = true; break; }
      }
      if (error instanceof SessionRequestError && error.status >= 400 && error.status < 500) {
        blocked.set(id, error.message);
        continue;
      }
      transient = true;
      break;
    }
  }
  saving = false;
  if (transient) {
    status('pending', ids.size, memory.size ? 'Backend unavailable. Keep this page open to retain unsaved runs.'
      : 'Backend unavailable. Runs are queued in this browser.');
    retryTimer = setTimeout(queue, retryDelay);
    retryDelay = Math.min(30_000, retryDelay * 2);
  } else if (blocked.size) {
    status('failed', blocked.size, blocked.values().next().value);
  } else if (sent) {
    status('saved', 0);
    retryDelay = 2_000;
  } else if (lastPhase !== 'idle' && lastPhase !== 'saved') {
    status('idle', 0);
  }
  if (requested) queue();
}

function record(message: RecordingMessage) {
  switch (message.kind) {
    case 'begin':
      active = { start: message.start, frames: [] };
      break;
    case 'frames':
      active?.frames.push(...message.frames);
      break;
    case 'finish': {
      if (!active) return;
      const upload = { ...active.start, ...message.finish, frames: active.frames };
      if (upload.replayProfile) upload.timeOriginMs = Date.now() - upload.endedUs / 1_000;
      active = undefined;
      drafts.set(upload.id, { upload });
      publishDrafts();
      break;
    }
  }
}

function decide({ id, kind }: SaveDecision) {
  const draft = drafts.get(id);
  if (!draft) return;
  if (draft.undo) {
    if (kind !== 'undo') return;
    clearTimeout(draft.undo.timer);
    if (performance.now() < draft.undo.until) draft.undo = undefined;
    else drafts.delete(id);
  } else if (kind === 'decline') {
    const until = performance.now() + undoMs;
    draft.undo = { until, timer: setTimeout(() => {
      drafts.delete(id);
      publishDrafts();
    }, undoMs) };
  } else if (kind === 'approve') {
    drafts.delete(id);
    status('saving', 1);
    void outbox('readwrite', store => store.put(draft.upload))
      .catch(() => { memory.set(id, draft.upload); })
      .finally(queue);
  } else return;
  publishDrafts();
}

scope.onmessage = ({ data }: MessageEvent<SaveCommand>) => {
  if (data.kind === 'connect') data.port.onmessage = ({ data }: MessageEvent<RecordingMessage>) => record(data);
  else if (data.kind === 'retry') { blocked.clear(); retryDelay = 2_000; queue(); }
  else decide(data);
};

queue();
