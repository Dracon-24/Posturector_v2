import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';

const url = process.env.POSE_STUDIO_URL ?? 'http://127.0.0.1:4173/';
const artifacts = process.env.POSE_STUDIO_ARTIFACTS;
const poses = [
  ['Neutral', 0, 0], ['Forward', 100, 0], ['Backward', -100, 0],
  ['Left', 0, -100], ['Right', 0, 100], ['Forward-left', 100, -100],
  ['Forward-right', 100, 100], ['Backward-left', -100, -100], ['Backward-right', -100, 100],
];
const views = ['Front', 'Side', 'Three-quarter'];
const browser = await chromium.launch({ channel: 'chrome' });

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 960 }, reducedMotion: 'reduce' });
  await page.goto(url);
  const stage = page.locator('.viewport[data-status=ready]');
  await stage.waitFor({ timeout: 20_000 });
  const pitch = page.getByRole('slider', { name: 'Pitch' }), roll = page.getByRole('slider', { name: 'Roll' });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));

  async function readTilt() {
    // Read the virtual sensor panel after the visible pose and the trailing input buffer settle.
    await page.waitForTimeout(175);
    return page.locator('.imu-tilt').locator('span').allTextContents();
  }

  async function capture() {
    return (await stage.screenshot({ type: 'jpeg', quality: 86, scale: 'css' })).toString('base64');
  }

  async function sheet(name, figures, columns = 3) {
    if (!artifacts) return;
    await mkdir(artifacts, { recursive: true });
    const contactSheet = await browser.newPage({ viewport: { width: 1200, height: 860 } });
    await contactSheet.setContent(`<style>
      body{margin:0;padding:12px;background:#10161e;color:#eff5f9;font:17px system-ui}
      main{display:grid;grid-template-columns:repeat(${columns},minmax(0,1fr));gap:10px}
      figure{margin:0;background:#18232e;border:1px solid #3c5065;border-radius:7px;overflow:hidden}
      figcaption{padding:5px 9px} img{display:block;width:100%}
      </style><main>${figures.map(([label, image]) => `<figure><figcaption>${label}</figcaption><img src="data:image/jpeg;base64,${image}" /></figure>`).join('')}</main>`);
    await contactSheet.locator('img').last().evaluate(image => image.decode());
    await contactSheet.screenshot({ path: join(artifacts, name), type: 'jpeg', quality: 90, fullPage: true });
    await contactSheet.close();
  }

  const reference = new Map();
  for (const view of views) {
    await page.getByRole('button', { name: view, exact: true }).click();
    await page.locator(`.viewport[data-rendered-view=${view.toLowerCase()}]`).waitFor();
    const figures = [];
    for (const [label, p, r] of poses) {
      await pitch.fill(String(p)); await roll.fill(String(r));
      const reading = await readTilt();
      assert.equal(await pitch.inputValue(), String(p));
      assert.equal(await roll.inputValue(), String(r));
      if (reference.has(label)) assert.deepEqual(reading, reference.get(label), `${label} IMU output changed with camera`);
      else reference.set(label, reading);
      if (artifacts) figures.push([`${view} · ${label}`, await capture()]);
    }
    await sheet(`poses-${view.toLowerCase()}.jpg`, figures);
  }

  await page.getByRole('button', { name: 'Reset pose' }).click();
  const narrow = [];
  for (const width of [320, 393, 768]) {
    await page.setViewportSize({ width, height: 900 });
    // Marker positions are updated on the frame that resizes the WebGL drawing buffer.
    await page.waitForFunction(() => {
      const model = document.querySelector('.viewport');
      const canvas = model?.querySelector('canvas');
      return canvas && canvas.width === Math.floor(model.clientWidth * Math.min(window.devicePixelRatio || 1, 1.65));
    });
    const viewport = await stage.boundingBox();
    assert.ok(viewport && viewport.width > 265 && viewport.height > 300, `${width}px viewport lost its pose area`);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth === innerWidth), `${width}px viewport overflowed horizontally`);
    for (const name of ['pelvis', 'lower back', 'chest']) {
      const handle = await page.getByRole('button', { name: `Drag ${name} pivot` }).boundingBox();
      assert.ok(handle && handle.x >= viewport.x && handle.x + handle.width <= viewport.x + viewport.width, `${name} is outside the ${width}px pose area`);
    }
    if (artifacts) narrow.push([`${width}px · Three-quarter`, await capture()]);
  }
  await sheet('poses-narrow.jpg', narrow);
  assert.deepEqual(errors, []);
  console.log('Integrated model: all nine poses across three views; camera-invariant IMU; 320, 393 and 768 px controls and fit passed');
} finally {
  await browser.close();
}
