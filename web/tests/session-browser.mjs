import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import { chromium, devices, webkit } from 'playwright';

const here = fileURLToPath(new URL('../', import.meta.url));
const backendDir = fileURLToPath(new URL('../../backend/', import.meta.url));
const artifacts = process.env.POSE_STUDIO_ARTIFACTS;
const mode = process.env.POSE_STUDIO_ENGINE || 'chrome';
const recordDemo = process.env.POSE_STUDIO_RECORD === '1';
const replayTest = process.env.POSE_STUDIO_REPLAY;
const demoExport = process.env.POSE_STUDIO_DEMO_EXPORT;
const historyTest = process.env.POSE_STUDIO_HISTORY === '1';
const injectGap = mode === 'chrome' && !recordDemo && !replayTest && !historyTest;
if (recordDemo) {
  assert.ok(artifacts, 'Set POSE_STUDIO_ARTIFACTS to the walkthrough output directory');
  assert.equal(mode, 'chrome', 'Record the walkthrough in desktop Chrome');
  await mkdir(artifacts, { recursive: true });
}
const data = await mkdtemp(join(tmpdir(), 'pjt-web-sessions-'));
const address = server => `http://127.0.0.1:${server.address().port}`;
const listen = async server => { server.listen(0, '127.0.0.1'); await once(server, 'listening'); return server; };
const close = server => new Promise(resolve => server.close(resolve));
const databaseSocket = await listen(createServer());
const backendPort = databaseSocket.address().port;
await close(databaseSocket);
const backendUrl = `http://127.0.0.1:${backendPort}`;
const endpoint = '/api/virtual/sessions';
const savePrompt = page => page.getByRole('dialog', { name: 'Save this session to History?' });
const approve = page => savePrompt(page).getByRole('button', { name: 'Yes, save', exact: true }).click();
let loseNextAck = false;
const posts = [];
const types = { '.html': 'text/html', '.wasm': 'application/wasm', '.js': 'text/javascript', '.css': 'text/css', '.glb': 'model/gltf-binary' };

function processFor(args, cwd, env) {
  const child = spawn(process.execPath, args, { cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  child.logs = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { child.logs += data.toString(); });
  return child;
}

async function stop(child) {
  if (!child || child.exitCode !== null || child.signalCode) return;
  child.kill('SIGTERM');
  await once(child, 'exit');
}

async function ready(url, child) {
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) break;
    try { if ((await fetch(url)).ok) return; } catch { /* Wait for this newly spawned listener. */ }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error(`Service failed to start at ${url}\n${child.logs}`);
}

const relay = await listen(createServer(async (req, res) => {
  if (!req.url.startsWith('/api/virtual/')) {
    const file = req.url === '/' ? 'index.html' : /^(?:\/assets\/[\w.-]+|\/demo-sessions\/(?:demo\/)?(?:fit|moderate|frequent)\.json\.gz)$/.test(req.url) ? req.url.slice(1) : null;
    try {
      if (!file) { res.writeHead(404).end(); return; }
      let payload = await readFile(join(here, 'dist', file));
      if (injectGap && file.startsWith('assets/imuWorker-') && file.endsWith('.js')) {
        payload = Buffer.concat([payload, Buffer.from(`
          self.addEventListener('message', ({ data }) => {
            if (data.kind !== 'test-gap') return;
            const start = performance.now();
            while (performance.now() - start < 380) {}
          });
        `)]);
      }
      res.writeHead(200, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream' }).end(payload);
    } catch { res.writeHead(404).end(); }
    return;
  }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = chunks.length ? Buffer.concat(chunks) : undefined;
  const save = req.method === 'POST' && req.url === endpoint;
  try {
    const response = await fetch(backendUrl + req.url, { method: req.method, body,
      headers: body ? { 'Content-Type': 'application/json' } : undefined });
    const payload = await response.text();
    if (save) posts.push({ status: response.status, body: replayTest ? undefined : body.toString() });
    if (save && response.status === 201 && loseNextAck) {
      loseNextAck = false;
      await new Promise(resolve => setTimeout(resolve, 250));
      res.writeHead(503, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'Test lost acknowledgement after commit' }));
      return;
    }
    res.writeHead(response.status, { 'Content-Type': 'application/json' }).end(payload);
  } catch {
    if (save) posts.push({ status: 503, body: replayTest ? undefined : body.toString() });
    res.writeHead(503, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'Test backend offline' }));
  }
}));

