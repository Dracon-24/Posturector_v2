# Web extension baseline

This Phase 1 package records the default ESP32 workflow at source commit `68b510d66021c40497d4d0e4a59164f5825bcb84`. The [source snapshot](../../SOURCE_SNAPSHOT.md) and its file inventory identify the original tree. The [browser matrix](browser-matrix.md) records the approved desktop and touch targets.

## Controller and stack

Use React and TypeScript for the web UI and Three.js for the GLB-based figure. Build the portable C++ processing with Emscripten and run it in a dedicated browser worker. The worker owns sensor time and processing state. The UI supplies pose and lifecycle inputs and consumes display updates. Express and SQLite continue to own recording and analytics persistence through a transport adapter. Sample, event and adaptive evidence stay distinct. Preserve monotonic device time and a separate wall clock for the saved session.

The hardware boundary is sharper than the current sketch structure suggests. `AdaptiveController.h`, `LumbarFrame.h`, `SensorRecovery.h` and `AdaptiveVerification.h` already build without board I/O. Orientation, calibration, command handling, stability, feedback and gap handling currently live inside `posture_belt.ino`. The spike substitutes Arduino, Wire, clock, GPIO and belt transport interfaces while compiling the actual sketch body. The project can later extract a decoded-sample entry point and typed command/event interfaces behind the same state machine. Parity for that extraction should compare every frame and event against these fixtures before replacing the boundary in the application.

Suggested ownership split within the worker is sample clock and sensor adapter, controller, and emitted status/feedback/event frames. The production controller does not wait for Express. The renderer is independent of the processing clock, so frame rate fluctuations should not change elapsed-time decisions. See the [Three.js documentation](https://threejs.org/docs/) and [Emscripten WebAssembly documentation](https://emscripten.org/docs/compiling/WebAssembly.html).

## Reproduce the reference fixtures

Run from the repository root with Node.js and a C++17 compiler.

```sh
node docs/web-baseline/reference/run.mjs
EMXX=/path/to/emsdk/upstream/emscripten/em++ node docs/web-baseline/reference/run.mjs
```

The WebAssembly check uses Emscripten 4.0.23 and a Node.js worker. Builds go into a new temporary directory. The runner verifies the firmware hashes against [firmware.sha256](reference/firmware.sha256), replaces six platform include lines in a temporary copy only and provides simulated signed MPU register counts, I²C presence, monotonic clocks, logical commands and output capture. It passes the same generated rows to native and WASM builds. The clock advances by 20,000 µs. Each pose segment yields a deterministic gravity-only vector with zero gyro for the held poses. The step changes deliberately exercise the complementary filter. Missing segments inject a read failure and preserve the clock and heartbeat. Chapter fixtures cover stationary calibration, four signed leans, partial then complete combined-axis recovery, recoverable and prolonged missing data, and explicit stop while feedback is active in DEMO.

[scenarios.json](reference/scenarios.json) is the input contract. [expected.json](reference/expected.json) records the native output fixture, including all non-ack posture events, readiness, recovery and final status. The runner checks independent expectations for state, counters, time and order before comparing the golden fixture. With EMXX it compares all emitted JSON frames, including ACK, sample, event and adaptive frames. Timestamp, identity, state, event order and discrete results must match exactly. Numeric tolerance up to 0.011 applies only to serialized angle, threshold, adaptive or sampling-rate fields. This spike establishes software parity under fixture inputs. ESP32 timing, physical movement, sensor noise, and browser graphics require checks on their respective platforms.

Run `npm run test:controller-parity` from `web/` to compare the shipped module in a browser against the native fixture. See the [browser controller guide](../browser-controller/README.md) for the integrated checks.
