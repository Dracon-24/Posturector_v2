import assert from 'node:assert/strict';
import { chromium, devices } from 'playwright';
const url = process.env.POSE_STUDIO_URL ?? 'http://127.0.0.1:4173/';
const browser = await chromium.launch({ channel: 'chrome' });
try {
  for (const [name, config] of [
    ['Mac desktop Chrome', { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 }],
    ['Android Chrome emulation', devices['Pixel 7']],
  ]) {
    const page = await browser.newPage(config);
    await page.addInitScript(() => {
      const raf = requestAnimationFrame;
      window.renderTimes = new Set();
      window.inputToDraw = [];
      window.addEventListener('pointermove', () => { window.lastPointerInput = performance.now(); }, true);
      window.requestAnimationFrame = callback => raf(time => {
        window.currentFrameTime = time;
        callback(time);
      });
      const draw = WebGL2RenderingContext.prototype.drawElements;
      WebGL2RenderingContext.prototype.drawElements = function(...args) {
        if (!window.renderTimes.has(window.currentFrameTime) && window.lastPointerInput != null) {
          window.inputToDraw.push(performance.now() - window.lastPointerInput);
          window.lastPointerInput = undefined;
        }
        window.renderTimes.add(window.currentFrameTime);
        return draw.apply(this, args);
      };
      window.addEventListener('pointerdown', event => { window.currentPointer = event.pointerId; }, true);
    });
    await page.goto(url);
    await page.locator('.viewport[data-status=ready]').waitFor({ timeout: 15000 });
    const anchor = page.getByRole('button', { name: 'Drag lower back pivot' });
    const box = await anchor.boundingBox();
    const x = box.x + 22, y = box.y + 22;
    await page.mouse.move(x, y);
    await page.mouse.down();
    const result = await page.evaluate(async ([x, y]) => {
      const target = [...document.querySelectorAll('.pivot-marker')].find(item => item.getAttribute('aria-pressed') === 'true');
      const gl = document.querySelector('canvas').getContext('webgl2');
      const info = gl.getExtension('WEBGL_debug_renderer_info');
      const gpu = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
      const loadToReadyMs = performance.now();
      const model = performance.getEntriesByType('resource').find(entry => /\.glb(?:\?|$)/.test(entry.name));
      await new Promise(resolve => {
        const start = performance.now();
        const warmup = now => {
          target.dispatchEvent(new PointerEvent('pointermove', { pointerId: window.currentPointer, clientX: x + 10, clientY: y + 20, bubbles: true }));
          if (now - start < 200) requestAnimationFrame(warmup); else resolve();
        };
        requestAnimationFrame(warmup);
      });
      window.renderTimes.clear();
      window.inputToDraw.length = 0;
      const samples = await new Promise(resolve => {
        const start = performance.now(), times = [];
        const tick = now => {
          const elapsed = now - start;
          times.push(now);
          target.dispatchEvent(new PointerEvent('pointermove', { pointerId: window.currentPointer,
            clientX: x + 72 * Math.sin(elapsed / 330), clientY: y + 63 * Math.cos(elapsed / 410), bubbles: true }));
          if (elapsed < 2200) requestAnimationFrame(tick); else resolve(times);
        };
        requestAnimationFrame(tick);
      });
      const frames = [...window.renderTimes].filter(Number.isFinite).sort((a, b) => a - b);
      const durations = frames.slice(1).map((time, i) => time - frames[i]).sort((a,b) => a-b);
      // Space individual inputs apart so the next draw is for that pose change.
      const waitFrame = () => new Promise(resolve => requestAnimationFrame(resolve));
      await waitFrame();
      await waitFrame();
      window.inputToDraw.length = 0;
      for (let index = 0; index < 12; index++) {
        const shift = index % 2 ? 32 : -32;
        target.dispatchEvent(new PointerEvent('pointermove', {
          pointerId: window.currentPointer, clientX: x + shift, clientY: y - shift, bubbles: true,
        }));
        await waitFrame();
        await waitFrame();
      }
      const latencies = [...window.inputToDraw].sort((a,b) => a-b);
      return {
        gpu,
        loadToReadyMs,
        modelBytes: model?.decodedBodySize,
        modelFetchMs: model?.duration,
        devicePixelRatio,
        canvasScale: gl.drawingBufferWidth / gl.canvas.clientWidth,
        renderedFrames: frames.length,
        fps: (frames.length - 1) * 1000 / (frames.at(-1) - frames[0]),
        p95FrameMs: durations[Math.floor(durations.length * .95)],
        isolatedInputsMeasured: latencies.length,
        p95InputToDrawMs: latencies[Math.floor(latencies.length * .95)],
      };
    }, [x, y]);
    await page.mouse.up();
    assert.equal(result.isolatedInputsMeasured, 12);
    assert.ok(result.renderedFrames > 20, 'Profile should record continuous WebGL drawing');
    console.log(name, JSON.stringify(result));
    if (name === 'Mac desktop Chrome') {
      const canRestore = await page.evaluate(() => {
        window.glRestore = document.querySelector('canvas').getContext('webgl2').getExtension('WEBGL_lose_context');
        if (!window.glRestore) return false;
        window.glRestore.loseContext();
        return true;
      });
      if (canRestore) {
        await page.locator('.viewport[data-status=paused]').waitFor({ timeout: 3000 });
        const before = await page.getByRole('slider', { name: 'Pitch' }).inputValue();
        await page.evaluate(() => window.glRestore.restoreContext());
        await page.locator('.viewport[data-status=ready]').waitFor({ timeout: 5000 });
        assert.equal(await page.getByRole('slider', { name: 'Pitch' }).inputValue(), before);
        console.log('Chrome WebGL loss and recovery retained the pose');
      }
    }
    await page.close();
  }
} finally { await browser.close(); }
