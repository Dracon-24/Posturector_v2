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

## Host the full application

Railway and Render can build the root `Dockerfile` from GitHub. Deploy one replica and mount persistent storage, for example at `/data`. Set these service variables:

- `PJT_I_WEB_DATA=/data` (use your actual volume mount path)
- `POSTURECTOR_USERNAME` and `POSTURECTOR_PASSWORD` (choose a strong password and store it in the host's secret settings)

Generate an HTTPS domain and use `/healthz` as the health check. The service uses the platform's `PORT` when supplied and defaults to 4300. If the host asks for a target port, use the same port the service listens on. SQLite and the pending-save spool share the volume. Hosted access uses one shared login and one shared History, so give credentials only to people you want to have save and delete access.

For a non-Docker deployment, build both packages from the repository root and run `npm run start:hosted --prefix backend` with the same environment variables. The local `npm run start:web` and Vite commands above are still the development workflow.

### Render Free public demo

The repository's Render Blueprint builds the public demo. Visitors open it
without a login. The demo saves session History in IndexedDB in the current
browser, so visitors have separate histories and clearing browser data removes
those records. The six pre-saved reports are bundled in the app.

For an equivalent public build outside Render, build the frontend with
`VITE_POSTURECTOR_PUBLIC=1` and start the hosted backend with
`POSTURECTOR_PUBLIC=1`. When using Docker, set `POSTURECTOR_PUBLIC=1` as both the
build argument and the runtime environment variable.
