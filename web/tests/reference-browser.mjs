import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { chromium, webkit } from 'playwright';

export async function browserReference(mode) {
  const assets = {
    '/': ['text/html', '<!doctype html><meta charset="utf-8"><title>Belt controller reference</title>'],
    '/reference-worker.mjs': ['text/javascript', readFileSync(new URL('./reference-browser-worker.mjs', import.meta.url))],
    '/belt-core.mjs': ['text/javascript', readFileSync(new URL('../src/generated/belt-core.mjs', import.meta.url))],
    '/belt-core.wasm': ['application/wasm', readFileSync(new URL('../src/generated/belt-core.wasm', import.meta.url))],
  };
  const browser = mode === 'webkit' ? await webkit.launch() : await chromium.launch({ channel: 'chrome' });
  const server = createServer((request, response) => {
    const asset = assets[request.url];
    if (asset) response.writeHead(200, { 'Content-Type': asset[0] }).end(asset[1]);
    else response.writeHead(404).end();
  });
  const close = async () => {
    await browser.close();
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  };
  try {
    await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    return {
      close,
      async trace(inputs) {
        const output = await page.evaluate(data => new Promise((resolve, reject) => {
          const worker = new Worker('/reference-worker.mjs', { type: 'module' });
          const timeout = setTimeout(() => {
            worker.terminate();
            reject(new Error('Controller reference worker timed out'));
          }, 10_000);
          worker.onmessage = ({ data }) => {
            clearTimeout(timeout);
            worker.terminate();
            resolve(data);
          };
          worker.onerror = error => {
            clearTimeout(timeout);
            worker.terminate();
            reject(new Error(error.message));
          };
          worker.postMessage(data);
        }), inputs);
        assert.ifError(output.error);
        assert.equal(output.failures, 0);
        assert.match(output.diagnostics.join('\n'), /3608, failures: 0/);
        return output.lines.map(line => JSON.parse(line));
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
