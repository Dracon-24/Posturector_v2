import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const project = join(here, '../..');
const firmware = join(project, 'firmware/posture_belt');
const hashes = readFileSync(join(project, 'docs/web-baseline/reference/firmware.sha256'), 'utf8').trim();
for (const line of hashes.split('\n')) {
  const [expected, name] = line.trim().split(/\s+/);
  assert.equal(createHash('sha256').update(readFileSync(join(firmware, name))).digest('hex'),
    expected, `Reference firmware changed at ${name}`);
}
let sketch = readFileSync(join(firmware, 'posture_belt.ino'), 'utf8');

function replace(pattern, replacement) {
  assert.match(sketch, typeof pattern === 'string' ? new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) : pattern);
  sketch = sketch.replace(pattern, replacement);
}

const platformIncludes = /^#include (?:<Arduino.h>|<Wire.h>|<esp_timer.h>|<esp_system.h>|<driver\/gpio.h>|"WifiLink.h")\n/gm;
assert.equal([...sketch.matchAll(platformIncludes)].length, 6);
replace(platformIncludes, '');
replace(/bool readBytes\([\s\S]+?(?=void updateStability)/, 'bool sensorSetup(){address=0x68;who=0x70;return true;}\n');
replace(/void readCommands\(\)\{[\s\S]+?(?=const char\* adaptiveModeName)/, '');
replace(/void acquire\(\)\{[\s\S]+?(?=  float norm=)/, `void acquire(){
  if (pendingInput == InputState::missing) { missingSample("sensor_status_read_failed"); return; }
  if (pendingInput == InputState::clockGap) { missingSample("acquisition_time_gap"); return; }
  const float nextAx=decoded.ax,nextAy=decoded.ay,nextAz=decoded.az;
`);
replace(/  gx=readInt16\(8\)[^\n]+/, '  gx=decoded.gx;gy=decoded.gy;gz=decoded.gz;');
replace('  motorOff();Wire.begin(SENSOR_SDA,SENSOR_SCL);Wire.setClock(100000);Wire.setTimeOut(20);', '  motorOff();');
replace(/  bool canPair=[\s\S]+?  readCommands\(\);uint32_t now=millis\(\);/, '  uint32_t now=millis();');
replace(/    if\(sensorRecovery.probeDue\(now\)\)\{[\s\S]+?(?=    if\(sensorRecovery.pending\)\{static)/,
  '    if (pendingInput != InputState::idle) acquire();\n');

const directory = mkdtempSync(join(tmpdir(), 'pjt-portable-core-'));
try {
  writeFileSync(join(directory, 'portable_firmware.inc'), '#include "platform.hpp"\n' + sketch);
  const result = spawnSync(process.env.EMXX || 'em++', [
    '-std=c++17', '-O2', '-ffp-contract=off', '-I', here, '-I', firmware, '-I', directory,
    join(here, 'bridge.cpp'), '--no-entry', '-sMODULARIZE=1', '-sEXPORT_ES6=1',
    '-sENVIRONMENT=web,worker', '-sEXPORTED_FUNCTIONS=_belt_init,_belt_step,_belt_command,_belt_snapshot,_belt_verify',
    '-o', join(here, '../src/generated/belt-core.mjs'),
  ], { stdio: 'inherit' });
  if (result.error) throw result.error;
  assert.equal(result.status, 0);
  chmodSync(join(here, '../src/generated/belt-core.wasm'), 0o644);
} finally {
  rmSync(directory, { recursive: true, force: true });
}
