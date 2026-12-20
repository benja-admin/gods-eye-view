# Windows desktop app

God's Eye View ships as a Windows installer built with Electron and electron-builder (NSIS).

## How it works

- `electron/main.mjs` starts the project's Vite dev server in-process on a free
  `localhost` port (default 4173) and opens it in an app window. The dev server
  is used on purpose: most live-data proxies in `vite.config.js` only register
  on the dev server.
- On first launch a setup window asks for API keys. Only `GOOGLE_MAPS_API_KEY`
  is required. Keys can be changed later from **File › API keys** (Ctrl+,).
- Everything the app writes lives under `%APPDATA%\God's Eye View\`:
  - `.env` with your keys (extra variables from `.env.example` can be added by hand)
  - `.gev-cache\` proxy caches (`GEV_CACHE_DIR`)
  - `.gev-logs\` voice debug logs (`GEV_LOG_DIR`)
  - `vite-cache\` Vite's dependency cache
- Microphone access is granted only to the local app page, for voice control.
  Windows may also ask once under Settings › Privacy › Microphone.
- The server always binds to localhost; `HOST` from `.env` is ignored.

## Build the installer

Requires Node 24.14+ on Windows.

```
npm ci
npm run dist:win
```

The installer is written to `release/GodsEyeView-Setup-<version>.exe`. It installs
per user (no admin needed), lets you choose the folder, and adds Start menu and
desktop shortcuts. The bundled Electron 45.8.2 runs Node 24.24.0.

Building on Linux or macOS also works if Wine is installed; `build/after-pack.cjs`
swaps in the Windows esbuild and Rollup binaries.

Run the desktop shell without packaging: `npm run desktop`.
