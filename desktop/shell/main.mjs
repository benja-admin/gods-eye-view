// God's Eye View — Windows desktop shell.
//
// desktop/prepare.mjs copies this folder into a checkout of the upstream app as
// desktop-shell/. It runs the app's own Vite dev server in-process (the
// live-data proxies and the in-app key setup only exist on the dev server) on
// a free localhost port and shows it in a BrowserWindow.
//
// API keys: the app's own key panel writes <install dir>\.env. An update
// replaces the install folder, so that file is mirrored to
// %APPDATA%\God's Eye View\.env and restored from there on launch.
import { app, BrowserWindow, Menu, dialog, session, shell } from 'electron';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initAutoUpdates, checkForUpdatesInteractive } from './updater.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(__dirname, '..');
const SMOKE_TEST = process.argv.includes('--smoke-test') || process.env.GEV_SMOKE_TEST === '1';

app.setName("God's Eye View");
app.setAppUserModelId('com.godseyeview.desktop');

const DATA_DIR = app.getPath('userData'); // %APPDATA%\God's Eye View
const ENV_BACKUP = path.join(DATA_DIR, '.env');
const APP_ENV = path.join(APP_DIR, '.env');
const VITE_CACHE_DIR = path.join(DATA_DIR, 'vite-cache');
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

async function startVite() {
  // vite-plugin-cesium serves node_modules/cesium relative to the cwd, and the
  // app's providers keep their caches in <cwd>/.gev-cache.
  process.chdir(APP_DIR);
  const port = await freePort(SMOKE_TEST ? 0 : 4173);
  // Never expose the key-brokering proxies beyond this machine.
  process.env.HOST = '127.0.0.1';
  process.env.PORT = String(port);
  const vite = await import('vite');
  const major = Number.parseInt(vite.version, 10) || 0;
  viteServer = await vite.createServer({
    root: APP_DIR,
    configFile: path.join(APP_DIR, 'vite.config.js'),
    // Load the config without writing a temp file next to it ('native' needs
    // Vite 7+, 'runner' is the Vite 6 equivalent).
    configLoader: major >= 7 ? 'native' : 'runner',
    cacheDir: VITE_CACHE_DIR,
    clearScreen: false,
    server: { host: '127.0.0.1', port, strictPort: true, open: false },
  });
  await viteServer.listen();
  serverUrl = `http://127.0.0.1:${port}/`;
  return serverUrl;
}

async function stopVite() {
  if (!viteServer) return;
  const s = viteServer;
  viteServer = null;
  await s.close().catch(() => {});
}

// ----------------------------------------------------------------- windows

let mainWindow = null;

function isAppOrigin(url) {
  try { return !!serverUrl && new URL(url).origin === new URL(serverUrl).origin; } catch { return false; }
}

function createMainWindow({ show = true } = {}) {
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
  if (show) mainWindow.once('ready-to-show', () => mainWindow?.show());
  mainWindow.on('closed', () => { mainWindow = null; });
  // External links open in the default browser, not inside the app.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url) && !isAppOrigin(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (e, url) => {
    if (!isAppOrigin(url)) { e.preventDefault(); if (/^https?:/i.test(url)) shell.openExternal(url); }
  });
  mainWindow.loadFile(path.join(__dirname, 'loading.html'));
}

async function launchApp() {
  if (!mainWindow) createMainWindow();
  else mainWindow.loadFile(path.join(__dirname, 'loading.html'));
  try {
    await stopVite();
    const url = await startVite();
    await mainWindow?.loadURL(url);
  } catch (err) {
    log(err);
    dialog.showErrorBox("God's Eye View could not start", String(err?.stack || err));
  }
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
        { label: 'Check for updates…', click: () => checkForUpdatesInteractive() },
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
 */
async function runSmokeTest() {
  const fail = (msg) => { log(`SMOKE TEST FAILED: ${msg}`); app.exit(1); };
  const timer = setTimeout(() => fail('timed out after 240 s'), 240_000);
  try {
    log(`God's Eye View ${app.getVersion()} smoke test (Electron ${process.versions.electron}, Node ${process.versions.node})`);
    createMainWindow({ show: false });
    let bootError = null;
    mainWindow.webContents.on('console-message', (event) => {
      if (event.level !== 'error') return;
      log(`[renderer error] ${event.message}`);
      if (/initialization failed/i.test(event.message)) bootError = event.message;
    });
    const url = await startVite();
    log(`Vite listening at ${url}`);

    const page = await fetch(url);
    const html = await page.text();
    if (!page.ok || !/<html/i.test(html)) return fail(`GET / answered ${page.status}`);
    log(`GET / -> ${page.status} (${html.length} bytes)`);

    const setup = await fetch(new URL('/api/setup/status', url));
    log(`GET /api/setup/status -> ${setup.status}`);
    if (setup.status === 404) return fail('dev-server API missing (/api/setup/status is 404)');

    await mainWindow.loadURL(url);
    // Give the app time to boot its modules; a fatal script error would show up here.
    await new Promise((r) => setTimeout(r, 15_000));
    const title = await mainWindow.webContents.executeJavaScript('document.title');
    const bodyLen = await mainWindow.webContents.executeJavaScript('document.body ? document.body.innerHTML.length : 0');
    log(`Page loaded: title="${title}", body ${bodyLen} chars`);
    if (bootError) return fail(`the app did not start: ${bootError}`);
    if (!bodyLen) return fail('page body is empty');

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
    if (mainWindow) { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.focus(); }
  });

  app.whenReady().then(() => {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    restoreEnv();
    watchEnv();
    setupPermissions();
    buildMenu();
    launchApp();
    initAutoUpdates(() => mainWindow);
  });

  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', () => { backupEnv(); stopVite(); });
}