const startBackend = () => processFor(['scripts/start-web.cjs'], backendDir, { PJT_I_WEB_DATA: data, PJT_I_WEB_PORT: String(backendPort) });
let backend = startBackend();
let browser;
try {
  const url = address(relay);
  await ready(`${backendUrl}/api/virtual/status`, backend);
  browser = mode === 'webkit' ? await webkit.launch() : await chromium.launch({ channel: 'chrome' });
  if (historyTest) await verifyHistory(url);
  else if (replayTest === '1') await verifyReplays(url);
  else if (replayTest === 'short') await verifyReplayStop(url);
  else await verifySession(url);
} finally {
  await browser?.close();
  await stop(backend);
  await close(relay);
  await rm(data, { recursive: true, force: true });
}

async function verifySession(url) {
  const page = await browser.newPage(recordDemo ? {
    viewport: { width: 1440, height: 1080 }, recordVideo: { dir: artifacts, size: { width: 1200, height: 900 } },
  } : mode === 'touch' ? devices['Pixel 7'] : { viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  if (injectGap) await page.addInitScript(() => {
    const BrowserWorker = window.Worker;
    window.Worker = class extends BrowserWorker {
      constructor(url, options) {
        super(url, options);
        if (String(url).includes('imuWorker')) window.injectRecordingGap = () => this.postMessage({ kind: 'test-gap' });
      }
    };
  });
  await page.goto(url);
  const button = name => page.getByRole('button', { name, exact: true });
  const state = value => page.locator(`.monitor-controls[data-state=${value}]`).waitFor({ timeout: 38_000 });
  await page.locator('.viewport[data-status=ready]').waitFor({ timeout: 20_000 });
  const caption = async (text, holdMs = 550) => {
    if (!recordDemo) return;
    await page.evaluate(text => {
      let note = document.querySelector('#walkthrough-note');
      if (!note) {
        note = document.createElement('aside');
        note.id = 'walkthrough-note';
        note.setAttribute('aria-hidden', 'true');
        note.style.cssText = 'position:fixed;z-index:1000;right:30px;bottom:28px;max-width:390px;padding:15px 19px;border-radius:11px;border:1px solid #599e90;background:#152f2ff7;color:#e2fff6;font:600 17px/1.45 system-ui;box-shadow:0 8px 32px #08162280;pointer-events:none';
        document.body.append(note);
        const cursor = document.createElement('i');
        cursor.style.cssText = 'position:fixed;z-index:1000;top:0;left:0;width:15px;height:15px;border:2px solid #b5ffee;border-radius:50%;background:#0c4744ad;pointer-events:none;visibility:hidden';
        document.body.append(cursor);
        document.addEventListener('pointermove', event => {
          cursor.style.visibility = 'visible';
          cursor.style.transform = `translate(${event.clientX - 7}px,${event.clientY - 7}px)`;
        }, true);
      }
      note.textContent = text;
    }, text);
    await page.waitForTimeout(holdMs);
  };
  if (recordDemo) {
    await caption('Drag the lower-back pivot. Reverse direction, then release to hold the pose.', 1300);
    const pivot = await page.getByRole('button', { name: 'Drag lower back pivot' }).boundingBox();
    assert.ok(pivot);
    const x = pivot.x + pivot.width / 2, y = pivot.y + pivot.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (let i = 1; i <= 21; i++) {
      await page.mouse.move(x - i * 4.3, y + i * 4.0);
      await page.waitForTimeout(22);
    }
    await page.waitForTimeout(450);
    for (let i = 1; i <= 25; i++) {
      await page.mouse.move(x - 90 + i * 5.5, y + 84 - i * 5.4);
      await page.waitForTimeout(22);
    }
    await page.waitForTimeout(300);
    await page.mouse.up();
    await page.waitForTimeout(600);
    await button('Reset pose').click();
    await page.waitForTimeout(450);
  }
  await caption('Reset upright, then hold still for the firmware’s 30-second calibration.');
  await button('Calibrate').click();
  await state('READY');
  await button('Start monitoring').click();
  await state('MONITORING');

  if (!recordDemo) {
    for (const name of ['Settings', 'History', 'Session']) {
      await button(name).click();
      await page.getByRole('heading', { name, exact: true }).waitFor();
    }
    await button('Monitor').click();
    await state('MONITORING');
  }
  assert.equal(posts.length, 0, 'The backend is independent of active processing');
  if (injectGap) {
    await page.evaluate(() => window.injectRecordingGap());
    await page.getByText('Waiting for fresh belt data', { exact: true }).waitFor();
    await page.getByText('Monitoring', { exact: true }).waitFor();
    await state('MONITORING');
  }
  if (!recordDemo) await stop(backend);

  const pitch = page.getByRole('slider', { name: 'Pitch' });
  const roll = page.getByRole('slider', { name: 'Roll' });
  async function axesOutside(pitchOutside, rollOutside) {
    await page.waitForFunction(([expectPitch, expectRoll]) => {
      const cells = document.querySelectorAll('.processing-readings tbody tr:last-child td');
      const [pitch, roll] = [...cells].map(cell => cell.textContent.split('/').map(Number.parseFloat));
      return pitch?.length === 2 && roll?.length === 2 && (pitch[0] > pitch[1]) === expectPitch && (roll[0] > roll[1]) === expectRoll;
    }, [pitchOutside, rollOutside]);
  }
  await caption('A brief forward lean crosses the threshold and returns before feedback.');
  await pitch.fill('100');
  await axesOutside(true, false);
  await page.waitForTimeout(350);
  await pitch.fill('0');
  await axesOutside(false, false);
  await page.getByText('0 feedback · 0 corrections', { exact: true }).waitFor();

  await caption('Hold a combined forward and right lean. The belt signals once the deviation persists.');
  await pitch.fill('100'); await roll.fill('100');
  await page.getByText('Correction needed', { exact: true }).waitFor({ timeout: 12_000 });
  if (!recordDemo) {
    const viewport = await page.locator('.viewport').boundingBox();
    await page.getByRole('tab', { name: 'Adaptive' }).click();
    await page.getByRole('tabpanel', { name: 'Adaptive' }).getByText(/feedback · \d+ samples/).waitFor();
    assert.deepEqual(await page.locator('.viewport').boundingBox(), viewport);
  }
  await caption('Pitch recovers first. Feedback continues while roll is outside its threshold.', 1100);
  await pitch.fill('0');
  await axesOutside(false, true);
  await caption('Return roll to neutral to complete the correction.', 950);
  await roll.fill('0');
  if (!recordDemo) await page.getByRole('tab', { name: 'Summary' }).click();
  await page.getByText('1 feedback · 1 correction', { exact: true }).waitFor();
  await caption('Stop monitoring, then choose whether to save the run.', 800);
  await button('Stop monitoring').click();
  await state('READY');
  await approve(page);
  const download = page.waitForEvent('download');
  await button('Download last run').click();
  const localRun = JSON.parse(await readFile(await (await download).path(), 'utf8'));
  if (!recordDemo) {
    await page.locator('[data-save=pending]').waitFor();
    await page.reload();
    await page.locator('[data-save=pending]').waitFor();
    loseNextAck = true;
    backend = startBackend();
    await ready(`${backendUrl}/api/virtual/status`, backend);
    await button('Retry save').click();
  }
  await page.locator('[data-save=saved]').waitFor({ timeout: 15_000 });
  const delivered = posts.filter(post => post.status === 201 || post.status === 200);
  assert.deepEqual(delivered.map(post => post.status), recordDemo ? [201] : [201, 200]);
  assert.ok(posts.every(post => post.body === delivered[0].body), 'Retries retain the exact payload and stable identity');
  const upload = JSON.parse(delivered[0].body);
  const list = async () => (await fetch(backendUrl + endpoint)).json();
  const get = async () => (await fetch(`${backendUrl}${endpoint}/${upload.id}`)).json();
  assert.equal((await list()).length, 1);
  const saved = await get();
  assert.equal(saved.id, upload.id);
  assert.equal(saved.source, 'virtual-imu');
  assert.deepEqual(saved.virtualInput, upload.virtualInput);
  assert.equal(saved.sampleCount, localRun.sampleCount);
  assert.deepEqual(saved.events, localRun.events);
  assert.equal(saved.feedbackCount, 1);
  assert.equal(saved.corrections, 1);
  assert.ok(saved.adaptive.length > 0);
  assert.ok(saved.samples.every(frame => frame.state === 'MONITORING' && frame.sensorFresh));
  if (injectGap) assert.ok(saved.gaps > 0, 'The injected worker gap is visible in SQLite');
  const elapsedUs = saved.samples.at(-1).tUs - saved.samples[0].tUs;
  assert.equal(saved.actualAcceptedRate, (saved.sampleCount - 1) * 1_000_000 / elapsedUs);

  await stop(backend);
  backend = startBackend();
  await ready(`${backendUrl}/api/virtual/status`, backend);
  assert.deepEqual(await get(), saved);
  await caption('Open History after a backend restart, then select the saved run.', 900);
  await button('History').click();
  await button('Open session').waitFor();
  await button('Weekly').click();
  await page.getByRole('heading', { name: 'Selected week' }).waitFor();
  await button('Daily').click();
  await page.getByRole('heading', { name: 'Selected day' }).waitFor();
  await caption('Daily and weekly views summarize the saved run.', 950);
  await button('Sessions').click();
  await button('Refresh history').click();
  await button('Open session').click();
  await page.getByRole('heading', { name: 'Session overview' }).waitFor();
  const value = label => page.locator('[data-destination=session] .values > div').filter({ has: page.getByText(label, { exact: true }) }).locator('dd').textContent();
  assert.equal(await value('Accepted samples'), String(saved.sampleCount));
  assert.equal(await value('Completed corrections'), '1');
  assert.equal(await value('Average correction time'), `${saved.events.find(event => event.kind === 'correction').responseSec.toFixed(2)} s`);
  if (injectGap) assert.ok(Number.parseFloat(await value('Unclassified time')) >= 0.3);
  await caption('The saved overview includes accepted samples and exact firmware correction timing.', 1500);
  const artifactName = recordDemo ? 'demo' : mode;
  if (artifacts) {
    await mkdir(artifacts, { recursive: true });
    await writeFile(join(artifacts, `session-evidence-${artifactName}.json`), JSON.stringify({ saved, upload }, null, 2));
    await page.screenshot({ path: join(artifacts, `session-overview-${artifactName}.png`), fullPage: true });
  }
  for (const [tab, title] of [['Posture', 'Signed posture from calibrated neutral'], ['Corrections', 'Correction response time'],
    ['Adaptive', 'Pitch adaptive threshold'], ['Stability', 'Recorded stability']]) {
    await button(tab).click();
    const chart = page.getByRole('slider', { name: new RegExp(`^${title} timeline`) });
    await chart.waitFor();
    if (injectGap && tab === 'Posture') {
      const first = saved.samples[0], last = saved.samples.at(-1);
      const gapEnd = saved.samples.findIndex((sample, index) => index > 0 && sample.tUs - saved.samples[index - 1].tUs > 100_000);
      assert.ok(gapEnd > 0);
      const gapMiddle = (saved.samples[gapEnd].tUs + saved.samples[gapEnd - 1].tUs) / 2;
      const part = (gapMiddle - first.tUs) / (last.tUs - first.tUs);
      const position = await chart.evaluate((element, part) => {
        const ticks = element.querySelectorAll('.trace-gridline');
        const left = Number(ticks[0].getAttribute('x1')), right = Number(ticks[ticks.length - 1].getAttribute('x1'));
        return { x: left + part * (right - left), y: 85 };
      }, part);
      await chart.hover({ position });
      assert.match(await chart.getAttribute('aria-valuetext'), /min\. No recorded values here\./);
    }
    if (tab === 'Corrections') {
      await chart.press('Home');
      const response = saved.events.find(event => event.kind === 'correction' && event.axis === 'overall');
      const minutes = Number((response.responseSec / 60).toFixed(5));
      assert.ok((await chart.getAttribute('aria-valuetext')).endsWith(`, ${minutes} min`));
      await chart.press('Escape');
    }
    if (recordDemo && tab === 'Posture') await caption('The posture charts show both axes, deviations, and thresholds.', 2300);
    if (recordDemo && tab === 'Corrections') await caption('A firmware event marks each axis recovery and the overall correction.', 1500);
    if (artifacts && tab === 'Posture') await page.screenshot({ path: join(artifacts, `session-posture-${artifactName}.png`), fullPage: true });
  }
  await button('Technical').click();
  assert.equal(await value('Session ID'), saved.id);
  assert.equal(await value('Firmware revision'), upload.virtualInput.firmwareRevision);
  assert.deepEqual(errors, []);
  if (recordDemo) {
    await page.close();
    await page.video().saveAs(join(artifacts, 'release-walkthrough.webm'));
    console.log('Recorded the production walkthrough from continuous pivot motion to saved analytics');
  } else {
    console.log(`${mode}: brief lean suppressed, four live destinations, offline correction, reload-safe pending save, lost ACK and duplicate retry, SQLite restart, weekly/daily History and six session panels passed`);
  }
}

async function verifyReplays(url) {
  const profiles = [/Fit · Low/, /Moderate deviation/, /Frequent deviation/];
  const pages = await Promise.all(profiles.map(async (profile, index) => {
    const page = await browser.newPage(index === 1 ? devices['Pixel 7'] : { viewport: { width: 1440, height: 900 } });
    await page.goto(url);
    await page.getByRole('button', { name: 'Demo Sessions', exact: true }).click();
    const picker = page.getByRole('dialog');
    await picker.getByRole('radio', { name: profile }).check();
    const speed = picker.getByRole('combobox', { name: 'Speed' });
    assert.deepEqual(await speed.locator('option').allTextContents(), ['1×', '2×', '5×', '10×', '30×']);
    await speed.selectOption(String([1, 2, 5][index]));
    await picker.getByRole('button', { name: 'Play demo' }).click();
    const playback = page.locator('.replay-progress[data-phase=playing]');
    await playback.waitFor();
    const pivot = await page.getByRole('button', { name: 'Drag lower back pivot' }).boundingBox();
    await playback.getByRole('combobox', { name: 'Speed' }).selectOption('30');
    await page.waitForFunction(() => Number(document.querySelector('#pitch')?.value) > 15);
    assert.equal(await page.getByRole('slider', { name: 'Pitch' }).isDisabled(), true);
    assert.notDeepEqual(await page.getByRole('button', { name: 'Drag lower back pivot' }).boundingBox(), pivot);
    await page.getByRole('tab', { name: 'Posture', exact: true }).click();
    await page.getByRole('tabpanel', { name: 'Posture' }).getByText('Deviation / limit', { exact: true }).waitFor();
    assert.equal(await page.locator('.processing-readings tbody tr:last-child td').count(), 2);
    return page;
  }));
  console.log('All three traces are playing at 30×; figure, readouts and speed controls passed.');
  await Promise.all(pages.map(async page => {
    await savePrompt(page).waitFor({ timeout: 220_000 });
    await approve(page);
  }));
  await Promise.all(pages.map(page => page.locator('[data-save=saved]').waitFor({ timeout: 220_000 })));
  assert.equal(posts.filter(post => post.status === 201).length, 3);
  const rows = await (await fetch(backendUrl + endpoint)).json();
  const statistics = {};
  const peaks = {};
  for (const row of rows) {
    const session = await (await fetch(backendUrl + endpoint + '/' + row.id)).json();
    assert.equal(session.endReason, 'replay_completed');
    assert.equal(session.endTime - session.startTime, 1_800_000);
    assert.equal(session.sampleCount, 90_000);
    assert.equal(session.actualAcceptedRate, 50);
    assert.equal(session.gaps, 0);
    assert.ok(session.adaptive.length >= 1799);
    assert.equal(session.adaptiveTuning, 'demo-v2');
    assert.ok(session.feedbackCount > 0);
    peaks[session.replayProfile] = session.samples.reduce((peak, sample) => Math.max(peak, sample.pitchThreshold, sample.rollThreshold), 0);
    statistics[session.replayProfile] = session.samples.filter(sample => sample.pitchDeviation > sample.pitchThreshold || sample.rollDeviation > sample.rollThreshold).length;
    if (demoExport) {
      await mkdir(demoExport, { recursive: true });
      const response = await fetch(`${backendUrl}${endpoint}/${row.id}`);
      assert.ok(response.ok);
      await pipeline(response.body, createGzip({ level: 9 }), createWriteStream(join(demoExport, `${session.replayProfile}.json.gz`)));
    }
  }
  assert.ok(statistics.fit < statistics.moderate && statistics.moderate < statistics.frequent);
  assert.ok(peaks.fit < peaks.moderate && peaks.moderate < peaks.frequent, JSON.stringify(peaks));
  assert.ok(peaks.frequent >= 4.48 && peaks.frequent <= 4.55, JSON.stringify(peaks));
  const page = pages[0];
  await Promise.all(pages.slice(1).map(open => open.close()));
  const button = name => page.getByRole('button', { name, exact: true });
  await button('History').click();
  await page.getByText(/Demo playback · Fit · Low deviation/).waitFor({ timeout: 45_000 });
  for (const period of ['Weekly', 'Daily']) {
    await button(period).click();
    const charts = page.locator('.history-charts');
    await charts.getByText('Posture consistency', { exact: true }).waitFor();
    assert.equal(await charts.locator('figure').count(), 6);
    assert.ok(await charts.locator('.history-plot').count() >= 5);
  }
  await button('Sessions').click();
  await page.locator('.session-list li').filter({ hasText: 'Frequent deviation' }).getByRole('button', { name: 'Open session' }).click();
  await page.getByRole('heading', { name: 'Session overview' }).waitFor();
  await page.getByText(/Demo playback · Frequent deviation · replay completed/).waitFor();
  console.log('Full replay sessions saved at 50 Hz with distinct out-of-limit sample counts:', statistics);
  console.log('Peak Demo thresholds:', peaks);
}

async function verifyReplayStop(url) {
  const page = await browser.newPage(mode === 'touch' ? devices['Pixel 7'] : { viewport: { width: 1440, height: 900 } });
  await page.goto(url);
  const button = name => page.getByRole('button', { name, exact: true });
  await button('Demo Sessions').click();
  await page.getByRole('dialog').getByRole('combobox', { name: 'Speed' }).selectOption('5');
  await button('Play demo').click();
  await page.locator('.replay-progress[data-phase=playing]').waitFor();
  await page.getByRole('tab', { name: 'IMU' }).click();
  await page.waitForFunction(() => Number(document.querySelector('.replay-progress progress')?.value) >= 4_000_000);
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: /Download trace/ }).click();
  const trace = JSON.parse(await readFile(await (await download).path(), 'utf8'));
  assert.equal(trace.replayProfile, 'moderate');
  assert.ok(trace.samples.length >= 200);
  assert.ok(trace.samples.every((sample, i) => !i || sample.timestampUs - trace.samples[i - 1].timestampUs === 20_000));
  await button('Stop demo').click();
  await savePrompt(page).getByRole('button', { name: 'No', exact: true }).click();
  const undo = button('Undo');
  await undo.waitFor();
  assert.equal(posts.length, 0);
  await undo.click();
  await savePrompt(page).waitFor();
  assert.equal(posts.length, 0);
  await approve(page);
  await page.locator('[data-save=saved]').waitFor();
  const rows = await (await fetch(backendUrl + endpoint)).json();
  assert.equal(rows.length, 1);
  const session = await (await fetch(backendUrl + endpoint + '/' + rows[0].id)).json();
  assert.equal(session.replayProfile, 'moderate');
  assert.equal(session.calibration.adaptiveMode, 'DEMO');
  assert.ok(session.samples.every(sample => sample.adaptiveMode === 'DEMO'));
  assert.equal(await page.getByRole('combobox', { name: 'Mode', exact: true }).inputValue(), 'PRODUCTION');
  await button('Compare Production and Demo modes').click();
  const guide = page.getByRole('dialog', { name: 'Production and Demo' });
  await guide.getByText('0.25°/min', { exact: true }).waitFor();
  await guide.getByText('3.5°/min', { exact: true }).waitFor();
  await guide.getByRole('button', { name: 'Done' }).click();
  assert.equal(session.endReason, 'user_stopped');
  assert.ok(session.endedUs - session.startedUs >= 4_000_000 && session.endedUs - session.startedUs < 1_800_000_000);
  assert.equal(session.actualAcceptedRate, 50);
  assert.equal(await page.getByRole('slider', { name: 'Pitch' }).isEnabled(), true);

  await button('Demo Sessions').click();
  await button('Play demo').click();
  await page.waitForFunction(() => Number(document.querySelector('.replay-progress progress')?.value) >= 1_000_000);
  await button('Stop demo').click();
  await savePrompt(page).getByRole('button', { name: 'No', exact: true }).click();
  await undo.waitFor();
  const declinedAt = Date.now();
  const counter = page.getByRole('timer');
  assert.match(await counter.textContent(), /^(10|9)s left$/);
  await counter.filter({ hasText: /^8s left$/ }).waitFor();
  await undo.waitFor({ state: 'hidden', timeout: 13_000 });
  assert.ok(Date.now() - declinedAt >= 9_000, 'Undo should remain available for ten seconds');
  assert.equal((await (await fetch(backendUrl + endpoint)).json()).length, 1);
  assert.equal(posts.length, 1, 'A declined session never uploads');
  console.log(`${mode}: a partial demo saved only after Undo and approval, a declined demo expired, and the raw trace exported at 50 Hz.`);
}

