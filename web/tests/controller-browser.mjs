import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium, devices, webkit } from 'playwright';

const mode = process.env.POSE_STUDIO_ENGINE || 'chrome';
const artifacts = process.env.POSE_STUDIO_ARTIFACTS;
const checkBoundaries = process.env.POSE_STUDIO_BOUNDARIES === '1';
const browser = mode === 'webkit' ? await webkit.launch() : await chromium.launch({ channel: 'chrome' });

try {
  const page = await browser.newPage({ ...(mode === 'touch' ? devices['Pixel 7'] : { viewport: { width: 1440, height: 900 } }),
    reducedMotion: mode === 'touch' ? 'reduce' : 'no-preference' });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  const stallWorker = mode === 'chrome';
  if (stallWorker) {
    await page.route(/\/(?:assets\/imuWorker-[\w-]+\.js|src\/imuWorker\.ts)(?:\?.*)?$/, async route => {
      const response = await route.fetch();
      await route.fulfill({ response, body: await response.text() + `
        self.addEventListener('message', ({ data }) => {
          if (data.kind !== 'test-stall') return;
          const start = performance.now();
          while (performance.now() - start < 3100) {}
        });
      ` });
    });
  }
  await page.addInitScript(({ instrumentWorker, checkBoundaries }) => {
    let testHidden = false;
    const originalHidden = Object.getOwnPropertyDescriptor(Document.prototype, 'hidden')?.get;
    Object.defineProperty(document, 'hidden', { get: () => testHidden || originalHidden?.call(document) });
    window.setTestHidden = value => {
      testHidden = value;
      document.dispatchEvent(new Event('visibilitychange'));
    };
    window.testCompletedRuns = 0;
    const BrowserWorker = window.Worker;
    window.Worker = class extends BrowserWorker {
      constructor(url, options) {
        super(url, options);
        this.addEventListener('message', ({ data }) => {
          if (data.kind === 'run-completed') window.testCompletedRuns++;
        });
        if (instrumentWorker && String(url).includes('imuWorker')) {
          window.stallTestWorker = () => this.postMessage({ kind: 'test-stall' });
        }
      }
        postMessage(data, ...options) {
          super.postMessage(data, ...options);
          if (checkBoundaries && data.kind === 'belt-control' && data.operation === 'stop') {
            super.postMessage(data, ...options);
          }
        }
    };
  }, { instrumentWorker: stallWorker, checkBoundaries });
  await page.goto(process.env.POSE_STUDIO_URL || 'http://127.0.0.1:4173/');
  await page.locator('.viewport[data-status=ready]').waitFor({ timeout: 20_000 });
  const sessionEndpoint = new URL('/api/virtual/sessions', page.url()).href;
  let initialSavedCount = 0;
  if (checkBoundaries) {
    const response = await page.request.get(sessionEndpoint);
    assert.ok(response.ok());
    initialSavedCount = (await response.json()).length;
  }
  const button = name => page.getByRole('button', { name, exact: true });
  const decide = () => page.getByRole('dialog', { name: 'Save this session to History?' })
    .getByRole('button', { name: checkBoundaries ? 'Yes, save' : 'No', exact: true }).click();
  const modeSelect = page.getByRole('combobox', { name: 'Mode' });
  const state = value => page.locator(`.monitor-controls[data-state=${value}]`).waitFor({ timeout: 37_000 });
  await state('DISARMED');
  assert.equal(await modeSelect.inputValue(), 'PRODUCTION');
  assert.equal(await button('Start monitoring').count(), 0);
  if (checkBoundaries) {
    await button('Calibrate').click();
    await state('CALIBRATING');
    const pitch = page.getByRole('slider', { name: 'Pitch' });
    const end = Date.now() + 30_300;
    let forward = true;
    while (Date.now() < end) {
      await pitch.fill(forward ? '100' : '-100');
      forward = !forward;
      await page.waitForTimeout(425);
    }
    await state('FAULT');
    await page.getByText('calibration unstable or insufficient', { exact: true }).waitFor();
    assert.equal(await button('Start monitoring').count(), 0);
    await page.locator('.viewport[data-pwm="0"]').waitFor();
    await button('Reset controller').click();
    await state('DISARMED');
    await button('Reset pose').click();
    await page.waitForTimeout(400);
    console.log(`${mode}: unstable calibration rejected, motor output stayed off, reset enabled a fresh calibration`);
  }
  const calibrationStart = Date.now();
  await button('Calibrate').click();
  await state('CALIBRATING');
  assert.ok(await modeSelect.isDisabled());
  await state('READY');
  assert.ok(Date.now() - calibrationStart >= 29_900);

  const pitch = page.getByRole('slider', { name: 'Pitch' });
  const roll = page.getByRole('slider', { name: 'Roll' });
  const feedback = page.getByText('Correction needed', { exact: true });
  const setBoth = async value => { await pitch.fill(value); await roll.fill(value); };
  const download = async () => {
    const event = page.waitForEvent('download');
    await button('Download last run').click();
    return JSON.parse(await readFile(await (await event).path(), 'utf8'));
  };

  await button('Start monitoring').click();
  await state('MONITORING');
  await setBoth('100');
  await feedback.waitFor({ timeout: 12_000 });
  await page.locator('.viewport[data-observing=true][data-pwm="255"]').waitFor();
  await page.locator('.viewport[data-observing=true][data-pwm="0"]').waitFor();
  if (mode === 'touch') {
    const indicator = page.getByRole('button', { name: 'Drag lower back pivot' }).locator('.pivot-marker__dot');
    assert.equal(await indicator.evaluate(node => getComputedStyle(node).backgroundColor), 'rgb(208, 140, 50)');
  }
  if (artifacts) {
    await mkdir(artifacts, { recursive: true });
    await page.screenshot({ path: join(artifacts, `controller-${mode}.png`), fullPage: true });
  }
  await pitch.fill('0');
  // The first axis settles while the second axis remains outside its threshold.
  await page.waitForFunction(() => {
    const cells = document.querySelectorAll('.processing-readings tbody tr:last-child td');
    const [pitch, roll] = [...cells].map(cell => cell.textContent.split('/').map(Number.parseFloat));
    return pitch[0] < pitch[1] && roll[0] > roll[1];
  });
  assert.ok(await feedback.isVisible());
  await roll.fill('0');
  await page.getByText('1 feedback · 1 correction', { exact: true }).waitFor();
  await button('Stop monitoring').click();
  await state('READY');
  await decide();
  const corrected = await download();
  assert.equal(corrected.mode, 'PRODUCTION');
  assert.equal(corrected.endReason, 'user_stopped');
  assert.ok(corrected.calibration.calibrationDurationMs >= 30_000 &&
    corrected.calibration.calibrationDurationMs <= 30_100);
  assert.ok(corrected.calibration.calibrationSamples >= 1450);
  const acceptedHz = corrected.sampleCount * 1_000_000 / (corrected.endedUs - corrected.startedUs);
  assert.ok(acceptedHz > 45 && acceptedHz < 53, `Expected approximately 50 accepted samples/s, received ${acceptedHz}`);
  assert.equal(corrected.feedbackCount, 1);
  assert.equal(corrected.corrections, 1);
  assert.deepEqual(corrected.events.filter(e => e.kind === 'axis_corrected').map(e => e.axis), ['pitch', 'roll']);
  const overall = corrected.events.find(e => e.kind === 'correction' && e.axis === 'overall');
  const rollEvent = corrected.events.find(e => e.kind === 'axis_corrected' && e.axis === 'roll');
  assert.equal(overall.tUs, rollEvent.tUs);

  await modeSelect.selectOption('DEMO');
  await button('Start monitoring').click();
  await state('MONITORING');
  assert.ok(await modeSelect.isDisabled());
  await setBoth('100');
  await feedback.waitFor({ timeout: 12_000 });
  await page.evaluate(() => window.setTestHidden(true));
  await state('READY');
  await page.locator('.viewport[data-observing=false][data-pwm="0"]').waitFor();
  await page.evaluate(() => window.setTestHidden(false));
  await decide();
  const hidden = await download();
  assert.equal(hidden.mode, 'DEMO');
  assert.equal(hidden.endReason, 'page_hidden');
  assert.equal(hidden.feedbackCount, 1);
  assert.equal(hidden.corrections, 0);
  assert.equal(hidden.events.filter(e => e.kind === 'censored' && e.axis === 'overall').length, 1);
  assert.deepEqual(await download(), hidden);
  assert.equal(await button('Stop monitoring').count(), 0);
  let stalled = null;
  if (stallWorker) {
    await button('Start monitoring').click();
    await state('MONITORING');
    await feedback.waitFor({ timeout: 12_000 });
    await page.evaluate(() => window.stallTestWorker());
    await page.getByText('Waiting for fresh belt data', { exact: true }).waitFor({ timeout: 1500 });
    await page.locator('.viewport[data-observing=false][data-pwm="0"]').waitFor({ timeout: 1000 });
    await state('READY');
    await decide();
    stalled = await download();
    assert.equal(stalled.endReason, 'sensor_unavailable');
    assert.equal(stalled.feedbackCount, 1);
    assert.equal(stalled.corrections, 0);
    assert.equal(stalled.events.filter(e => e.kind === 'censored' && e.axis === 'overall').length, 1);
    await button('Start monitoring').waitFor();
    assert.equal(await button('Stop monitoring').count(), 0);
    assert.deepEqual(await download(), stalled);
  }
  assert.equal(await page.evaluate(() => window.testCompletedRuns), stallWorker ? 3 : 2);
  if (checkBoundaries) {
    const expectedSavedCount = initialSavedCount + (stallWorker ? 3 : 2);
    await page.waitForFunction(async expected => {
      const result = await fetch('/api/virtual/sessions');
      return result.ok && (await result.json()).length === expected;
    }, expectedSavedCount);
    const response = await page.request.get(sessionEndpoint);
    assert.ok(response.ok());
    assert.equal((await response.json()).length, expectedSavedCount);
    console.log(`${mode}: duplicate STOP did not add a finalized run or SQLite row`);
  }
  assert.deepEqual(errors, []);
  if (artifacts) await writeFile(join(artifacts, `controller-runs-${mode}.json`), JSON.stringify({ corrected, hidden, stalled }, null, 2) + '\n');
  console.log(`${mode}: 30 s calibration, production monitoring, PWM, two-axis recovery, explicit stop, demo, and background stop passed${stallWorker ? '; worker stall and wake-up passed' : ''}`);
} finally {
  await browser.close();
}
