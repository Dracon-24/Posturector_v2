# Phase 7 web release handover

This release uses the independent `posture-belt-web` repository. The original firmware reference is `68b510d66021c40497d4d0e4a59164f5825bcb84`. The exact web implementation tested here is `aefec62fa2a10eb159cc38c9e72e0087ec5f4ab8`. The local release tag is `web-phase-7`.


## Start the web app

The reference build uses Node.js 26.9.0 and npm 11.19.1. The existing WebAssembly module is included. Express listens on loopback port 4300 and stores web sessions under `backend/web-data/`.

In one terminal at the repository root, start the backend.

```sh
cd backend
npm ci
npm run build
npm run start:web
```

In a second terminal at the repository root, start the app.

```sh
cd web
npm ci
npm run dev -- --port 4173
```

Open [the local app](http://localhost:4173/). To serve the production build, run `npm run build` then `npm run preview -- --port 4173` from `web/`. The backend must be running to save or reopen sessions. During an outage the browser retains completed uploads in its outbox.

## Walkthrough script

1. In **Monitor**, use the default Three-quarter view. Drag the lower-back handle slowly down and sideways, reverse before releasing, and confirm the pose stays where you release it. Switch between Front and Side to see the same pose. Drag is also available with touch. The angle sliders and keyboard controls adjust the same joints.
2. Select **Reset pose** and hold upright for **Calibrate** to finish. Choose **Start monitoring** in Production mode.
3. Use the lower-back **Pitch** control to briefly cross the threshold and return to neutral. The feedback counter stays at zero.
4. Set the lower-back **Pitch** and **Roll** sliders toward Forward and Right until both axes exceed their thresholds. Hold the pose until the belt signals. Bring Pitch back to zero while Roll remains outside its threshold. Feedback stays active. Bring Roll back to zero to complete the overall correction.
5. Select **Stop monitoring**, choose **Yes, save**, and wait for **Session saved**. Open **History**, switch between daily and weekly summaries, then open the session. Compare the overview counters and response time with the Corrections timeline. Posture shows the signed angles and both thresholds. Technical includes the measured calibration and a download of the saved evidence.

## Acceptance checks

| Step | Verified evidence |
| --- | --- |
| 7.1 3D interaction | All nine named poses in three views. The chair contact, belt alignment, and head-through-thigh crop were inspected. The browser checks verified pose retention, reversals, keyboard and slider controls, and camera-invariant IMU readings. The 320, 393 and 768 px layouts kept all three handles in the usable viewport. |
| 7.2 End-to-end session | Real 30-second calibration and a brief lean with zero feedback, followed by a sustained two-axis lean and sequential recovery. The session saved once and reopened after restart with matching samples, events, counters and correction timing. |
| 7.3 Boundaries | Oscillating calibration was rejected with output zero. Reset allowed a fresh upright calibration. Mode remained locked during monitoring and switched while stopped. A repeated STOP created one finalized run and one row for that session. An interrupted observation was censored. Short gaps remained unclassified and a 3.1 s simulated worker stall stopped monitoring. The queue retained an offline run across reload, preserved the payload after a lost acknowledgement, and reopened the same SQLite record after restart. [Controller checks](../../web/tests/controller-browser.mjs) · [Session checks](../../web/tests/session-browser.mjs) |
| 7.4 Build parity | Fresh web and backend lockfile installs produced both builds from an isolated snapshot. Vite uses the web TypeScript configuration for shared source modules. Chrome and Playwright WebKit each matched 15,560 native control frames and all 3,608 adaptive checkpoints. Both the shipped module and the production output had SHA-256 `250809779c0da0322be35acd6441bd08d2c435549b144f417066c58e5b42dbf2`. The raw replay and the walkthrough use these same controller bytes and calibrated lumbar mapping. [Parity report](../browser-controller/README.md) · [Vite TypeScript configuration](https://v8.vite.dev/config/shared-options#tsconfig) |

## Browser and device scope

The reference computer is an Apple M4 Mac running macOS 27.2.1. The production app passed automated interaction, IMU, and session checks in desktop Chrome 158, Playwright WebKit, and Android Chrome emulation. In installed Safari 27.2, the interrupted run resumed with roll outside threshold after pitch recovered. Returning roll to neutral completed the correction. The run saved and reopened from History with matching counts, response time, and a chart and timeline that showed the censored observation.

Physical Android touch performance and actual laptop sleep and wake remain open. The automated release checks used Android emulation and an induced worker stall. The project owner retains visual sign-off and any subsequent design changes.

The local performance profile measured about **60 fps** and a **16.7 ms p95 frame interval** over a 2.2-second continuous drag on desktop Chrome and the emulated Pixel 7 layout. Chrome restored the WebGL context with the pose retained. The emulation measured the Mac at a phone viewport.

The virtual IMU models gravity and belt rotation. It omits translational acceleration, mounting slip, and physical sensor noise. An abrupt tab or browser close before finalization can discard the active run. An outbox entry survives reload once the finalized run is queued.

## Reproduce the checks

From `web/`, run the visual, signal and controller checks with the app and backend running. Use `POSE_STUDIO_URL` to select a production preview at a different local URL. The controller boundary test adds completed runs to the configured backend. Use a disposable data directory for that check.

```sh
npm run test:release-poses
npm run test:interaction
npm run test:imu
npm run test:imu-browser
npm run test:performance
npm run test:controller-parity
POSE_STUDIO_ENGINE=webkit npm run test:controller-parity
POSE_STUDIO_BOUNDARIES=1 npm run test:controller-browser
```

Build `backend/` and `web/` before running the isolated session tests from `web/`. Each session test starts a disposable backend and SQLite database. Set an artifact directory to reproduce the browser video and evidence exports.

```sh
npm run test:session-browser
POSE_STUDIO_ENGINE=webkit npm run test:session-browser
POSE_STUDIO_ENGINE=touch npm run test:session-browser
POSE_STUDIO_RECORD=1 POSE_STUDIO_ARTIFACTS=/tmp/posture-walkthrough npm run test:session-browser
```

## Where to edit

| Area | Entry point |
| --- | --- |
| Editable mannequin and GLB export | [Blender master, build commands and rig checks](../../assets/seated-mannequin/README.md) |
| 3D input and layout | [Monitor and navigation](../../web/src/App.tsx) · [Angles and limits](../../web/src/pose.ts) · [Scene and camera](../../web/src/studioScene.ts) |
| Sensor and firmware boundary | [Virtual IMU contract](../virtual-imu/README.md) · [Controller build and trace replay](../browser-controller/README.md) |
| Session persistence and analysis | [SQLite and browser outbox](../web-sessions/README.md) · [Saved-session dashboard](../../web/src/SessionReport.tsx) |
