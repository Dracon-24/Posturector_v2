# Posturector web implementation

This independent web project is derived from the [pinned PJT-I source snapshot](SOURCE_SNAPSHOT.md). The application uses a seated model to drive a virtual lumbar IMU. The browser runs the portable belt controller, and a local Express API persists approved web sessions in SQLite. See [startup](README.md) and the [web user guide](web/README.md).

## Runtime boundaries

- Three.js renders the shared rig and evaluates joint controls. The virtual sensor uses the same timed joint motion and GLB mount to sample gravity and rotation at a target 50 Hz. Camera and chest-only changes do not change the belt readings.
- The IMU worker calls the checked-in WebAssembly module for complementary filtering, upright calibration, axis-wise deviation, stability and persistence, adaptive thresholds, and correction events. It records gaps when readings are unavailable. The [virtual IMU contract](docs/virtual-imu/README.md) and [controller build](docs/browser-controller/README.md) define the timing, units, and coordinate frame.
- The session worker gets recording batches over a message port. After a run ends, the user can approve saving or decline with a 10-second undo window. Approved evidence can retry through the IndexedDB outbox. Express validates the recording and persists it under `virtual_sessions`, with a pending-file spool and idempotent saves. [Storage and analytics](docs/web-sessions/README.md).
- The app plays three scripted 30-minute posture profiles in Demo mode and ships pre-saved Production and Demo results for all three. Those six bundled recordings live outside SQLite History. Session and History use the same analytics for saved virtual runs, with recording gaps kept unclassified.

## Scope

The mobile app, ESP32 connectivity tools, and earlier standalone evaluations belong to the original project. The remaining C++ source and native/browser fixtures are for rebuilding and verifying this web controller. Shared types and analytics retain their origin names to keep the recorded evidence format compatible.

The [verification guide](docs/web-release/README.md) lists the web build, browser, and API checks.

## Hosting

Local development uses the loopback API and Vite proxy. Hosted mode serves the Vite build and virtual-session API from one origin, with a shared login and an explicit persistent data path. See [deployment settings](README.md#host-the-full-application).

The public Render build stores session reports in each visitor’s browser and does not mount the shared virtual-session API.
