# Browser review matrix

Confirmed by the project owner on 4 December 2026. Use this Mac with a mouse as the reference for desktop performance. Use Android Chrome for real touch review.

| Review slot | Initial target | Scope |
| --- | --- | --- |
| Desktop performance | This Mac, Chrome stable, mouse. Installed snapshot Chrome 158.0.8127.37 on macOS 27.2.1. | Frame pacing and input latency in 3D, worker sampling rate under drag, calibration through saved session. |
| Desktop compatibility | The same Mac, Safari stable, mouse. Installed snapshot Safari 27.2. | WebGL and worker startup, drag/camera behavior, keyboard control, recording and History. |
| Touch compatibility | Physical Android device, Chrome stable, touchscreen. Model and OS are recorded at the review. | Touch dragging and scrolling, pivot selection and cancellation, portrait layout, readable close-up, successful session save. |

Capture browser and OS builds, device model, GPU, viewport CSS dimensions, device pixel ratio and AC/battery state at each review. Compare repeated runs using the same asset version and scripted pose sequence. The proposed targets from the plan are 60 FPS on the reference Mac and at least 30 FPS on the touch device during a sustained drag. Report frame times and achieved sensor rate separately. Treat WebAssembly in a Node worker as a build check. Browser, graphics, touch and performance checks start when a real 3D build is available.

Reference documentation for [Chrome releases](https://chromiumdash.appspot.com/releases?platform=Mac) and [Safari updates](https://support.apple.com/en-us/102665).