async function verifyHistory(url) {
  const page = await browser.newPage(mode === 'touch' ? devices['Pixel 7'] : { viewport: { width: 1440, height: 900 } });
  await page.goto(url);
  const button = name => page.getByRole('button', { name, exact: true });
  async function openExample(profile, reportMode = 'DEMO') {
    await button('Demo Sessions').click();
    await page.getByRole('dialog').getByRole('radio', { name: profile }).check();
    await page.getByRole('combobox', { name: 'Saved report mode' }).selectOption(reportMode);
    await button('Open saved demo').click();
    await page.getByText(new RegExp(`^Pre-saved demo ·.* · ${reportMode === 'DEMO' ? 'Demo' : 'Production'} mode$`)).waitFor();
    await page.getByRole('heading', { name: 'Session overview' }).waitFor();
    const result = page.locator('[data-destination=session] .values > div').filter({ has: page.getByText('Accepted samples', { exact: true }) });
    assert.equal(await result.locator('dd').textContent(), '90000');
    if (reportMode === 'PRODUCTION' && profile.test('Moderate deviation')) {
      await button('Adaptive').click();
      assert.equal(await page.getByText('Effective threshold stayed at 4.00°. It matched the calibrated limit.', { exact: true }).count(), 2);
      await page.getByText('Peak smoothed evidence was 0.125. Activation requires a value above 0.30.', { exact: true }).waitFor();
      await page.getByText('Peak smoothed evidence was 0.076. Activation requires a value above 0.30.', { exact: true }).waitFor();
      const chart = page.getByRole('slider', { name: 'Pitch adaptive threshold timeline, Degrees by elapsed minutes' });
      const card = page.locator('.report-chart').filter({ has: chart });
      await chart.getByText('Elapsed time (min)', { exact: true }).waitFor();
      const bounds = await chart.boundingBox();
      const position = { x: bounds.width / 2, y: 85 };
      if (mode === 'touch') await chart.tap({ position });
      else await chart.hover({ position });
      await card.locator('.trace-tooltip').waitFor();
      const minute = Number.parseFloat(await card.locator('.trace-tooltip strong').textContent());
      assert.ok(minute > 10 && minute < 20);
      assert.match(await chart.getAttribute('aria-valuetext'), /Effective threshold: [\d.]+ min, 4°/);
      await chart.press('Home');
      assert.equal(await card.locator('.trace-tooltip strong').textContent(), '0 min');
      await chart.press('ArrowRight');
      assert.ok(Number.parseFloat(await card.locator('.trace-tooltip strong').textContent()) > 0);
      await chart.press('End');
      assert.ok(Number.parseFloat(await card.locator('.trace-tooltip strong').textContent()) > 29.99);
      await chart.press('Escape');
      await card.locator('.trace-tooltip').waitFor({ state: 'hidden' });
    }
  }
  for (const profile of [/Fit · Low/, /Moderate deviation/, /Frequent deviation/]) {
    await openExample(profile);
    await button('Monitor').click();
    await openExample(profile, 'PRODUCTION');
    await button('Open Demo version').click();
    await page.getByText(/^Pre-saved demo ·.* · Demo mode$/).waitFor();
    await button('Monitor').click();
  }
  assert.equal(posts.length, 0);

  await button('Demo Sessions').click();
  await page.getByRole('dialog').getByRole('combobox', { name: 'Speed' }).selectOption('30');
  await button('Play demo').click();
  await page.waitForFunction(() => Number(document.querySelector('.replay-progress progress')?.value) >= 4_000_000);
  await button('Stop demo').click();
  await approve(page);
  await page.locator('[data-save=saved]').waitFor();
  const evidence = JSON.parse(posts.find(post => post.status === 201).body);
  const nextWeek = new Date();
  nextWeek.setDate(nextWeek.getDate() + 14 - (nextWeek.getDay() + 6) % 7);
  nextWeek.setHours(12, 0, 0, 0);
  const fixtures = [];
  for (const offset of [0, 1, 1.1, -7]) {
    const id = randomUUID();
    fixtures.push(id);
    const variant = offset !== -7 ? evidence : { ...evidence, adaptiveTuning: undefined, baseline: { ...evidence.baseline, adaptiveMode: 'PRODUCTION' },
      frames: evidence.frames.map(frame => frame.type === 'sample' ? { ...frame, adaptiveMode: 'PRODUCTION' }
        : frame.type === 'adaptive' ? { ...frame, mode: 'PRODUCTION' } : frame) };
    const response = await fetch(backendUrl + endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
      ...variant, id, timeOriginMs: nextWeek.getTime() + Math.round(offset * 86_400_000) - evidence.startedUs / 1000,
    }) });
    assert.equal(response.status, 201);
  }
  const ids = async () => new Set((await (await fetch(backendUrl + endpoint)).json()).map(row => row.id));
  const confirm = label => page.getByRole('dialog').getByText(label);

  await button('History').click();
  const modeFilter = page.getByRole('combobox', { name: 'Controller mode' });
  await modeFilter.selectOption('PRODUCTION');
  await page.locator('.session-list li').filter({ hasText: 'Production mode' }).waitFor();
  assert.equal(await page.locator('.session-list li').count(), 1);
  await modeFilter.selectOption('DEMO');
  assert.equal(await page.locator('.session-list li').count(), 4);
  await modeFilter.selectOption('all');
  const firstDelete = page.getByRole('button', { name: /^Delete session from/ }).first();
  await firstDelete.click();
  await confirm(/Permanently delete the session/).waitFor();
  await button('Cancel').click();
  assert.equal((await ids()).size, 5);
  await firstDelete.click();
  await button('Delete permanently').click();
  await page.getByText('1 session deleted.', { exact: true }).waitFor();
  assert.deepEqual(await ids(), new Set([evidence.id, fixtures[0], fixtures[1], fixtures[3]]));

  await button('Daily').click();
  const observedCard = page.locator('.history-chart').filter({ hasText: 'Observed monitoring time' });
  await observedCard.locator('.history-plot').waitFor();
  assert.match(await observedCard.locator('.history-plot > div').first().getAttribute('title'), /Within limits: [\d.]+ min/);
  await button('Delete this day').click();
  await confirm(/Permanently delete sessions that started during/).waitFor();
  await button('Delete permanently').click();
  await page.getByText('No saved sessions for this period.', { exact: true }).waitFor();
  assert.deepEqual(await ids(), new Set([evidence.id, fixtures[0], fixtures[3]]));

  await button('Weekly').click();
  await button('Delete this week').click();
  await button('Delete permanently').click();
  await page.getByText('No saved sessions for this period.', { exact: true }).waitFor();
  assert.deepEqual(await ids(), new Set([evidence.id, fixtures[3]]));

  await button('Clear history').click();
  await confirm(/Permanently delete all saved History sessions/).waitFor();
  await button('Delete permanently').click();
  await page.getByText('2 sessions deleted.', { exact: true }).waitFor();
  assert.equal((await ids()).size, 0);
  await button('Monitor').click();
  await openExample(/Fit · Low/);
  assert.equal((await ids()).size, 0);
  console.log(`${mode}: all three archived demos opened without playback. Cancel, individual, daily, weekly and full History removal passed.`);
}
