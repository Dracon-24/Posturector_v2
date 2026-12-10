# Phase 6 web sessions and History

The independent web application has four destinations. Monitor keeps the seated mannequin, calibration, controls, measurements, and belt feedback visible. Adaptive controller and Belt system display live firmware diagnostics. Session includes overview, posture, corrections, adaptive, stability, and technical panels. History shows individual sessions and local-calendar weekly and daily results. Settings shows virtual input, browser preferences, and backend availability.

## Recording and storage

1. The existing firmware controller acknowledges Start and the IMU worker assigns a session ID. It captures fresh monitoring samples, adaptive snapshots, and firmware events in their emitted order. The worker flushes the remaining frames, including censoring when an observation is interrupted, before sending the final timestamp, sequence, and reason. The monitor and its worker stay mounted during navigation. [Controller recording boundary](../../web/src/beltController.ts)
2. A separate worker receives batches through a `MessagePort`. Once the user approves a completed session, it writes the upload to IndexedDB before attempting HTTP. Declining keeps a draft in the open tab for ten seconds so Undo can reopen the prompt. Approved sessions survive a page reload once queued. A request retry sends the same ID and payload. If IndexedDB is unavailable, the queue can still send from memory and exposes a retention message during an outage. [Browser outbox](../../web/src/sessionWorker.ts)
3. Express validates the original firmware frame shape, boot ID, times, sequence, calibrated mounting and mode before creating the session record. Stale samples and duplicate or out-of-order frames cannot enter accepted evidence. The first and final timestamps and terminal sequence preserve gaps at the start and end of a run. [Virtual session routes](../../backend/src/hardware/virtualRoutes.ts)
4. SQLite uses the hardware recording schema in `virtual_sessions`. This web backend serves virtual sessions only. The record contains the virtual IMU model, firmware revision, calibration, samples, adaptive frames, and event evidence. An atomic file spool lets a received save retry after a database failure or server restart. Identical evidence returns the original session ID. Changed evidence under that ID returns HTTP 409. [Shared finalizer](../../backend/src/hardware/recording.ts) · [SQLite writer](../../backend/src/hardware/recordingStore.ts)

## Analytics

Session and History reuse `analyzeHardwareSession`, `hardwareTrend`, and the local-calendar history grouping from the hardware app. Consistency uses observed good time over observed monitoring time. A missing sequence or a gap above 100 ms contributes unclassified time. Charts split sample traces at such gaps. Correction times and direction coverage come from the saved firmware events. Sample rates use the first and last accepted timestamps and the accepted sample count. Weekly and daily summaries aggregate the latest 100 records. [Hardware analytics](../../ui/hardwareAnalytics.ts) · [History grouping](../../ui/historyGrouping.ts)

## Run locally

Use the independent repository. Start the isolated Express backend from `backend/`.

```sh
npm ci
npm run build
npm run start:web
```

Start the web app from `web/` in another terminal.

```sh
npm ci
npm run dev -- --port 4173
```

Vite forwards the virtual API to `127.0.0.1:4300`. The launcher stores data under `backend/web-data/` by default. `PJT_I_WEB_DATA` and `PJT_I_WEB_PORT` select an isolated data directory and port. Set `PJT_I_WEB_BACKEND_URL` on Vite if the backend port changes.

## Verification

The session browser test uses a temporary SQLite database, a production web build, and a temporary relay. It completes 30-second calibration, navigates through all four destinations during monitoring, stops the backend, and verifies combined-axis feedback and correction while offline. It then stops monitoring, reloads the page while the save is pending, and restarts the backend. The relay delays and loses the first acknowledgement after SQLite commits. The retry supplies the same ID and body. After a second backend restart the test checks one identical record, opens it from History, and compares the displayed counts and correction time to firmware evidence. The test also opens the posture, correction, adaptive, stability, and technical panels. [Browser verification](../../web/tests/session-browser.mjs)

The backend check rejects stale, out-of-order, cross-boot, and invalid terminal sequence evidence. It verifies gaps, exact retry handling, conflicts, and spool replay after an induced SQLite write failure. [Backend verification](../../backend/test/virtualSessions.test.cjs)

| Target | Result |
| --- | --- |
| Desktop Chrome | Full session and restart check passed, including a 380 ms simulated worker interruption. SQLite retained the sequence gap and Session reported it as unclassified time. |
| Playwright WebKit | Full session and restart check passed. |
| Installed Safari 27.2 | Opened the verified run from weekly History in an isolated database, confirmed its summary, and rendered saved posture charts. |
| Android Chrome emulation | Full session and restart check passed at the emulated phone layout. |

The Chrome run recorded 307 accepted samples, one feedback event, and one completed correction. The saved overall response was 0.3213 s and the UI displayed 0.32 s. Both controller parity engines still match all 15,560 firmware frames per engine.

After building `backend/` and `web/`, run from `web/`.

```sh
npm run test:session-browser
POSE_STUDIO_ENGINE=webkit npm run test:session-browser
POSE_STUDIO_ENGINE=touch npm run test:session-browser
```

From `backend/`, run the API and hardware compatibility checks.

```sh
npm test
```

The outbox protects finalized runs. An abrupt tab or process close before finalization can discard the active run. Physical Android and laptop sleep checks remain in the release review.
