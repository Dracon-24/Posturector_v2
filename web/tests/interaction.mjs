import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium, devices, webkit } from 'playwright';

const url = process.env.POSE_STUDIO_URL ?? 'http://127.0.0.1:4173/';
const artifacts = process.env.POSE_STUDIO_ARTIFACTS;
if (artifacts) await mkdir(artifacts, { recursive: true });

const marker = (page, name) => page.getByRole('button', { name: `Drag ${name} pivot` });
const slider = (page, name) => page.getByRole('slider', { name });
const values = page => Promise.all(['Pitch', 'Roll'].map(async axis => Number(await slider(page, axis).inputValue())));

async function until(check, message) {
  for (let attempt = 0; attempt < 125; attempt++) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 24));
  }
  throw new Error(message);
}

async function center(locator) {
  const rect = await locator.boundingBox();
  assert.ok(rect);
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
}

function watchErrors(page) {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  return errors;
}

async function load(page) {
  await page.goto(url);
  await page.locator('.viewport[data-status=ready]').waitFor({ timeout: 25000 });
  assert.ok(await marker(page, 'lower back').isVisible());
}

async function selectView(page, label) {
  await page.getByRole('button', { name: label, exact: true }).click();
  await page.locator(`.viewport[data-rendered-view=${label.toLowerCase()}]`).waitFor();
}

async function checkMonitorLayout(page) {
  const controls = ['.viewport', '#pitch', '#roll', '.live-dashboard'];
  const clipped = await page.evaluate(selectors => selectors.filter(selector => {
    const { top, right, bottom, left } = document.querySelector(selector).getBoundingClientRect();
    return top < 0 || right > innerWidth || bottom > innerHeight || left < 0;
  }), controls);
  assert.deepEqual(clipped, [], 'The figure, sliders, and live readouts should share the first screen');
  assert.ok(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight), 'Initial Monitor should have no page scroll');
}

async function checkDesktop(browser, name) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = watchErrors(page);
  await load(page);
  await checkMonitorLayout(page);
  await page.setViewportSize({ width: 1280, height: 720 });
  await checkMonitorLayout(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  assert.equal(await page.getByRole('button', { name: 'Three-quarter', exact: true }).getAttribute('aria-pressed'), 'true');
  if (artifacts) await page.screenshot({ path: join(artifacts, `${name}.png`) });

  // Front view uses sideways input only. Capture keeps the adjustment active away from the handle.
  await selectView(page, 'Front');
  const p = await center(marker(page, 'lower back'));
  const chestAtRest = await center(marker(page, 'chest'));
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  await page.mouse.move(p.x - 27, p.y + 18, { steps: 6 });
  await until(async () => (await values(page))[1] > 10, 'Front drag did not reach an intermediate tilt');
  const first = await values(page);
  assert.equal(first[0], 0);
  assert.ok(first[1] < 40, 'Small drag should remain between the limits');
  await until(async () => Math.abs((await center(marker(page, 'chest'))).x - chestAtRest.x) > 2,
    'The body above the active pivot should move on screen');
  await page.mouse.move(p.x - 85, p.y + 26, { steps: 9 });
  await until(async () => (await values(page))[1] > first[1] + 20, 'Extended drag did not increase tilt');
  await page.mouse.move(p.x + 37, p.y, { steps: 10 });
  await until(async () => (await values(page))[1] < -15, 'Direction reversal did not cross neutral');
  await page.mouse.move(p.x + 300, p.y, { steps: 9 });
  await until(async () => (await values(page))[1] === -100, 'Drag should stop at the joint limit');
  await page.mouse.move(p.x + 285, p.y, { steps: 3 });
  await until(async () => (await values(page))[1] > -100, 'Reversal at the limit should respond immediately');
  await page.mouse.up();
  const held = await values(page);
  const stageBefore = await page.locator('.viewport').boundingBox();
  await page.getByRole('tab', { name: 'Adaptive' }).click();
  assert.ok(await page.getByRole('tabpanel', { name: 'Adaptive' }).isVisible());
  await page.getByRole('tab', { name: 'Adaptive' }).press('ArrowLeft');
  assert.ok(await page.getByRole('tabpanel', { name: 'Posture' }).isVisible());
  assert.deepEqual(await values(page), held);
  assert.deepEqual(await page.locator('.viewport').boundingBox(), stageBefore);
  await page.mouse.move(p.x - 130, p.y - 46);
  assert.deepEqual(await values(page), held);

  // View selection is presentation-only. The side view changes pitch on a different pivot.
  await selectView(page, 'Side');
  assert.deepEqual(await values(page), held);
  const c = await center(marker(page, 'chest'));
  await page.mouse.move(c.x, c.y);
  await page.mouse.down();
  const travel = await page.locator('.viewport').evaluate(element => element.clientHeight * 0.28);
  await page.mouse.move(c.x + travel, c.y - 20, { steps: 9 });
  await until(async () => (await values(page))[0] > 80, 'Side drag did not bend the chest forward');
  await page.mouse.up();
  assert.equal((await values(page))[1], 0);
  await page.getByRole('button', { name: /Lower back Belt-mounted joint/ }).click();
  assert.deepEqual(await values(page), held);

  await selectView(page, 'Three-quarter');
  const base = await center(marker(page, 'pelvis'));
  await page.mouse.move(base.x, base.y);
  await page.mouse.down();
  await page.mouse.move(base.x + 58, base.y + 60, { steps: 8 });
  await until(async () => { const [pitch, roll] = await values(page); return pitch > 0 && roll < 0; },
    'Three-quarter view did not apply both axes');
  await page.mouse.up();
  const diagonal = await values(page);
  await slider(page, 'Pitch').focus();
  await page.keyboard.press('ArrowLeft');
  assert.ok((await values(page))[0] < diagonal[0]);
  await slider(page, 'Roll').click({ position: { x: 230, y: 14 } });
  assert.ok((await values(page))[1] > 0);
  if (artifacts) await page.screenshot({ path: join(artifacts, `${name}-adjusted.png`) });

  await page.getByRole('button', { name: 'Reset pose' }).click();
  await until(async () => (await values(page)).every(x => x === 0), 'Pose did not return to neutral');
  await page.getByRole('button', { name: /Lower back Belt-mounted joint/ }).click();
  assert.deepEqual(await values(page), [0, 0]);
  await marker(page, 'lower back').focus();
  await page.keyboard.press('ArrowDown');
  assert.ok((await values(page))[0] > 0);
  assert.deepEqual(errors, []);
  await page.close();
  console.log(`${name}: front, side, combined drag, reversal, release, camera isolation, sliders, keyboard, reset passed`);
}

