import { useEffect, useRef, useState } from 'react';
import type { SaveCommand, SaveDecision, SaveDraft, SaveOutput, SaveState } from './sessionWorker';

export function useSessionStore() {
  const worker = useRef<Worker | null>(null);
  const deleted = useRef(new Set<string>());
  const [save, setSave] = useState<SaveState>({ phase: 'idle', pending: 0 });
  const [lastSaved, setLastSaved] = useState<{ id: string } | null>(null);
  const [drafts, setDrafts] = useState<SaveDraft[]>([]);

  function retry() { worker.current?.postMessage({ kind: 'retry' } satisfies SaveCommand); }

  useEffect(() => {
    try {
      const instance = new Worker(new URL('./sessionWorker.ts', import.meta.url), { type: 'module' });
      worker.current = instance;
      instance.onmessage = ({ data }: MessageEvent<SaveOutput>) => {
        if (data.kind === 'status') setSave(data.status);
        else if (data.kind === 'drafts') setDrafts(data.drafts);
        else if (!deleted.current.has(data.id)) setLastSaved({ id: data.id });
      };
      instance.onerror = () => setSave({ phase: 'failed', pending: 0, message: 'Session storage worker is unavailable' });
    } catch {
      setSave({ phase: 'failed', pending: 0, message: 'Session storage worker is unavailable' });
    }
    window.addEventListener('online', retry);
    return () => { window.removeEventListener('online', retry); worker.current?.terminate(); worker.current = null; };
  }, []);

  return {
    save, lastSaved, drafts, retry,
    decide(decision: SaveDecision) { worker.current?.postMessage(decision); },
    forget(ids: string[]) {
      for (const id of ids) deleted.current.add(id);
      setLastSaved(value => value && deleted.current.has(value.id) ? null : value);
    },
    recordingPort() {
      if (!worker.current) return undefined;
      const { port1, port2 } = new MessageChannel();
      worker.current.postMessage({ kind: 'connect', port: port1 } satisfies SaveCommand, [port1]);
      return port2;
    },
  };
}
