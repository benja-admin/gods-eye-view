// God's Eye View — Windows desktop shell.
//
// desktop/prepare.mjs copies this folder into a checkout of the upstream app as
// desktop-shell/. It runs the app's own Vite dev server in-process (the
// live-data proxies and the in-app key setup only exist on the dev server) on
// a free localhost port and shows it in a BrowserWindow.
//
// Startup: a small splash window appears first and reports progress while the
// server starts and the page loads; the main window is shown once the page is
// ready. The page itself comes from a pre-built bundle (bundle.mjs) so it loads
// in a few requests; without a bundle the page is served unbundled, which
// works the same but takes much longer to load.
//
// API keys: the app's own key panel writes <install dir>\.env. An update
// replaces the install folder, so that file is mirrored to
// %APPDATA%\God's Eye View\.env and restored from there on launch.
import { app, BrowserWindow, Menu, dialog, session, shell } from 'electron';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundlePlugin, findBundle, ENV_SCRIPT_PATH } from './bundle.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(__dirname, '..');
// When the process was created, so the startup log includes Electron's own start.
const STARTED_AT = Math.round(process.getCreationTime?.() ?? Date.now());
const SMOKE_TEST = process.argv.includes('--smoke-test') || process.env.GEV_SMOKE_TEST === '1';
// Serve the page unbundled, as upstream's `npm run dev` does (slow to load).
const FORCE_UNBUNDLED = process.argv.includes('--unbundled') || process.env.GEV_UNBUNDLED === '1';

app.setName("God's Eye View");
app.setAppUserModelId('com.godseyeview.desktop');

const DATA_DIR = app.getPath('userData'); // %APPDATA%\God's Eye View
const ENV_BACKUP = path.join(DATA_DIR, '.env');
const APP_ENV = path.join(APP_DIR, '.env');
const VITE_CACHE_DIR = path.join(DATA_DIR, 'vite-cache');
const STARTUP_LOG = path.join(DATA_DIR, 'startup.log');
const STARTUP_STATS = path.join(DATA_DIR, 'startup-stats.json');
const PROJECT_URL = 'https://github.com/benja-admin/gods-eye-view';

// ------------------------------------------------------------- smoke test log

const smokeLogPath = process.env.GEV_SMOKE_LOG || '';
function log(...parts) {
  const line = parts.map((p) => (typeof p === 'string' ? p : (p?.stack || JSON.stringify(p)))).join(' ');
  console.log(line);
  if (smokeLogPath) {
    try { fs.appendFileSync(smokeLogPath, `${line}\n`); } catch { /* ignore */ }
  }
}

// --------------------------------------------------------------- startup log

// Each launch writes its timeline to %APPDATA%\God's Eye View\startup.log, so
// a slow start can be explained after the fact (Help > Open startup log).
const startupLines = [];
function mark(step) {
  const line = `[+${((Date.now() - STARTED_AT) / 1000).toFixed(2)}s] ${step}`;
  startupLines.push(line);
  log(line);
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(STARTUP_LOG, `${new Date(STARTED_AT).toISOString()} God's Eye View ${app.getVersion()}\n${startupLines.join('\n')}\n`);
  } catch { /* the log is a convenience */ }
}

function readStats() {
  try { return JSON.parse(fs.readFileSync(STARTUP_STATS, 'utf8')) || {}; } catch { return {}; }
}

function writeStats(stats) {
  try { fs.writeFileSync(STARTUP_STATS, JSON.stringify(stats)); } catch { /* ignore */ }
}

// ---------------------------------------------------------- .env persistence

function mtime(file) {
  try { return fs.statSync(file).mtimeMs; } catch { return 0; }
}

/** Put the saved keys back into the install folder (after an update or reinstall). */
function restoreEnv() {
  const backup = mtime(ENV_BACKUP);
  if (backup && backup > mtime(APP_ENV)) {
    try { fs.copyFileSync(ENV_BACKUP, APP_ENV); } catch (err) { log('Could not restore .env:', err); }
  }
}

/** Copy the install folder's .env to %APPDATA% whenever it changes. */
function backupEnv() {
  const current = mtime(APP_ENV);
  if (!current || current <= mtime(ENV_BACKUP)) return;
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.copyFileSync(APP_ENV, ENV_BACKUP);
  } catch (err) { log('Could not back up .env:', err); }
}

function watchEnv() {
  fs.watchFile(APP_ENV, { interval: 2000 }, backupEnv);
}

// ------------------------------------------------------------- Vite server

let viteServer = null;
let serverUrl = null;
/** Whether the running server answers the page from the pre-built bundle. */
let bundled = false;

