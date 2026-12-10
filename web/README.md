# Posturector

The seated A1 mannequin drives the virtual IMU and the belt controller compiled to WebAssembly. Its fine spine guide follows the torso as the pose changes. See the [repository startup guide](../README.md) to run the local session backend. Run these frontend commands from this directory.

```sh
npm ci
npm run dev -- --port 4173
```

Open the Local URL printed by Vite. The production build runs TypeScript checks and emits a static site with the rigged GLB bundled into the output.

```sh
npm run build
npm run preview -- --port 4173
```

## Interaction

- Select a pivot on the model or in Joint controls. The three-quarter view maps sideways drag to lateral tilt and vertical drag to forward/backward bend. Front isolates tilt and Side isolates bend. Arrow keys on a pivot follow the view’s directions.
- Pivot dragging and the angle sliders share continuous joint values. Pointer release or cancellation holds the current pose. Reversing at a joint limit responds immediately. Camera switches preserve every joint setting.
- Reset pose interpolates back to neutral. The browser’s reduced-motion preference uses an immediate reset. The rig uses the Phase 2 angle limits and exported wrist targets so the hands follow seated poses.

The [seated model and rig contract](../assets/seated-mannequin/README.md) supply the geometry, joint hierarchy and verified coordinate conventions. The browser renders on pose transitions, camera changes, resize and graphics recovery. The Virtual IMU panel shows independent worker samples, and **Download trace** saves recent raw readings. [Phase 4 coordinate contract, browser checks and captured trace](../docs/virtual-imu/README.md)

## Monitoring

Monitor starts on **Summary**, with pitch, roll, limits, and adaptive offsets. Switch to **Posture**, **Adaptive**, or **IMU** using the tabs, the arrow keys on the tab strip, or a horizontal swipe over the readings on a touch screen. The figure, sliders, and current pose stay in place. On narrow screens, the dashboard sits above the figure. Monitor, Session, History, and Settings use the full available window width. Live controller and storage details are available in **Settings**.

1. Keep the figure upright and select **Calibrate**. Hold that pose for 30 seconds.
2. Select **Start monitoring**, then drag the lower-back pivot or use its sliders. Hold a lean to see feedback at the belt. On a combined lean, return both axes within threshold to complete the correction.
3. Select **Stop monitoring**. Choose **Yes, save** to save the run to History. If the backend is unavailable, the approved session queues in the browser. Choose **No** to skip saving or select **Undo** within 10 seconds to reopen the prompt. Unapproved session evidence is held in the open tab. Use **Download last run** for calibration, counts, and firmware events.

### Demo Sessions

Open **Demo Sessions** beside the camera controls in Monitor. Choose **Fit · Low deviation**, **Moderate deviation**, or **Frequent deviation**. Select **Play demo** to watch the 30-minute trace on the figure and live dashboard. To open a bundled report, choose **Production** or **Demo** under **Saved report mode** and select **Open saved demo**. The report can switch to the other version of the same profile. Playback speed controls are **1×**, **2×**, **5×**, **10×**, and **30×**. When a demo completes or stops, the prompt covers the portion already played.

Demo playback runs its own neutral calibration and uses the firmware’s Demo mode at 50 samples per simulated second. The information button beside Mode compares the adaptive timing and adjustment rates. Speed changes affect wall-clock playback only. A complete run takes about one minute at 30× and contains 30 simulated minutes. Playback sessions are labelled by profile and controller mode in History and Session. Their timeline ends when playback finishes or stops, with simulated seconds measured back from that time. Keep the page visible while playing. Hiding the tab ends playback and asks whether to save. The six bundled reports live in `public/demo-sessions/`, separate from History.

In a session report, **Posture** shows the measured angles. **Adaptive** shows the calibrated limits, effective limits, and the controller’s evidence. Demo tuning uses a 0.21 activation level, allows up to 3.5° of change per minute, and caps the temporary increase at 0.55° above the calibrated limit. Demo keeps the existing stability, severe-deviation, and deterioration checks. Existing recordings retain their original activation level in the report. The Production version of the Moderate report stays at 4° on both axes because its smoothed evidence stays below the 0.30 activation level.

Session chart timelines and charted durations use minutes. Hover or tap a timeline to inspect the recorded time and values. With the chart focused, use the arrow keys, Home, or End to inspect the timeline. Hover over a History bar to see its date or time and series values.

The updated Demo reports use the same pose traces as the Production reports. The largest recorded limits are 4.17° in Fit, 4.46° in Moderate, and 4.49° in Frequent. Frequent peaks at 4.45° for pitch and 4.49° for roll and still records 26 feedback events.

**Weekly** charts group observations by day. **Daily** charts compare individual runs and show recorded monitoring time by time of day. Both show consistency, time within and outside the limits, feedback and corrections, response time, and feedback direction. The **Controller mode** filter applies to the list, totals, and charts across all History views.

Use **Delete** on a session row, **Delete this day** in Daily, **Delete this week** in Weekly, or **Clear history** to remove saved web sessions. Each action asks for confirmation before deleting records from SQLite. Day and week use the browser’s local dates and each session’s start time. Bundled demo reports remain available through Demo Sessions.

[Phase 5 controller, parity report and browser checks](../docs/browser-controller/README.md)

[Phase 6 backend startup, session analytics and recovery checks](../docs/web-sessions/README.md)

[Web verification and walkthrough steps](../docs/web-release/README.md)

## Verification

With Vite running on port 4173, run:

```sh
npm run test:interaction
npm run test:performance
POSE_STUDIO_REPLAY=1 npm run test:session-browser
POSE_STUDIO_HISTORY=1 npm run test:session-browser
PLAYWRIGHT_BROWSERS_PATH=0 npx playwright install webkit
PLAYWRIGHT_BROWSERS_PATH=0 POSE_STUDIO_ENGINE=webkit npm run test:interaction
```

Set `POSE_STUDIO_URL` to exercise a different local URL or a production preview, or set `POSE_STUDIO_ARTIFACTS` to save test screenshots.

To regenerate the pre-saved Demo reports, run the full replay check with `POSE_STUDIO_DEMO_EXPORT` set to an output directory, then copy the three verified gzip archives into `public/demo-sessions/demo/`. The original Production recordings live in `public/demo-sessions/`.

The interaction checks cover all three views, intermediate mouse movement, direction reversal at and below the limits, retained pose on release, camera isolation, click and keyboard sliders, and reset. The Android Chrome emulation additionally sends touch input through Chromium and checks combined-axis movement, reversal, cancellation, and retained scroll position.

Desktop Chrome and automated WebKit passed on the reference Mac. The installed Safari also rendered the 3D scene, switched cameras and displayed updated joint angles in a manual check. Android Chrome touch passed in emulation. The Phase 3 review uses Android emulation as agreed. Physical phone performance is still unmeasured.


### Phase 3 reference Mac profile

The production build was measured on Apple M4 Metal with installed desktop Chrome. Each 2.2-second drag profile rendered 131 frames at about 60 fps, with a 16.7 ms p95 frame interval. The p95 event-to-WebGL-submission interval was 17.8 ms over 12 isolated adjustments. That interval excludes display presentation. WebGL context recovery retained the selected pose.

The original Phase 3 GLB was 814,944 bytes. The current sculpted A1 model is about 4.0 MB and embeds eight 256 × 256 color and normal maps. The app limits canvas rendering to 1.65× CSS resolution. In the Phase 3 profile, localhost page-to-ready time was about 0.63 s at the desktop layout and 0.44 s at the emulated Android layout on the same Mac. The emulated frame result characterizes the Mac at the phone layout.
