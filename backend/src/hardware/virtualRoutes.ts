import { json, Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { parseHardwareLine } from './protocol';
import { finalizeRecording, recordingLimits, type Recording } from './recording';
import { deleteVirtualSessions, listRecordings, prepareRecordingTable, prepareVirtualDeletions, recordingJson, RecordingConflict, saveRecording, virtualSessionWasDeleted, type PendingRecord } from './recordingStore';
import { demoAdaptiveTuning, replayDurationUs, replayProfiles, virtualEndReasons, virtualInput, type VirtualSessionSelection } from './virtualContract';

const sessionId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const safeTime = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const frame = (value: unknown) => object(value) ? parseHardwareLine(JSON.stringify(value)) : null;
const errorCode = (error: unknown) => error && typeof error === 'object' && 'code' in error ? error.code : undefined;

function buildRecord(body: unknown) {
  if (!object(body)) throw new Error('Expected session evidence');
  const { id, timeOriginMs, startedUs, endedUs, endReason, finalSequence, frames } = body;
  const replayProfile = replayProfiles.find(profile => profile === body.replayProfile);
  const info = body.virtualInput;
  if (typeof id !== 'string' || !sessionId.test(id) || typeof timeOriginMs !== 'number' || !Number.isFinite(timeOriginMs) || timeOriginMs < 0 ||
      !safeTime(startedUs) || !safeTime(endedUs) || !safeTime(finalSequence) || endedUs < startedUs || !virtualEndReasons.some(reason => reason === endReason) ||
      !object(info) || Object.entries(virtualInput).some(([key, value]) => info[key] !== value) ||
      !Array.isArray(frames) || frames.length > recordingLimits.samples + recordingLimits.adaptive + recordingLimits.events) {
    throw new Error('Invalid virtual session metadata');
  }
  if ((body.replayProfile !== undefined && !replayProfile) || (replayProfile && endedUs - startedUs > replayDurationUs) ||
      (endReason === 'replay_completed' && (!replayProfile || endedUs - startedUs !== replayDurationUs))) {
    throw new Error('Invalid replay session metadata');
  }
  const startTime = Math.round(timeOriginMs + startedUs / 1000), endTime = Math.round(timeOriginMs + endedUs / 1000);
  if (!safeTime(startTime) || !safeTime(endTime) || endTime > 8.64e15) throw new Error('Invalid session wall clock');
  const baseline = frame(body.baseline);
  if (baseline?.type !== 'sample' || baseline.state !== 'READY' || baseline.sensorFresh !== true || baseline.tUs > startedUs ||
      baseline.policy !== 'posture' || baseline.algorithm !== 'esp32-adaptive-v1' || baseline.axisMapping !== virtualInput.mount) {
    throw new Error('Expected a fresh calibration before the first recording frame');
  }
  const adaptiveTuning = body.adaptiveTuning;
  if (adaptiveTuning !== undefined && (adaptiveTuning !== demoAdaptiveTuning || baseline.adaptiveMode !== 'DEMO')) {
    throw new Error('Invalid adaptive tuning metadata');
  }
  const recording: Recording = { id, startTime, policy: 'posture', bootId: baseline.bootId, samples: [], gaps: 0, adaptive: [], events: [] };
  let lastTime = startedUs, sampleSeq = baseline.seq, lastSampleTime = baseline.lastSampleUs ?? baseline.tUs;
  let adaptiveTime = -1, eventId = 0;
  for (const item of frames) {
    const accepted = frame(item);
    if (!accepted || !('tUs' in accepted) || accepted.bootId !== recording.bootId || accepted.tUs < lastTime || accepted.tUs > endedUs) {
      throw new Error('Invalid or out-of-order recording frame');
    }
    lastTime = accepted.tUs;
    switch (accepted.type) {
      case 'sample':
        if (accepted.state !== 'MONITORING' || accepted.sensorFresh !== true || accepted.seq <= sampleSeq || accepted.tUs <= lastSampleTime ||
            accepted.policy !== 'posture' || accepted.algorithm !== baseline.algorithm || accepted.axisMapping !== baseline.axisMapping ||
            accepted.calibrationId !== baseline.calibrationId || accepted.adaptiveMode !== baseline.adaptiveMode || recording.samples.length >= recordingLimits.samples) {
          throw new Error('Invalid accepted monitoring sample');
        }
        recording.gaps += accepted.seq - sampleSeq - 1;
        sampleSeq = accepted.seq;
        lastSampleTime = accepted.tUs;
        recording.samples.push(accepted);
        break;
      case 'adaptive':
        if (accepted.tUs <= adaptiveTime || accepted.mode !== baseline.adaptiveMode || recording.adaptive.length >= recordingLimits.adaptive) {
          throw new Error('Invalid adaptive frame');
        }
        adaptiveTime = accepted.tUs;
        recording.adaptive.push(accepted);
        break;
      case 'event':
        if (accepted.id <= eventId || accepted.startUs < startedUs || accepted.kind === 'calibration' || recording.events.length >= recordingLimits.events) {
          throw new Error('Invalid recording event');
        }
        eventId = accepted.id;
        recording.events.push(accepted);
        break;
    }
  }
  if (finalSequence < sampleSeq) throw new Error('Final sequence precedes accepted evidence');
  recording.gaps += finalSequence - sampleSeq;
  return { ...finalizeRecording(recording, endTime, String(endReason), 'virtual-imu', baseline.algorithm),
    startedUs, endedUs, finalSequence, virtualInput, calibration: baseline, ...(replayProfile && { replayProfile }),
    ...(adaptiveTuning && { adaptiveTuning }) };
}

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