function freePort(preferred) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => {
      const any = net.createServer();
      any.listen(0, '127.0.0.1', () => {
        const { port } = any.address();
        any.close(() => resolve(port));
      });
    });
    srv.listen(preferred, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function startVite({ useBundle = true } = {}) {
  // vite-plugin-cesium serves node_modules/cesium relative to the cwd, and the
  // app's providers keep their caches in <cwd>/.gev-cache.
  process.chdir(APP_DIR);
  const port = await freePort(SMOKE_TEST ? 0 : 4173);
  // Never expose the key-brokering proxies beyond this machine.
  process.env.HOST = '127.0.0.1';
  process.env.PORT = String(port);
  const bundleDir = useBundle && !FORCE_UNBUNDLED ? findBundle(APP_DIR) : null;
  const vite = await import('vite');
  mark(`vite ${vite.version} loaded`);
  const major = Number.parseInt(vite.version, 10) || 0;
  viteServer = await vite.createServer({
    root: APP_DIR,
    configFile: path.join(APP_DIR, 'vite.config.js'),
    // Load the config without writing a temp file next to it ('native' needs
    // Vite 7+, 'runner' is the Vite 6 equivalent).
    configLoader: major >= 7 ? 'native' : 'runner',
    cacheDir: VITE_CACHE_DIR,
    clearScreen: false,
    plugins: bundleDir ? [bundlePlugin({ bundleDir, onRestart: reloadAfterRestart })] : [],
    server: { host: '127.0.0.1', port, strictPort: true, open: false },
  });
  mark('server created');
  await viteServer.listen();
  serverUrl = `http://127.0.0.1:${port}/`;
  bundled = !!bundleDir;
  mark(`server listening at ${serverUrl} (${bundled ? 'pre-built bundle' : 'unbundled'})`);
  return serverUrl;
}

async function stopVite() {
  if (!viteServer) return;
  const s = viteServer;
  viteServer = null;
  await s.close().catch(() => {});
}

/**
 * Saving a key in the app rewrites .env and Vite restarts itself. Unbundled,
 * Vite's client reloads the page; the bundled page has no such client, so
 * reload it here once the restarted server answers.
 */
let reloadTimer = null;
function reloadAfterRestart() {
  clearTimeout(reloadTimer);
  const deadline = Date.now() + 30_000;
  const attempt = async () => {
    if (!mainWindow || mainWindow.isDestroyed() || !serverUrl) return;
    try {
      const res = await fetch(new URL(ENV_SCRIPT_PATH, serverUrl), { cache: 'no-store' });
      if (res.ok) {
        log('Server restarted: reloading the page');
        mainWindow.webContents.reload();
        return;
      }
    } catch { /* not up yet */ }
    if (Date.now() < deadline) reloadTimer = setTimeout(attempt, 250);
  };
  reloadTimer = setTimeout(attempt, 400);
}

// ------------------------------------------------------------------ splash

let splashWindow = null;
let splashState = {};
let splashShown = Promise.resolve();
/** True once the main window has taken over from the splash. */
let handedOff = false;

function createSplash() {
  if (splashWindow && !splashWindow.isDestroyed()) return;
  handedOff = false;
  splashState = { version: `v${app.getVersion()}`, status: 'Starting…', detail: '', percent: 4 };
  splashWindow = new BrowserWindow({
    width: 460,
    height: 300,
    frame: false,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    center: true,
    show: false,
    backgroundColor: '#05080c',
    title: "God's Eye View",
    icon: path.join(APP_DIR, 'desktop-resources', 'icon.png'),
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'splash-preload.cjs'),
    },
  });
  const win = splashWindow;
  // Resolves once the splash is on screen (or after 1.5 s, so a splash that
  // will not paint can never hold the start up). Starting the server keeps the
  // main process busy, so the heavy work waits for this.
  splashShown = new Promise((resolve) => {
    const cap = setTimeout(resolve, 1500);
    win.once('ready-to-show', () => {
      clearTimeout(cap);
      if (!win.isDestroyed()) { win.show(); mark('splash visible'); }
      resolve();
    });
  });
  win.webContents.once('did-finish-load', () => sendSplash());
  win.on('closed', () => {
    if (splashWindow === win) splashWindow = null;
    // Closing the splash (Alt+F4) while the app is still starting cancels the start.
    if (!handedOff) app.quit();
  });
  win.loadFile(path.join(__dirname, 'splash.html'));
}

function sendSplash() {
  if (!splashWindow || splashWindow.isDestroyed()) return;
  splashWindow.webContents.send('splash:update', splashState);
}

function setSplash(update) {
  splashState = { ...splashState, ...update };
  if (update.status) mark(`status: ${update.status}`);
  sendSplash();
}

function closeSplash() {
  handedOff = true;
  if (splashWindow && !splashWindow.isDestroyed()) splashWindow.close();
  splashWindow = null;
}

// ----------------------------------------------------------------- windows

let mainWindow = null;

