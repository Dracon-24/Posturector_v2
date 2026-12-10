import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(process.argv[2] ?? join(here, '../../..'));
const build = mkdtempSync(join(tmpdir(), 'pjt-firmware-reference-'));
const spec = JSON.parse(readFileSync(join(here, 'scenarios.json'), 'utf8'));
const firmware = join(repo, 'firmware/posture_belt');
for (const line of readFileSync(join(here, 'firmware.sha256'), 'utf8').trim().split('\n')) {
  const [expected, file] = line.split(/\s+/);
  const hash = createHash('sha256').update(readFileSync(join(firmware, file))).digest('hex');
  assert.equal(hash, expected, 'Reference firmware source changed: ' + file);
}
const sketch = readFileSync(join(firmware, 'posture_belt.ino'), 'utf8');

const platformIncludes = /^#include (?:<Arduino.h>|<Wire.h>|<esp_timer.h>|<esp_system.h>|<driver\/gpio.h>|"WifiLink.h")\s*$/gm;
assert.equal([...sketch.matchAll(platformIncludes)].length, 6);
writeFileSync(join(build, 'firmware-fixture.inc'),
  '#include "fixture-platform.hpp"\n' + sketch.replace(platformIncludes, ''));

function run(command, args, input) {
  const result = spawnSync(command, args, { input, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  return result;
}

const flags = ['-std=c++17', '-O2', '-ffp-contract=off',
  '-I', firmware, '-I', build, '-I', here, join(here, 'driver.cpp')];
const binary = join(build, 'fixture');
run(process.env.CXX ?? 'c++', [...flags, '-o', binary]);
const nativeCheck = run(binary, ['--verify']).stderr.trim();
assert.match(nativeCheck, /3608, failures: 0/);
console.log(nativeCheck);

const wasm = join(build, 'fixture.cjs');
if (process.env.EMXX) {
  run(process.env.EMXX, [...flags, '--no-entry', '-sMODULARIZE=1', '-sENVIRONMENT=node,worker',
    '-sEXPORTED_FUNCTIONS=_fixture_setup,_fixture_step,_fixture_verify', '-o', wasm]);
}

function makeInputs({ segments, demo }) {
  const items = [];
  let t = spec.stepUs;
  const command = kind => items.push([t, kind, 0, 0, 0, 0, 0, 0]);
  function hold(pitch, roll, millis) {
    for (let i = 0; i < millis * 1000 / spec.stepUs; i++) {
      if (t % 1000000 === spec.stepUs) command(1);
      const p = (90 + pitch) * Math.PI / 180;
      const r = roll * Math.PI / 180;
      const a = pitch === 'missing' ? [0, 0, 0] :
        [Math.sin(r), Math.cos(r) * Math.sin(p), Math.cos(r) * Math.cos(p)]
          .map(value => Math.round(16384 * value));
      items.push([t, pitch === 'missing' ? -1 : 0, ...a, 0, 0, 0]);
      t += spec.stepUs;
    }
  }
  hold(0, 0, 100);
  if (demo) command(5);
  command(2);
  hold(0, 0, 30100);
  command(3);
  for (const [pitch, roll, duration] of segments) hold(pitch, roll, duration);
  command(4);
  hold(0, 0, 40);
  return items;
}

function runWorker(inputs) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./worker.cjs', import.meta.url), { workerData: { wasm, inputs } });
    worker.once('message', resolve);
    worker.once('error', reject);
    worker.once('exit', code => { if (code) reject(new Error('Worker exit ' + code)); });
  });
}

function compare(a, b, path = '') {
  if (typeof a === 'number') {
    const tolerance = path.endsWith('/rateHz') ? 0.011
      : /\/axes\//.test(path) ? 0.000002
      : /(?:pitch|roll|deviation|threshold)/i.test(path) ? 0.0002 : 0;
    assert.equal(typeof b, 'number', path);
    assert.ok(Math.abs(a - b) <= tolerance, path + ' ' + a + ' vs ' + b);
  } else if (a && typeof a === 'object') {
    assert.deepEqual(Object.keys(a), Object.keys(b), path);
    for (const key of Object.keys(a)) compare(a[key], b[key], path + '/' + key);
  } else {
    assert.equal(a, b, path);
  }
}

