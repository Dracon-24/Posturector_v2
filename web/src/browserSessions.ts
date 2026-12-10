import { buildRecord } from '../../backend/src/hardware/virtualRecording';
import type { VirtualSessionSelection, VirtualUpload } from '../../backend/src/hardware/virtualContract';
import type { HardwareSession, HardwareSessionRow } from '../../services/hardwareApi';
import { SessionRequestError } from './sessionError';

let connection: Promise<IDBDatabase> | undefined;
function openHistory() {
  connection ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('posturector-browser-history', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('sessions', { keyPath: 'id' });
      request.result.createObjectStore('rows', { keyPath: 'id' });
      request.result.createObjectStore('deleted');
    };
    request.onsuccess = () => {
      const database = request.result;
      database.onversionchange = () => { database.close(); connection = undefined; };
      resolve(database);
    };
    request.onerror = () => { connection = undefined; reject(request.error); };
  });
  return connection;
}

function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function transaction<T>(mode: IDBTransactionMode, operation: (tx: IDBTransaction) => Promise<T>) {
  const database = await openHistory();
  const tx = database.transaction(['sessions', 'rows', 'deleted'], mode);
  const completed = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('Browser storage transaction cancelled'));
  });
  try {
    const value = await operation(tx);
    await completed;
    return value;
  } catch (error) {
    try { tx.abort(); } catch { /* The transaction may already have ended. */ }
    await completed.catch(() => {});
    throw error;
  }
}

export async function browserSessionStatus() {
  await openHistory();
  return { available: true };
}

export function listBrowserSessions() {
  return transaction('readonly', async tx => {
    const rows: HardwareSessionRow[] = await result(tx.objectStore('rows').getAll());
    return rows.sort((a, b) => b.start_time - a.start_time).slice(0, 100);
  });
}

export function getBrowserSession(id: string) {
  return transaction('readonly', async tx => {
    const session: HardwareSession | undefined = await result(tx.objectStore('sessions').get(id));
    if (!session) throw new SessionRequestError('Virtual session not found', 404);
    return session;
  });
}

export async function saveBrowserSession(upload: VirtualUpload) {
  let session: HardwareSession;
  try { session = buildRecord(upload); }
  catch (error) { throw new SessionRequestError(error instanceof Error ? error.message : 'Invalid evidence', 400); }
  const { id, startTime, endTime, policy, endReason } = session;
  const row: HardwareSessionRow = { id, start_time: startTime, end_time: endTime, policy, end_reason: endReason };
  return transaction('readwrite', async tx => {
    const deleted = await result(tx.objectStore('deleted').getKey(id));
    if (deleted !== undefined) throw new SessionRequestError('This session was deleted', 410);
    const sessions = tx.objectStore('sessions');
    const existing = await result(sessions.get(id));
    if (existing && JSON.stringify(existing) !== JSON.stringify(session)) {
      throw new SessionRequestError('Session ID conflicts with different evidence', 409);
    }
    if (!existing) {
      sessions.add(session);
      tx.objectStore('rows').add(row);
    }
    return { id };
  });
}

export function deleteBrowserSessions(selection: VirtualSessionSelection) {
  return transaction('readwrite', async tx => {
    const rows = tx.objectStore('rows');
    const sessions = tx.objectStore('sessions');
    const deleted = tx.objectStore('deleted');
    const items: HardwareSessionRow[] = await result(rows.getAll());
    const matches = items.filter(row => 'all' in selection || ('id' in selection
      ? row.id === selection.id : row.start_time >= selection.from && row.start_time < selection.until));
    for (const { id } of matches) {
      rows.delete(id);
      sessions.delete(id);
      deleted.put(true, id);
    }
    return { deletedIds: matches.map(row => row.id) };
  });
}