function isAppOrigin(url) {
  try { return !!serverUrl && new URL(url).origin === new URL(serverUrl).origin; } catch { return false; }
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1600,
    height: 960,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#000000',
    title: "God's Eye View",
    show: false,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  const win = mainWindow;
  win.on('closed', () => { if (mainWindow === win) mainWindow = null; });
  // External links open in the default browser, not inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url) && !isAppOrigin(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!isAppOrigin(url)) { e.preventDefault(); if (/^https?:/i.test(url)) shell.openExternal(url); }
  });
  return win;
}

/**
 * Load the app page in `win`, moving the splash bar as its files arrive.
 * Resolves when the page's load event has fired.
 */
async function loadAppPage(win, url) {
  const mode = bundled ? 'bundled' : 'unbundled';
  const stats = readStats();
  // How many files the page fetched last time, to scale the bar by.
  const expected = Math.max(10, Number(stats[mode]?.requests) || (bundled ? 40 : 1800));
  let requests = 0;
  let lastSent = 0;
  const onRequest = () => {
    requests += 1;
    const now = Date.now();
    if (now - lastSent < 120) return;
    lastSent = now;
    setSplash({
      percent: 35 + Math.min(1, requests / expected) * 60,
      detail: bundled ? '' : `${requests.toLocaleString('en-US')} of about ${expected.toLocaleString('en-US')} files`,
    });
  };
  const ses = win.webContents.session;
  const filter = { urls: [`${new URL(url).origin}/*`] };
  ses.webRequest.onCompleted(filter, onRequest);
  try {
    await win.loadURL(url);
  } finally {
    ses.webRequest.onCompleted(null);
  }
  mark(`page loaded (${requests} requests, ${mode})`);
  writeStats({ ...stats, [mode]: { requests, ms: Date.now() - STARTED_AT } });
  return requests;
}

let launching = false;

/**
 * Start (or restart) the server and show the app, with the splash on screen
 * until the page is ready.
 */
async function launchApp({ useBundle = true } = {}) {
  if (launching) return;
  launching = true;
  createSplash();
  try {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.hide();
    await splashShown;
    setSplash({ status: 'Starting data services…', detail: '', percent: 10 });
    await stopVite();
    const url = await startVite({ useBundle });
    setSplash({
      status: 'Loading the globe…',
      percent: 35,
      detail: bundled ? '' : 'Compatibility mode: this can take a minute.',
    });
    const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : createMainWindow();
    try {
      await loadAppPage(win, url);
    } catch (err) {
      if (!bundled) throw err;
      // The bundle would not load: fall back to the unbundled page.
      log('Bundled page failed to load, retrying unbundled:', err);
      launching = false;
      return await launchApp({ useBundle: false });
    }
    setSplash({ status: 'Ready', detail: '', percent: 100 });
    if (!win.isDestroyed()) { win.show(); win.focus(); }
    mark('main window shown');
    closeSplash();
  } catch (err) {
    log(err);
    closeSplash();
    dialog.showErrorBox("God's Eye View could not start", String(err?.stack || err));
    if (!mainWindow || mainWindow.isDestroyed() || !mainWindow.isVisible()) app.quit();
  } finally {
    launching = false;
  }
}

async function updater() {
  // Loaded on first use: electron-updater is not needed to get a window up.
  return import('./updater.mjs');
}

