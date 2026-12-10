import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { MathUtils, Quaternion, Texture, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { createServer } from 'vite';

const server = await createServer({ server: { middlewareMode: true, watch: null, ws: false } });
try {
  const { ImuSampler, rotationRate, periodUs, inputBufferUs } = await server.ssrLoadModule('/src/virtualImu.ts');
  const { neutralPose } = await server.ssrLoadModule('/src/pose.ts');
  const { poseAt, restMotion } = await server.ssrLoadModule('/src/poseMotion.ts');
  const { readMountChain } = await server.ssrLoadModule('/src/beltFrame.ts');
  const file = await readFile(new URL('../../assets/seated-mannequin/seated-mannequin.glb', import.meta.url));
  // The Node test reads the real rig without a browser image decoder.
  const loader = new GLTFLoader().register(() => ({ name: 'test-textures', loadTexture: async () => new Texture() }));
  const { scene } = await loader.parseAsync(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength), '');
  const chain = readMountChain(scene);
  assert.deepEqual(chain.filter(node => node.joint).map(node => node.joint), ['pelvis', 'lumbar']);

  function approximately(a, b, tolerance = 0.0001) {
    assert.ok(Math.abs(a - b) < tolerance, `Expected ${b}, received ${a}`);
  }

  function vector(actual, expected) {
    assert.ok(actual);
    actual.forEach((value, index) => approximately(value, expected[index]));
  }

  const lumbar = (pitch, roll) => ({ ...neutralPose, lumbar: { pitch, roll } });
  const to = (pose, startUs, durationUs, from = neutralPose) =>
    ({ ...restMotion, startUs, durationUs, from, to: pose });

  // Independent rotation geometry: neutral U=(0,1,0). For Rz(roll)Rx(pitch),
  // its inverse takes U to (sin r, cos r cos p, -cos r sin p).
  const predictedGravity = (pitch, roll) => {
    const p = MathUtils.degToRad(pitch), r = MathUtils.degToRad(roll);
    return [Math.sin(r), Math.cos(r) * Math.cos(p), -Math.cos(r) * Math.sin(p)];
  };

  for (const [pose, pitch, roll] of [
    [neutralPose, 0, 0], [lumbar(1, 0), 9, 0], [lumbar(-1, 0), -5, 0],
    [lumbar(0, 1), 0, 7], [lumbar(0, -1), 0, -7],
    [lumbar(1, 1), 9 / Math.SQRT2, 7 / Math.SQRT2],
    [lumbar(-1, -1), -5 / Math.SQRT2, -7 / Math.SQRT2],
    [{ ...neutralPose, chest: { pitch: 1, roll: 1 } }, 0, 0],
    [{ ...lumbar(1, 0), pelvis: { pitch: 1, roll: 0 } }, 14, 0],
  ]) {
    const sampler = new ImuSampler(chain, to(pose, 0, 0), 0);
    const first = sampler.tick(periodUs);
    const second = sampler.tick(2 * periodUs);
    vector(first.accelerationG, predictedGravity(pitch, roll));
    approximately(first.gravityTiltDeg.pitch, pitch);
    approximately(first.gravityTiltDeg.roll, roll);
    assert.equal(first.discontinuity, 'start');
    assert.equal(first.gyroscopeDps, null);
    vector(second.gyroscopeDps, [0, 0, 0]);
    vector(second.firmwareGyroscopeDps, [0, 0, 0]);
  }

  for (const [pose, physical, firmware] of [
    [lumbar(1, 0), [45, 0, 0], [45, 0, 0]],
    [lumbar(0, 1), [0, 0, 35], [0, -35, 35]],
    [lumbar(0, -1), [0, 0, -35], [0, 35, -35]],
  ]) {
    const sampler = new ImuSampler(chain, restMotion, 0);
    sampler.tick(periodUs);
    sampler.enqueue(to(pose, 10_000 + 1, 200_000));
    const motion = sampler.tick(41_000);
    assert.equal(motion.timestampUs, 41_000 - inputBufferUs);
    vector(motion.gyroscopeDps, physical.map(value => value * 20_999 / 21_000));
    vector(motion.firmwareGyroscopeDps, firmware.map(value => value * 20_999 / 21_000));
    approximately(motion.actualRateHz, 1_000_000 / 21_000);
    sampler.enqueue(to(neutralPose, 31_000 + 1, 200_000, poseAt(to(pose, 10_001, 200_000), 31_001)));
    const reversed = sampler.tick(60_000);
    vector(reversed.gyroscopeDps, physical.map(value => value * (21_000 * (1 - 18_999 / 200_000) - 20_999) / 19_000));
  }

  const z = new Vector3(0, 0, 1);
  const from = new Quaternion().setFromAxisAngle(z, MathUtils.degToRad(179));
  const next = new Quaternion().setFromAxisAngle(z, MathUtils.degToRad(-179));
  vector(rotationRate(from, next, 0.1), [0, 0, 20]);
  vector(rotationRate(from, new Quaternion(-from.x, -from.y, -from.z, -from.w), 0.1), [0, 0, 0]);

  const sampler = new ImuSampler(chain, restMotion, 0);
  assert.equal(sampler.tick(periodUs - 1), null);
  assert.equal(sampler.tick(periodUs).sequence, 1);
  assert.equal(sampler.tick(21_000), null);
  const gap = sampler.tick(104_000);
  assert.equal(gap.timestampUs, 94_000);
  assert.equal(gap.sequence, 5);
  assert.equal(gap.skippedTicks, 3);
  assert.equal(gap.discontinuity, 'clock-gap');
  assert.equal(gap.firmwareGyroscopeDps, null);
  assert.ok(gap.actualRateHz < 20);
  sampler.enqueue(to(lumbar(1, 0), 85_000, 0));
  const late = sampler.tick(120_000);
  assert.equal(late.discontinuity, 'late-pose');
  assert.equal(late.gyroscopeDps, null);
  approximately(late.gravityTiltDeg.pitch, 9);
  vector(sampler.tick(140_000).gyroscopeDps, [0, 0, 0]);

  const easing = { ...to(lumbar(1, 0), 20_000, 40_000), curve: 'ease-out' };
  approximately(poseAt(easing, 40_000).lumbar.pitch, 0.875);
  assert.equal(poseAt(easing, 60_000), easing.to);
  console.log('Virtual IMU checks passed: signed/combined gravity, physical and firmware rates, fixed chest mount, elapsed time, reversal, shortest arc, gap and late-input handling.');
} finally {
  await server.close();
}
