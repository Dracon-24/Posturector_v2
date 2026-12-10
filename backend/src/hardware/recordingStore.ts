import db from '../database';
import type { VirtualSessionSelection } from './virtualContract';

export interface PendingRecord { id: string; startTime: number; endTime: number; policy: string; reason: string; json: string; }

export class RecordingConflict extends Error {}

export function prepareRecordingTable() {
  db.exec(`CREATE TABLE IF NOT EXISTS virtual_sessions (
    id TEXT PRIMARY KEY, start_time INTEGER NOT NULL, end_time INTEGER NOT NULL,
    policy TEXT NOT NULL, end_reason TEXT NOT NULL, session_data TEXT NOT NULL)`);
}

export function recordingJson(id: string) {
  const row = db.prepare(`SELECT session_data FROM virtual_sessions WHERE id=?`).get(id) as { session_data: string } | undefined;
  return row?.session_data;
}

export function saveRecording(item: PendingRecord) {
  const result = db.prepare(`INSERT INTO virtual_sessions (id,start_time,end_time,policy,end_reason,session_data) VALUES (?,?,?,?,?,?)
    ON CONFLICT(id) DO NOTHING`)
    .run(item.id, item.startTime, item.endTime, item.policy, item.reason, item.json);
  if (result.changes) return true;
  if (recordingJson(item.id) !== item.json) throw new RecordingConflict('Session ID conflicts with different evidence');
  return false;
}

export function listRecordings() {
  return db.prepare(`SELECT id,start_time,end_time,policy,end_reason FROM virtual_sessions ORDER BY start_time DESC LIMIT 100`).all();
}

export function prepareVirtualDeletions() {
  db.exec('CREATE TABLE IF NOT EXISTS virtual_deleted_sessions (id TEXT PRIMARY KEY)');
}

export function virtualSessionWasDeleted(id: string) {
  return db.prepare('SELECT 1 FROM virtual_deleted_sessions WHERE id = ?').get(id) !== undefined;
}

export function deleteVirtualSessions(selection: VirtualSessionSelection, pendingIds: string[]) {
  const where = 'id' in selection ? 'WHERE id = ?' : 'from' in selection ? 'WHERE start_time >= ? AND start_time < ?' : '';
  const values = 'id' in selection ? [selection.id] : 'from' in selection ? [selection.from, selection.until] : [];
  return db.transaction(() => {
    const rows = db.prepare(`SELECT id FROM virtual_sessions ${where}`).all(...values) as Array<{ id: string }>;
    const ids = [...new Set([...rows.map(row => row.id), ...pendingIds])];
    const remember = db.prepare('INSERT OR IGNORE INTO virtual_deleted_sessions (id) VALUES (?)');
    for (const id of ids) remember.run(id);
    db.prepare(`DELETE FROM virtual_sessions ${where}`).run(...values);
    return ids;
  })();
}
