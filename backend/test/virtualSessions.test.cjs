const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { mkdtempSync, readdirSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { once } = require('node:events');
const { test } = require('node:test');

process.env.PJT_I_DATABASE_PATH = ':memory:';
const express = require('express');
const db = require('../src/database').default;
const { virtualRoutes } = require('../src/hardware/virtualRoutes');
const { virtualInput } = require('../src/hardware/virtualContract');

const baseline = { v: 1, type: 'sample', bootId: '0123456789abcdef', seq: 1500, tUs: 31_000_000, who: 112, address: 104,
  state: 'READY', policy: 'posture', fault: '', pitch: 0, roll: 0, basePitch: 0, baseRoll: 0,
  pitchStd: .1, rollStd: .1, pitchDeviation: 0, rollDeviation: 0, pitchThreshold: 4.2, rollThreshold: 4.2,
  stable: false, observing: false, pwm: 0, motorSignalLevel: 0, calibrationProgress: 1, calibrationSamples: 1500,
  feedbackCount: 0, corrections: 0, lastCommand: 33, rateHz: 50, aG: [0, 1, 0], gDps: [0, 0, 0],
  algorithm: 'esp32-adaptive-v1', adaptiveMode: 'PRODUCTION', feedbackMode: 'NORMAL', calibrationId: 1,
  calibrationDurationMs: 30000, eventDrops: 0, persistenceMs: 0, axisMapping: 'lumbar-upright-v2',
  sensorFresh: true, lastSampleUs: 31_000_000, sampleAgeMs: 0, readFailures: 0, recoveries: 0, sensorIssue: '' };

const next = (seq, tUs) => ({ ...baseline, seq, tUs, lastSampleUs: tUs, state: 'MONITORING' });
const packet = () => ({ id: randomUUID(), timeOriginMs: 1_765_000_000_000, startedUs: baseline.tUs, endedUs: baseline.tUs + 400_000,
  endReason: 'sensor_unavailable', finalSequence: 1506, virtualInput, baseline, frames: [
    next(1501, 31_020_000), next(1502, 31_040_000), next(1505, 31_380_000),
  ] });

async function serve(spool) {
  const app = express();
  app.use('/api/virtual', virtualRoutes(spool));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const end = `http://127.0.0.1:${server.address().port}/api/virtual/sessions`;
  return { end, post: body => fetch(end, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    delete: query => fetch(`${end}?${new URLSearchParams(query)}`, { method: 'DELETE' }),
    close: () => new Promise(resolve => server.close(resolve)) };
}

test('virtual session API validates ordered evidence, records gaps and recovers the SQLite spool', async () => {
  const spool = mkdtempSync(join(tmpdir(), 'pjt-virtual-spool-'));
  let server = await serve(spool);
  try {
    const evidence = packet();
    assert.equal((await server.post({ ...evidence, frames: [...evidence.frames].reverse() })).status, 400);
    assert.equal((await server.post({ ...evidence, frames: [{ ...evidence.frames[0], sensorFresh: false }] })).status, 400);
    assert.equal((await server.post({ ...evidence, frames: [{ ...evidence.frames[0], bootId: '1111111111111111' }] })).status, 400);
    assert.equal((await server.post({ ...evidence, finalSequence: 1502 })).status, 400);
    assert.equal((await server.post(evidence)).status, 201);
    const stored = await (await fetch(`${server.end}/${evidence.id}`)).json();
    assert.equal(stored.sampleCount, 3);
    assert.equal(stored.gaps, 3);
    assert.equal(stored.endTime - stored.startTime, 400);
    assert.equal(stored.actualAcceptedRate, 2_000_000 / 360_000);
    assert.equal(stored.source, 'virtual-imu');
    assert.deepEqual(stored.virtualInput, virtualInput);
    assert.equal((await server.post(evidence)).status, 200);
    assert.equal((await server.post({ ...evidence, endReason: 'user_stopped' })).status, 409);
    assert.equal((await (await fetch(server.end)).json()).length, 1);

    const pending = packet();
    db.exec("CREATE TRIGGER fail_virtual BEFORE INSERT ON virtual_sessions BEGIN SELECT RAISE(ABORT, 'test storage failure'); END;");
    assert.equal((await server.post(pending)).status, 503);
    assert.deepEqual(readdirSync(spool), [`${pending.id}.json`]);
    assert.equal((await fetch(`${server.end}/${pending.id}`)).status, 404);
    db.exec('DROP TRIGGER fail_virtual');
    await server.close();
    server = await serve(spool);
    assert.deepEqual(readdirSync(spool), []);
    assert.equal((await fetch(`${server.end}/${pending.id}`)).status, 200);
    assert.equal((await server.post(pending)).status, 200);
    assert.equal((await (await fetch(server.end)).json()).length, 2);

    assert.equal((await server.delete({ all: 'true', id: evidence.id })).status, 400);
    assert.deepEqual((await (await server.delete({ id: evidence.id })).json()).deletedIds, [evidence.id]);
    assert.equal((await fetch(`${server.end}/${evidence.id}`)).status, 404);
    assert.equal((await server.post(evidence)).status, 410);

    const from = pending.timeOriginMs + pending.startedUs / 1000;
    const until = from + 86_400_000;
    const boundary = { ...packet(), timeOriginMs: until - pending.startedUs / 1000 };
    const spooled = packet();
    assert.equal((await server.post(boundary)).status, 201);
    db.exec("CREATE TRIGGER fail_virtual BEFORE INSERT ON virtual_sessions BEGIN SELECT RAISE(ABORT, 'test storage failure'); END;");
    assert.equal((await server.post(spooled)).status, 503);
    db.exec('DROP TRIGGER fail_virtual');
    assert.deepEqual(new Set((await (await server.delete({ from, until })).json()).deletedIds), new Set([pending.id, spooled.id]));
    assert.equal((await fetch(`${server.end}/${boundary.id}`)).status, 200);
    assert.equal((await server.post(spooled)).status, 410);
    assert.deepEqual(readdirSync(spool), []);
    assert.deepEqual((await (await server.delete({ all: 'true' })).json()).deletedIds, [boundary.id]);
    await server.close();
    server = await serve(spool);
    assert.deepEqual(await (await fetch(server.end)).json(), []);
    assert.equal((await server.post(boundary)).status, 410);
  } finally {
    await server.close();
    db.close();
    rmSync(spool, { recursive: true, force: true });
  }
});
