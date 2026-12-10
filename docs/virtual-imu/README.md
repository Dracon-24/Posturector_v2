# Phase 4 virtual IMU contract

Pose Studio streams simulated belt readings from the mannequin and displays the current gravity vector, physical angular rate, mapped belt tilt and measured sampling rate. **Download trace** saves the last 12 seconds available in the browser. The exported trace includes the physical gyro and the firmware input channels.

## Pose and coordinate frame

- The glTF model is Y-up and faces +Z. In the neutral pose, the belt sensor local X, Y and Z axes align with glTF +X, +Y and +Z. The named sensor mount follows the lumbar joint. The rig’s pelvis and lumbar pivots affect it. The chest pivot and camera are outside the mount's ancestry.
- The renderer and sampler evaluate the same timestamped sequence of bounded joint transitions and use the same joint limits and rotation composition. Pointer and slider changes use a 20 ms blend, and the reset retains the 320 ms easing. Releasing a pivot holds the pose reached at the release timestamp.
- The worker receives the mount’s rest transforms from the same GLB used for rendering. It reconstructs the joint chain locally. It uses a 10 ms input buffer so ordinary thread delivery can settle before sampling a pose at its timestamp.
- The profile `gravity-and-rotation-v1` models orientation-dependent gravity and rotation. The accelerometer reports sensor-frame components in **g**, with world +Y projected into the mount frame. Held upright is approximately `[0, 1, 0]`. Linear acceleration, noise, bias, mounting slip, hardware quantization, and saturation are outside this profile.

## Sampling boundary

A dedicated worker targets one sample per **20 ms**. It uses a monotonic clock translated to the page's time origin. `timestampUs` records the actual sample clock in microseconds since that origin, after the 10 ms input buffer. The worker schedules deadlines independently of animation frames and records actual delivery intervals. The measured rate uses recent emitted samples and elapsed time.

| Field | Meaning |
| --- | --- |
| `sequence`, `skippedTicks` | Increasing sample opportunity counter. A delayed worker skips missed opportunities and never backfills them. Holes equal the reported skipped ticks. |
| `accelerationG` | Three-axis gravity projection in g. |
| `gyroscopeDps` | Physical sensor-frame angular rate in °/s from the shortest relative quaternion rotation over the measured interval. |
| `firmwareGyroscopeDps` | Decoded input channels for the pinned firmware. X is the signed gravity-mapped pitch rate, Y is negative signed roll rate and Z passes through the physical Z rate. |
| `gravityTiltDeg` | Engineering preview of the firmware’s gravity-only pitch and roll mapping, with forward and anatomical right positive. |
| `discontinuity` | Stream start, clock gap or late pose input. Gyro fields are null when the rate interval lacks continuous pose evidence. |
| `actualRateHz` | Observed samples per second over a trailing window of approximately two seconds. |

The pinned firmware integrates gyro X for pitch and negative gyro Y for roll. In the neutral modeled mount, physical lateral tilt rotates about sensor Z. The adapter uses finite differences of the same gravity-mapped tilt coordinates the firmware consumes, while the physical rotation vector stays available in the trace. This approximation is explicit at the decoded source boundary. The Phase 5 controller consumes this stream with firmware priming and gap recovery. [Pinned firmware acquisition and filter](../../firmware/posture_belt/posture_belt.ino#L224-L232) · [Browser controller](../browser-controller/README.md)

## Verification

The deterministic checks loaded the actual visible GLB and verified neutral gravity, signed pitch and roll, diagonal gravity by independent rotation geometry, physical rates, firmware channels, reversal, a held pose, shortest-arc handling, missed slots and late inputs. They also check that chest-only movement does not change the mount.

| Production browser check | Samples captured | Measured Hz | Samples during 175 ms page stall |
| --- | ---: | ---: | ---: |
| Desktop Chrome | 159 | 49.9 | 8 |
| WebKit 27.2 | 137 | 50.0 | 9 |
| Android Chrome emulation on the Mac | 165 | 49.9 | 9 |

All three traces verified continuous direction changes, recovery to upright, gyro returning to zero at rest, and stable belt readings during chest or camera changes. No missed ticks occurred in these captures. The deterministic clock test separately injects missed intervals and verifies null rates across them. Android touch was reviewed in Chrome emulation.

The [desktop Chrome motion trace](chrome-motion-trace.json) records 3.16 seconds from actual browser interaction. It includes the capture windows. The held forward-right pose read approximately +3.34° pitch and +2.07° roll. The held backward-left pose read approximately −1.72° pitch and −2.31° roll.

### Reproduce

From `web/`, run `npm run test:imu` for the deterministic checks. Run `npm run dev -- --port 4173`, then run `npm run test:imu-browser` in another terminal. Set `POSE_STUDIO_ENGINE=webkit` or `POSE_STUDIO_ENGINE=touch` for the other targets. Set `POSE_STUDIO_ARTIFACTS` to capture screenshots and a raw motion trace.
