# Windows desktop app

This folder turns the original God's Eye View project
([bilawalsidhu/gods-eye-view](https://github.com/bilawalsidhu/gods-eye-view))
into a Windows app that keeps itself up to date.

## Install

Download `GodsEyeView-Setup-<version>.exe` from this repo's
[Releases](../../releases/latest) and run it. It installs for your user only
(no admin prompt) and adds Start menu and desktop shortcuts. Windows SmartScreen
may warn because the installer is not code-signed: choose **More info › Run anyway**.

On first launch, add your keys in the app's own key panel. Only the Google Maps
key is required.

## How it stays up to date

1. **New builds.** `.github/workflows/desktop-release.yml` runs every day at
   09:17 UTC. If the original project has new commits (or this folder changed)
   since the last release, it checks out the latest upstream code, adds the
   desktop shell from this folder, builds the installer on Windows,
   smoke-tests the packaged app, and publishes a GitHub Release. You can also
   run it by hand from the Actions tab.
2. **The app updates itself.** The installed app checks this repo's latest
   release on start and every 4 hours (electron-updater), downloads updates in
   the background, and asks to restart. Choose **Later** and it installs when you
   close the app. **Help › Check for updates…** checks on demand.

The repo must stay public: the app reads releases without signing in.

## How the build works

The desktop shell is an add-on applied at build time, so upstream changes
never conflict with it:

- `prepare.mjs <upstream checkout> --version X.Y.Z --repo owner/name` copies
  `shell/` and `resources/` into the checkout and patches its `package.json`
  (version, Electron entry point, electron-builder config, update feed, and
  moves the dev-server packages into `dependencies` so they ship).
- `shell/main.mjs` runs the app's own Vite dev server on `127.0.0.1` and shows
  the app in a window. The dev server is used on purpose: the live-data proxies
  and the key panel only exist there.
- **Fast start.** Unbundled, the page asks the dev server for about 1,800
  source files on every launch, which took a minute or more on Windows. So
  `shell/build-bundle.mjs` runs the app's own production build once, when the
  installer is made, into `desktop-bundle/`. A small server in the main process
  (`shell/front.mjs`, on `127.0.0.1:4173`) answers the page from that folder
  (about a dozen requests) and passes everything else (`/api`, websockets) to
  the app's dev server, which runs in a child process
  (`shell/server-child.mjs`). The page therefore loads without waiting for the
  dev server to start, and that server's work never holds up the window.
  The few settings the app compiles in from `.env` (Google Maps key, Cesium
  token, …) are read at run time from `/__gev_env.js`. The dev server reports
  them; the shell caches them in `%APPDATA%\God's Eye View\page-config.json`
  for the next start and reloads the page when they change (a key was saved).
  **View › Restart in compatibility mode** serves the page unbundled instead.
- **Splash.** `shell/splash.html` appears first and shows what the start is
  doing; the main window replaces it when the page has loaded. Each launch
  writes its timeline to `%APPDATA%\God's Eye View\startup.log`
  (**Help › Open startup log**).
- Keys are saved by the app in `<install folder>\.env`. An update replaces the
  install folder, so the shell mirrors that file to
  `%APPDATA%\God's Eye View\.env` and restores it on launch.
- `next-version.mjs` picks the release version: upstream's `package.json`
  version when it is newer than the last release, otherwise the last release
  with the patch number bumped.
- `package.json` here pins Electron, electron-builder and electron-updater.
- `main.mjs --smoke-test` starts the server, loads the page with software
  WebGL, fails if the app reports a startup error, and exits. CI runs it on the
  packaged app before every release, twice from the bundle (`--require-bundle`: a first start and a later one)
  and once in compatibility mode (`--unbundled`), and reports both load times
  in the run summary.

## Build locally (Windows, Node 24)

```
git clone https://github.com/bilawalsidhu/gods-eye-view app
node desktop/prepare.mjs app --version 0.0.1 --repo benja-admin/gods-eye-view
cd app
npm install
node desktop-shell/build-bundle.mjs
npx electron-builder --win nsis --publish never
```

The installer lands in `app/release/`. `npx electron .` runs the shell without packaging.
