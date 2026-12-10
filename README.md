# Posturector

Posturector is a web app for demonstrating posture monitoring through a virtual lumbar IMU. Drag the seated 3D mannequin's pivots to generate sensor readings. The belt's controller runs in a browser worker through WebAssembly. The app shows live posture decisions, records completed runs with your approval, and displays session reports and daily or weekly history.

## Run locally

Use Node.js 26 and npm. Open two terminals at the repository root.

Start Express and SQLite in the first terminal.

```sh
cd backend
npm ci
npm run build
npm run start:web
```

Start the React app in the second terminal.

```sh
cd web
npm ci
npm run dev -- --port 4173
```

Open [Posturector at localhost:4173](http://localhost:4173/). Select **Demo Sessions** to play a profile or open one of the six bundled reports. For a manual run, calibrate the upright pose, start monitoring, then adjust the lower-back pivot. Select **Stop monitoring** and approve the save to see the session in History.

The backend listens on loopback port 4300 and creates its SQLite file and spool under `backend/web-data/`. Set `PJT_I_WEB_DATA` and `PJT_I_WEB_PORT` to use a separate data directory or port. If you change the port, point Vite at it with `PJT_I_WEB_BACKEND_URL`. To run a built preview, use `npm run build` and `npm run preview -- --port 4173` from `web/`.

## Layout and checks

- `web/` contains the React and Three.js app, workers, browser tests, and demo assets. See the [web guide](web/README.md).
- `backend/` serves the virtual-session API and writes SQLite. Run `npm test` from that directory.
- `assets/seated-mannequin/` contains the runtime GLB and editable Blender source.
- `firmware/posture_belt/` contains the C++ reference used by the WebAssembly build and parity tests. The checked-in WebAssembly runs with a standard web build. Rebuilding it requires Emscripten.

From `web/`, run `npm run test:imu` for signal checks. After building both packages, run `npm run test:session-browser` for the saved-session flow or set `POSE_STUDIO_HISTORY=1` for archived reports and History. The [verification guide](docs/web-release/README.md) lists the browser, controller, and replay checks.