const golden = {};
const browserInputs = [];
for (const [name, scenario] of Object.entries(spec.cases)) {
  const inputs = makeInputs(scenario);
  const result = run(binary, [], inputs.map(row => row.join(' ')).join('\n'));
  const frames = result.stdout.trim().split('\n').map(line => JSON.parse(line));
  if (process.env.PJT_BROWSER_PARITY) browserInputs.push({ name, inputs, frames });
  assert.equal(frames.filter(f => f.type === 'ack' && !f.ok).length, 0, name);
  const samples = frames.filter(f => f.type === 'sample');
  const events = frames.filter(f => f.type === 'event');
  const select = (kind, axis) => events.filter(f => f.kind === kind && (!axis || f.axis === axis));
  assert.equal(select('calibration').length, 1);
  const ready = samples.find(f => f.state === 'READY');
  assert.equal(ready.calibrationDurationMs, 30000);
  assert.equal(ready.calibrationSamples, 1501);
  assert.equal(ready.basePitch, 0);
  assert.equal(ready.baseRoll, 0);
  assert.ok(samples.filter(f => f.state !== "DISARMED").every(f => f.adaptiveMode === (scenario.demo ? 'DEMO' : 'PRODUCTION')));
  assert.equal(samples.at(-1).state, 'READY');
  assert.equal(samples.at(-1).pwm, 0);
  assert.equal(samples.at(-1).observing, false);

  if (name === 'stationary') {
    assert.equal(select('feedback').length, 0);
    const monitored = samples.filter(f => f.state === 'MONITORING');
    assert.ok(monitored.every(f => f.pitch === 0 && f.roll === 0 && f.pwm === 0));
    assert.ok(monitored.some(f => f.stable));
  }
  if (name === 'signed-leans') {
    assert.deepEqual(select('feedback').map(f => f.direction), ['forward', 'backward', 'right', 'left']);
    assert.equal(select('correction', 'overall').length, 4);
  }
  if (name === 'combined-recovery') {
    assert.deepEqual(select('axis_corrected').map(f => f.axis), ['pitch', 'roll']);
    assert.ok(select('axis_corrected', 'pitch')[0].tUs < select('axis_corrected', 'roll')[0].tUs);
    assert.equal(select('axis_corrected', 'roll')[0].tUs, select('correction', 'overall')[0].tUs);
    const partial = samples.find(f => f.tUs === select('axis_corrected', 'pitch')[0].tUs);
    assert.ok(partial.observing && partial.rollDeviation > partial.rollThreshold);
    const start = select('feedback')[0].tUs;
    const pulses = samples.filter(f => f.tUs >= start && f.tUs < start + 600000);
    assert.equal(pulses.length, 30);
    assert.ok(pulses.every(f => f.pwm === ((f.tUs - start) % 300000 < 200000 ? 255 : 0)));
  }
  if (name === 'missing-data') {
    const stale = samples.filter(f => !f.sensorFresh);
    assert.ok(stale.length > 0 && stale.every(f => f.pwm === 0));
    assert.equal(select('censored', 'overall').length, 2);
    assert.ok(samples.some(f => f.state === 'MONITORING' && f.recoveries === 1 && f.sensorFresh));
    assert.ok(samples.some(f => f.state === 'READY' && f.recoveries === 2 && f.sensorFresh));
    assert.equal(select('correction', 'overall').length, 0);
  }
  if (name === 'explicit-stop') {
    assert.equal(select('censored', 'overall').length, 1);
    assert.equal(select('censored', 'overall')[0].tUs, inputs.findLast(row => row[1] === 4)[0]);
    assert.equal(select('correction', 'overall').length, 0);
  }
  if (process.env.EMXX) {
    const output = await runWorker(inputs);
    assert.match(output.check, /3608, failures: 0/);
    const wasmFrames = output.lines.map(line => JSON.parse(line));
    compare(frames, wasmFrames, name);
  }
  golden[name] = {
    inputTicksAndCommands: inputs.length,
    frameCount: frames.length,
    ready: { tUs: ready.tUs, samples: ready.calibrationSamples, durationMs: ready.calibrationDurationMs },
    events,
    recovered: samples.filter((f, i) => f.recoveries > (samples[i - 1]?.recoveries ?? 0))
      .map(({ tUs, state, recoveries }) => ({ tUs, state, recoveries })),
    final: { tUs: samples.at(-1).tUs, state: samples.at(-1).state, pwm: samples.at(-1).pwm }
  };
  console.log(name + ': ' + frames.length + ' native frames' + (process.env.EMXX ? ' matched WebAssembly' : ''));
}
if (process.env.WRITE_EXPECTED) {
  writeFileSync(join(here, 'expected.json'), JSON.stringify(golden, null, 2) + '\n');
} else {
  assert.deepEqual(golden, JSON.parse(readFileSync(join(here, 'expected.json'), 'utf8')));
}
if (process.env.PJT_BROWSER_PARITY) {
  const active = browserInputs.find(({ name }) => name === 'explicit-stop').inputs;
  const beforeStop = active.slice(0, active.findLastIndex(row => row[1] === 4));
  const [previousUs, , ax, ay, az] = beforeStop.at(-1);
  const wake = [previousUs + 3100000, 0, ax, ay, az, 0, 0, 0];
  const suspensionInputs = [...beforeStop, wake];
  const gyroInputs = active.map(row => {
    const [time, kind, ax, ay, az] = row;
    return kind === 0 && time > 30400000 && time <= 30600000
      ? [time, kind, ax, ay, az, 1700, -1700, 655] : row;
  });
  for (const [name, inputs] of [['worker-suspension', suspensionInputs], ['nonzero-gyro', gyroInputs]]) {
    const frames = run(binary, [], inputs.map(row => row.join(' ')).join('\n')).stdout.trim()
      .split('\n').map(line => JSON.parse(line));
    if (name === 'worker-suspension') {
      const last = frames.findLast(f => f.type === 'sample');
      assert.equal(last.state, 'READY');
      assert.equal(last.pwm, 0);
      assert.equal(last.observing, false);
      assert.equal(last.tUs, wake[0]);
      assert.equal(frames.filter(f => f.kind === 'censored' && f.axis === 'overall' && f.tUs === wake[0]).length, 1);
    } else {
      assert.ok(frames.some(f => f.type === 'sample' && f.gDps[0] > 10 && f.gDps[1] < -10));
    }
    browserInputs.push({ name, inputs, frames });
  }
  const { browserReference } = await import('../../../web/tests/reference-browser.mjs');
  const mode = process.env.POSE_STUDIO_ENGINE || 'chrome';
  const browser = await browserReference(mode);
  try {
    for (const { name, inputs, frames } of browserInputs) {
      const portableFrames = await browser.trace(inputs);
      compare(frames, portableFrames, name);
      console.log(`${mode} / ${name}: ${frames.length} native frames matched the production WebAssembly module`);
    }
  } finally {
    await browser.close();
  }
}