function buildMenu() {
  const template = [
    {
      label: 'File',
      submenu: [
        { label: 'Open keys file (.env)', click: () => { if (!fs.existsSync(APP_ENV)) fs.writeFileSync(APP_ENV, ''); shell.openPath(APP_ENV); } },
        { label: 'Open data folder', click: () => shell.openPath(DATA_DIR) },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { label: 'Restart server', click: () => launchApp() },
        { label: 'Restart in compatibility mode (slow start)', click: () => launchApp({ useBundle: false }) },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Help',
      submenu: [
        { label: 'Check for updates…', click: async () => (await updater()).checkForUpdatesInteractive() },
        { label: 'Open startup log', click: () => shell.openPath(STARTUP_LOG) },
        { label: `Version ${app.getVersion()}`, enabled: false },
        { type: 'separator' },
        { label: 'Project on GitHub', click: () => shell.openExternal(PROJECT_URL) },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function setupPermissions() {
  const ses = session.defaultSession;
  const allowed = new Set(['media', 'clipboard-sanitized-write', 'fullscreen', 'geolocation']);
  // Microphone (voice control) and friends only for the local app server.
  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    const origin = details?.requestingUrl || wc.getURL();
    callback(isAppOrigin(origin) && allowed.has(permission));
  });
  ses.setPermissionCheckHandler((_wc, permission, origin) => isAppOrigin(origin) && allowed.has(permission));
}

// --------------------------------------------------------------- smoke test

/**
 * CI check run against the packaged app: start the server, load the page, and
 * confirm the dev-server API answers. Exits 0 on success, 1 on failure.
 * It runs the page from the pre-built bundle, or unbundled with --unbundled;
 * --require-bundle fails the run when the package has no bundle.
 */
async function runSmokeTest() {
  const fail = (msg) => { log(`SMOKE TEST FAILED: ${msg}`); app.exit(1); };
  const timer = setTimeout(() => fail('timed out after 240 s'), 240_000);
  try {
    log(`God's Eye View ${app.getVersion()} smoke test (Electron ${process.versions.electron}, Node ${process.versions.node})`);
    mark('app ready');
    // The splash is part of the start: show it here too (CI has a desktop).
    createSplash();
    const win = createMainWindow();
    let bootError = null;
    win.webContents.on('console-message', (event) => {
      if (event.level !== 'error') return;
      log(`[renderer error] ${event.message}`);
      if (/initialization failed/i.test(event.message)) bootError = event.message;
    });
    await splashShown;
    setSplash({ status: 'Starting data services…', percent: 10 });
    const url = await startVite();
    if (process.argv.includes('--require-bundle') && !bundled) return fail('the package has no pre-built bundle (desktop-bundle/)');

    const page = await fetch(url);
    const html = await page.text();
    if (!page.ok || !/<html/i.test(html)) return fail(`GET / answered ${page.status}`);
    log(`GET / -> ${page.status} (${html.length} bytes)`);
    if (bundled) {
      if (!html.includes(ENV_SCRIPT_PATH)) return fail('the bundled page does not load its run-time settings');
      const env = await fetch(new URL(ENV_SCRIPT_PATH, url));
      const body = await env.text();
      log(`GET ${ENV_SCRIPT_PATH} -> ${env.status} (${body.length} bytes)`);
      if (!env.ok || !body.startsWith('globalThis.')) return fail(`${ENV_SCRIPT_PATH} answered ${env.status}`);
    }

    const setup = await fetch(new URL('/api/setup/status', url));
    log(`GET /api/setup/status -> ${setup.status}`);
    if (setup.status === 404) return fail('dev-server API missing (/api/setup/status is 404)');

    setSplash({ status: 'Loading the globe…', percent: 35 });
    const requests = await loadAppPage(win, url);
    const splashVisible = !!splashWindow && !splashWindow.isDestroyed() && splashWindow.isVisible();
    const splashText = splashWindow && !splashWindow.isDestroyed()
      ? await splashWindow.webContents.executeJavaScript('document.getElementById("status").textContent').catch(() => '')
      : '';
    log(`Splash: visible=${splashVisible}, status="${splashText}"`);
    if (!splashVisible) return fail('the splash window was not on screen while the page loaded');
    if (bundled && requests > 400) return fail(`the bundled page made ${requests} requests: it is not being served from the bundle`);
    closeSplash();
    // Give the app time to boot its modules; a fatal script error would show up here.
    await new Promise((r) => setTimeout(r, 15_000));
    const title = await win.webContents.executeJavaScript('document.title');
    const bodyLen = await win.webContents.executeJavaScript('document.body ? document.body.innerHTML.length : 0');
    const hasCanvas = await win.webContents.executeJavaScript('!!document.querySelector("canvas")');
    log(`Page loaded: title="${title}", body ${bodyLen} chars, canvas ${hasCanvas}`);
    if (bootError) return fail(`the app did not start: ${bootError}`);
    if (!bodyLen) return fail('page body is empty');
    if (process.env.GEV_SMOKE_SHOT) {
      fs.writeFileSync(process.env.GEV_SMOKE_SHOT, (await win.webContents.capturePage()).toPNG());
    }

    clearTimeout(timer);
    log('SMOKE TEST PASSED');
    await stopVite();
    app.exit(0);
  } catch (err) {
    clearTimeout(timer);
    fail(err?.stack || String(err));
  }
}

// ----------------------------------------------------------------- lifecycle

if (SMOKE_TEST) {
  // CI machines have no GPU: render WebGL in software so the globe can boot.
  app.commandLine.appendSwitch('enable-unsafe-swiftshader');
  app.commandLine.appendSwitch('ignore-gpu-blocklist');
  app.whenReady().then(runSmokeTest);
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const win = mainWindow && mainWindow.isVisible() ? mainWindow : splashWindow;
    if (win && !win.isDestroyed()) { if (win.isMinimized()) win.restore(); win.focus(); }
  });

  app.whenReady().then(async () => {
    mark('app ready');
    // First thing on screen: everything below can be slow on a cold start.
    createSplash();
    fs.mkdirSync(DATA_DIR, { recursive: true });
    restoreEnv();
    watchEnv();
    setupPermissions();
    buildMenu();
    await launchApp();
    (await updater()).initAutoUpdates(() => mainWindow);
  });

  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', () => { handedOff = true; backupEnv(); stopVite(); });
}
