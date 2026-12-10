import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { chromium, devices, webkit } from 'playwright';
import { join } from 'node:path';

const artifacts = process.env.POSE_STUDIO_ARTIFACTS;
if (artifacts) await mkdir(artifacts, { recursive: true });
const mode = process.env.POSE_STUDIO_ENGINE || 'chrome';
const url = process.env.POSE_STUDIO_URL || 'http://127.0.0.1:4173/';
const browser = mode === 'webkit' ? await webkit.launch() : await chromium.launch({ channel: 'chrome' });

try {
  const page = await browser.newPage(mode === 'touch' ? devices['Pixel 7'] : { viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.goto(url);
  await page.locator('.viewport[data-status=ready]').waitFor({ timeout: 20_000 });
  await page.waitForFunction(() => Number.parseFloat(document.querySelector('.imu-rate').textContent) > 30);
  const clock = () => page.evaluate(() => Math.round(performance.now() * 1000));
  // Observations are separated in time so we can inspect actual held samples.
  const captureWindow = async (action, settle = 120, duration = 160) => {
    await action();
    await page.waitForTimeout(settle);
    const start = await clock();
    await page.waitForTimeout(duration);
    return [start, await clock()];
  };

  const rest = await captureWindow(async () => {});
  const [blockedStart, blockedEnd] = await page.evaluate(() => {
    const start = performance.now();
    while (performance.now() - start < 175) {
      // Deliberately stall the DOM and its render callbacks during a held pose.
    }
    return [Math.round(start * 1000), Math.round(performance.now() * 1000)];
  });
  const lowerBack = page.getByRole('button', { name: 'Drag lower back pivot' });
  const rect = await lowerBack.boundingBox();
  assert.ok(rect);
  const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
  const startMotion = await clock();
  let forwardRight;
  let backwardLeft;
  if (mode === 'touch') {
    const session = await page.context().newCDPSession(page);
    const touch = (type, x, y) => session.send('Input.dispatchTouchEvent', {
      type, touchPoints: x == null ? [] : [{ x, y, id: 1 }],
    });
    await touch('touchStart', x, y);
    for (let step = 1; step <= 8; step++) await touch('touchMove', x - step * 5, y + step * 6);
    forwardRight = await captureWindow(async () => {});
    for (let step = 1; step <= 13; step++) await touch('touchMove', x - 40 + step * 6, y + 48 - step * 7);
    await touch('touchEnd');
    backwardLeft = await captureWindow(async () => {});
  } else {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x - 43, y + 54, { steps: 10 });
    forwardRight = await captureWindow(async () => {});
    await page.mouse.move(x + 48, y - 50, { steps: 16 });
    await page.waitForTimeout(35);
    await page.mouse.up();
    backwardLeft = await captureWindow(async () => {});
  }

  const camera = await captureWindow(() => page.getByRole('button', { name: 'Side', exact: true }).click());
  const selected = page.getByRole('button', { name: /Chest Upper torso/ });
  const chest = await captureWindow(async () => {
    await selected.click();
    await page.getByRole('slider', { name: 'Pitch' }).focus();
    await page.keyboard.press('End');
  });
  if (artifacts) await page.screenshot({ path: join(artifacts, `imu-${mode}.png`), fullPage: true });
  const reset = await captureWindow(() => page.getByRole('button', { name: 'Reset pose' }).click(), 430);
  const downloadEvent = page.waitForEvent('download');
  await page.getByRole('tab', { name: 'IMU' }).click();
  await page.getByRole('button', { name: /Download trace/ }).click();
  const data = JSON.parse(await readFile(await (await downloadEvent).path(), 'utf8'));

  assert.equal(data.mount, 'lumbar-upright-v2');
  assert.equal(data.periodUs, 20_000);
  assert.equal(data.profile, 'gravity-and-rotation-v1');
  const samples = data.samples;
  assert.ok(samples.length > 100);
  for (let i = 1; i < samples.length; i++) {
    const before = samples[i - 1], after = samples[i];
    assert.equal(after.sequence - before.sequence, 1 + after.skippedTicks);
    assert.ok(after.timestampUs > before.timestampUs);
  }
  assert.ok(samples.slice(-1)[0].actualRateHz > 44 && samples.slice(-1)[0].actualRateHz < 54);
  assert.ok(samples.filter(sample => sample.timestampUs > blockedStart && sample.timestampUs < blockedEnd).length >= 5,
    'Sensor sampling should continue while the page render loop is blocked');

  const at = ([start, end]) => samples.filter(row => row.timestampUs >= start && row.timestampUs <= end);
  const held = window => {
    const rows = at(window);
    assert.ok(rows.length >= 4);
    const valid = rows.filter(sample => !sample.discontinuity);
    assert.ok(valid.length >= 4);
    assert.ok(valid.every(row => row.gyroscopeDps.every(value => Math.abs(value) < 0.01)));
    return valid[0].gravityTiltDeg;
  };
  assert.ok(Math.abs(held(rest).pitch) < 0.01);
  const positive = held(forwardRight);
  assert.ok(positive.pitch > 1 && positive.roll > 1);
  const negative = held(backwardLeft);
  assert.ok(negative.pitch < -0.4 && negative.roll < -0.9);
  assert.deepEqual(held(camera), negative);
  assert.deepEqual(held(chest), negative);
  const upright = held(reset);
  assert.ok(Math.abs(upright.pitch) < 0.01 && Math.abs(upright.roll) < 0.01);

  const movement = at([startMotion, backwardLeft[0]]).filter(sample => !sample.discontinuity);
  assert.ok(movement.some(row => row.firmwareGyroscopeDps[0] > 1 && row.firmwareGyroscopeDps[1] < -1));
  assert.ok(movement.some(row => row.firmwareGyroscopeDps[0] < -1 && row.firmwareGyroscopeDps[1] > 1));
  assert.deepEqual(errors, []);
  const review = { mode, captureWindowsUs: { rest, forwardRight, backwardLeft, camera, chest, reset,
    blockedPage: [blockedStart, blockedEnd] }, ...data };
  if (artifacts) await writeFile(join(artifacts, `imu-trace-${mode}.json`), JSON.stringify(review));
  console.log(`${mode}: ${samples.length} samples, ${samples.slice(-1)[0].actualRateHz.toFixed(1)} Hz; movement, reversal, rest, camera/chest isolation, blocked-page sampling and trace download passed`);
} finally {
  await browser.close();
}