async function checkTouch(browser) {
  const context = await browser.newContext(devices['Pixel 7']);
  const page = await context.newPage();
  const errors = watchErrors(page);
  const session = await context.newCDPSession(page);
  await load(page);
  await checkMonitorLayout(page);
  assert.ok(await page.evaluate(() => matchMedia('(pointer: coarse)').matches));
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth === innerWidth));
  if (artifacts) await page.screenshot({ path: join(artifacts, 'android-emulation.png'), fullPage: true });
  const anchor = await center(marker(page, 'lower back'));
  const send = (type, x, y) => session.send('Input.dispatchTouchEvent', {
    type, touchPoints: x == null ? [] : [{ x, y, id: 1 }],
  });
  const initialScroll = await page.evaluate(() => scrollY);
  await send('touchStart', anchor.x, anchor.y);
  for (let i = 1; i <= 9; i++) await send('touchMove', anchor.x - i * 4, anchor.y + i * 6);
  await until(async () => {
    const [pitch, roll] = await values(page);
    return pitch > 20 && roll > 15;
  }, 'Touch drag did not bend and tilt');
  await send('touchMove', anchor.x + 45, anchor.y - 65);
  await until(async () => {
    const [pitch, roll] = await values(page);
    return pitch < -20 && roll < -15;
  }, 'Reversed touch drag did not change signs');
  await send('touchCancel');
  const held = await values(page);
  assert.ok(held[0] < 0 && held[1] < 0);
  assert.equal(await page.evaluate(() => scrollY), initialScroll);
  assert.equal(await page.locator('.pivot-marker--dragging').count(), 0);

  const dashboard = await page.locator('.dashboard-pages').boundingBox();
  const y = dashboard.y + 26;
  await send('touchStart', dashboard.x + dashboard.width * 0.8, y);
  for (let i = 1; i <= 6; i++) await send('touchMove', dashboard.x + dashboard.width * (0.8 - 0.1 * i), y);
  await send('touchEnd');
  await page.getByRole('tabpanel', { name: 'Posture' }).waitFor();
  assert.deepEqual(await values(page), held);
  assert.equal(await page.evaluate(() => scrollY), initialScroll);
  await page.getByRole('button', { name: 'Reset pose' }).tap();
  await until(async () => (await values(page)).every(x => x === 0), 'Touch reset did not restore neutral');
  assert.deepEqual(errors, []);
  await context.close();
  console.log('Android Chrome emulation: touch move, combined axes, reversal, cancellation, no page scroll, reset passed');
}

if (process.env.POSE_STUDIO_ENGINE === 'webkit') {
  const browser = await webkit.launch();
  try { await checkDesktop(browser, 'WebKit'); } finally { await browser.close(); }
} else {
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    await checkDesktop(browser, 'Desktop-Chrome');
    await checkTouch(browser);
  } finally {
    await browser.close();
  }
}
