# Phase 5 belt controller and verification

The virtual lumbar IMU drives the portable `esp32-adaptive-v1` controller in a dedicated browser worker. The worker receives decoded acceleration in g, firmware-mapped angular rates in degrees per second, and an explicit monotonic clock in microseconds. The UI shows the measured calibration baseline, filtered body angles, deviation and per-axis thresholds. The independent repository is based on source revision `68b510d66021c40497d4d0e4a59164f5825bcb84`. The current checksums include the revised Demo tuning and corresponding reference checkpoints. [Firmware source checksums](../web-baseline/reference/firmware.sha256)

## Firmware boundary

- `web/core/build.mjs` verifies the pinned source hashes and applies the platform substitutions in a temporary directory. The portable entry points accept decoded measurements, missing-input and clock information, and lifecycle commands. The original Arduino firmware and headers remain the reference implementation in both repositories. [Core build](../../web/core/build.mjs) · [C++ entry points](../../web/core/bridge.cpp)
- The generated module replaces the register reads, wireless and USB transport, and GPIO access. It uses the original lumbar mount, complementary filter with α = 0.98, 30-second calibration and gyro bias estimation, thresholds of 4° + 2 × standard deviation plus adaptation, 2-second stability window, and 3-second persistence. Production is the initial mode. The user can select Demo between runs. [Firmware state and processing](../../firmware/posture_belt/posture_belt.ino)
- The Phase 4 raw trace retains physical and firmware-mapped gyro readings. The controller input clamps the firmware-mapped gyro to the decoded signed-16-bit hardware range at ±250°/s. A discontinuity with unavailable angular rate reaches the controller as a gap. The first complete measurement primes the firmware filter. [Virtual IMU contract](../virtual-imu/README.md) · [Worker adapter](../../web/src/beltController.ts)
- Firmware output includes feedback, per-axis observation start and recovery, overall correction, and censoring. An overall correction requires both axes within threshold. The lower-back pivot reflects the firmware duty, which starts with 200 ms on and 100 ms off. The written feedback status is available throughout the observation. Reduced motion uses a steady belt indicator. [Monitoring display](../../web/src/MonitoringPanel.tsx)
- Freshness uses the firmware's 150 ms sample timeout, 1 s prolonged recovery boundary and 2.5 s host lease. The browser checks the last accepted timestamp independently to remove stale feedback from the display during a worker stall. A hidden page requests firmware STOP. On wake, the worker processes the elapsed sample clock before renewing the lease. Explicit stop or firmware disarm finalizes the in-memory run once. The JSON download retains its calibration, counters and original firmware events. [Phase 6 SQLite and History](../web-sessions/README.md)

## Native and browser parity

The native reference receives signed MPU register counts through the existing Phase 1 shim. Chrome and WebKit load the exact production WebAssembly module in browser workers. Both use the same fixture clock and command sequence. The browser fixture divides register counts by the hardware conversion factors before passing decoded readings to the module. Every frame is compared in order, including command acknowledgements, telemetry, events and adaptive diagnostics.

| Scenario | Matched frames per browser | Verified behavior |
| --- | ---: | --- |
| Stationary | 1,681 | 30,000 ms calibration, 1,501 samples, zero measured baseline, no feedback |
| Signed leans | 3,527 | Forward, backward, right and left feedback in sequence, four completed corrections |
| Combined recovery | 2,284 | Pitch recovers first, roll recovery coincides with overall correction, both 200/100 ms cycles match |
| Missing data | 2,306 | 400 ms gap recovers monitoring, 1,240 ms gap ends monitoring, active observations are censored |
| Explicit stop | 1,921 | DEMO observation censors at the exact stop timestamp and commanded duty goes to zero |
| Worker suspension | 1,920 | A 3.1 s clock jump expires the host lease with one overall censor event and a zero-duty ready state |
| Nonzero gyro | 1,921 | Signed nonzero input on all three gyro channels through the original complementary filter |
| **Total** | **15,560** | **Passed in desktop Chrome and Playwright WebKit** |

State, timestamps, durations, event order and IDs, correction response times, counts and PWM match exactly. Maximum permitted differences are 0.0002° for serialized angle, deviation and threshold fields, 0.000002 for serialized adaptive axis diagnostics, and 0.011 Hz for the two-decimal sampling-rate field. The pinned adaptive verifier passed all 3,608 checkpoints with zero failures in native and WebAssembly. [Reference runner and tolerances](../web-baseline/reference/run.mjs)

## Integrated browser review

| Target | Result |
| --- | --- |
| Desktop Chrome on the reference Mac | Production 30-second calibration, two-axis recovery, PWM, explicit stop, Demo, background stop and 3.1 s worker stall passed. The worker stall left one censored observation and allowed a fresh explicit start after recovery. |
| Desktop Safari 27.2 on the reference Mac | Manual production check passed from stationary calibration through combined lean, partial recovery, full recovery and explicit stop. The completed run was available to download. Playwright WebKit separately passed the automated monitoring and background check. |
| Android Chrome emulation on the reference Mac | Automated calibration, monitoring, reduced-motion layout, two-axis recovery and background stop passed. Physical Android touch and performance remain for the device review. |

The worker stall was induced in Chrome by a test-only worker listener. Background stop was checked using a test visibility transition. The sleep-like clock discontinuity was replayed in the fixture. Physical laptop sleep and wake remain for release verification. [Browser lifecycle test](../../web/tests/controller-browser.mjs)

## Reproduce

From `web/`, use the bundled module for the normal app build. Rebuild it with `npm run build:core` with `em++` on PATH or with `EMXX` set to its path. SHA-256 for the tuned `belt-core.wasm` is `17f94f21de88df99f5b31b398173922d127554e4cab503ff94eef0d5af746ac3`.

```sh
npm ci
npm run build
npm run test:controller-parity
POSE_STUDIO_ENGINE=webkit npm run test:controller-parity
npm run preview -- --port 4173
```

In a second terminal, run the production UI in each configuration. `POSE_STUDIO_ARTIFACTS` writes a screenshot and downloadable run evidence for each configuration.

```sh
npm run test:controller-browser
POSE_STUDIO_ENGINE=webkit npm run test:controller-browser
POSE_STUDIO_ENGINE=touch npm run test:controller-browser
```
