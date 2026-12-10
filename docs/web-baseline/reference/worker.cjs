const { parentPort, workerData } = require('node:worker_threads');

async function run() {
  const lines = [];
  const checks = [];
  const createModule = require(workerData.wasm);
  const app = await createModule({ print: line => lines.push(line), printErr: line => checks.push(line) });
  if (app._fixture_verify()) throw new Error(checks.join('\n'));
  app._fixture_setup();
  for (const step of workerData.inputs) app._fixture_step(...step);
  parentPort.postMessage({ lines, check: checks.join('\n') });
}

run().catch(error => { setImmediate(() => { throw error; }); });
