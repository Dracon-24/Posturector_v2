# Posturector web

Read [master_context.md](master_context.md) before changing the web app.

- Use the independent web checkout. The original mobile and hardware repository is outside this project's scope.
- Preserve the virtual IMU, WebAssembly controller, and recorded-session contracts when changing the UI or storage. Keep acquisition and feedback in the browser worker so they can operate independently of HTTP.
- Use `web/` for the React, TypeScript, and Three.js app. Use `backend/` for the Express and SQLite virtual-session API.
- Keep the GLB, its authoring source, the demo traces and reports, and the C++ reference needed to reproduce the shipped controller. Treat sensor mapping, sample clocks, controller tuning, and reference fixtures as coordinated changes.
- Run the affected builds and checks from the relevant package. Use an isolated data directory for integration tests that create or delete sessions.
- Keep local SQLite files, pending records, credentials, test artifacts, dependency installs, and build outputs out of Git.
