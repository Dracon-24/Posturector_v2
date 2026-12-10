import { json, Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { deleteVirtualSessions, listRecordings, prepareRecordingTable, prepareVirtualDeletions, recordingJson, RecordingConflict, saveRecording, virtualSessionWasDeleted, type PendingRecord } from './recordingStore';

import type { VirtualSessionSelection } from './virtualContract';
import { buildRecord, object, safeTime, sessionId } from './virtualRecording';

const errorCode = (error: unknown) => error && typeof error === 'object' && 'code' in error ? error.code : undefined;

export function virtualRoutes(spoolDirectory: string) {
  const router = Router();
  prepareRecordingTable();
  prepareVirtualDeletions();
  fs.mkdirSync(spoolDirectory, { recursive: true });
  const file = (id: string) => path.join(spoolDirectory, id + '.json');
  const spooledIds = () => fs.readdirSync(spoolDirectory).flatMap(name => {
    const id = name.slice(0, -5);
    return name === `${id}.json` && sessionId.test(id) ? [id] : [];
  });

  function removeSpool(id: string) {
    try { fs.unlinkSync(file(id)); }
    catch (error) { if (errorCode(error) !== 'ENOENT') throw error; }
  }

  function commit(item: PendingRecord) {
    const saved = saveRecording(item);
    removeSpool(item.id);
    return saved;
  }

  for (const id of spooledIds()) {
    try {
      if (virtualSessionWasDeleted(id)) { removeSpool(id); continue; }
      const stored = fs.readFileSync(file(id), 'utf8');
      const item = JSON.parse(stored);
      if (!object(item) || item.id !== id || item.source !== 'virtual-imu' || item.policy !== 'posture' ||
          !safeTime(item.startTime) || !safeTime(item.endTime) || typeof item.endReason !== 'string') continue;
      commit({ id, startTime: item.startTime, endTime: item.endTime, policy: item.policy, reason: item.endReason, json: stored });
    } catch (error) {
      console.error('Virtual session remains in the recovery spool', id, error);
    }
  }

  router.get('/status', (_req, res) => { res.json({ available: true }); });
  router.get('/sessions', (_req, res) => { res.json(listRecordings()); });
  router.get('/sessions/:id', (req, res) => {
    const stored = recordingJson(req.params.id);
    if (stored === undefined) { res.status(404).json({ error: 'Virtual session not found' }); return; }
    res.type('json').send(stored);
  });
  router.delete('/sessions', (req, res) => {
    const query = new URLSearchParams(req.originalUrl.split('?')[1]);
    const id = query.get('id'), start = query.get('from'), end = query.get('until');
    const from = Number(start), until = Number(end);
    let selection: VirtualSessionSelection;
    if (query.size === 1 && id && sessionId.test(id)) selection = { id };
    else if (query.size === 1 && query.get('all') === 'true') selection = { all: true };
    else if (query.size === 2 && start && end && /^\d+$/.test(start) && /^\d+$/.test(end) &&
      safeTime(from) && safeTime(until) && from < until && until <= 8.64e15) selection = { from, until };
    else { res.status(400).json({ error: 'Choose one session, a date range, or all history.' }); return; }

    try {
      const pending = spooledIds().filter(candidate => {
        if ('id' in selection) return candidate === selection.id;
        if ('all' in selection) return true;
        const value: unknown = JSON.parse(fs.readFileSync(file(candidate), 'utf8'));
        return object(value) && safeTime(value.startTime) && value.startTime >= selection.from && value.startTime < selection.until;
      });
      const deletedIds = deleteVirtualSessions(selection, pending);
      for (const deleted of pending) {
        try { removeSpool(deleted); }
        catch (error) { console.error('Deleted session spool cleanup will retry at startup', deleted, error); }
      }
      res.json({ deletedIds });
    } catch (error) {
      console.error('Could not delete virtual sessions', error);
      res.status(503).json({ error: 'Session deletion is unavailable. Try again.' });
    }
  });
  router.post('/sessions', json({ limit: '128mb' }), (req, res) => {
    const expectedId: unknown = req.body?.id;
    if (typeof expectedId === 'string' && sessionId.test(expectedId) && virtualSessionWasDeleted(expectedId)) {
      res.status(410).json({ error: 'This session was deleted.' });
      return;
    }
    let session: ReturnType<typeof buildRecord>;
    try { session = buildRecord(req.body); }
    catch (error) { res.status(400).json({ error: error instanceof Error ? error.message : 'Invalid evidence' }); return; }

    const { id, startTime, endTime, policy, endReason } = session;
    const item = { id, startTime, endTime, policy, reason: endReason, json: JSON.stringify(session) };
    try {
      const stored = recordingJson(id);
      const spooled = fs.existsSync(file(id)) ? fs.readFileSync(file(id), 'utf8') : undefined;
      if ((stored !== undefined && stored !== item.json) || (spooled !== undefined && spooled !== item.json)) {
        throw new RecordingConflict('Session ID conflicts with different evidence');
      }
      if (stored === undefined && spooled === undefined) {
        const temporary = file(id) + '.' + randomUUID() + '.tmp';
        fs.writeFileSync(temporary, item.json, { flag: 'wx' });
        try { fs.linkSync(temporary, file(id)); }
        catch (error) {
          if (errorCode(error) !== 'EEXIST') throw error;
          if (fs.readFileSync(file(id), 'utf8') !== item.json) throw new RecordingConflict('Session ID conflicts with different evidence');
        } finally { fs.unlinkSync(temporary); }
      }
      const inserted = commit(item);
      res.status(inserted ? 201 : 200).json({ id });
    } catch (error) {
      if (error instanceof RecordingConflict) { res.status(409).json({ error: error.message }); return; }
      console.error('Virtual session could not be committed', id, error);
      res.status(503).json({ error: 'Session save is pending. Retry when storage is available.' });
    }
  });
  router.use((_req, res) => { res.status(404).json({ error: 'Virtual endpoint not found' }); });
  return router;
}
