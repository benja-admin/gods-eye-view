// God's Eye View — Windows desktop shell.
//
// Runs the project's Vite dev server in-process (every live-data proxy in
// vite.config.js is dev-server only) on a free localhost port and shows it in
// a BrowserWindow. API keys live in %APPDATA%\God's Eye View\.env and the proxy
// caches in %APPDATA%\God's Eye View\.gev-cache, so the install folder is never
// written to.
import { app, BrowserWindow, Menu, dialog, ipcMain, session, shell } from 'electron';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(__dirname, '..');

app.setName("God's Eye View");
app.setAppUserModelId('com.godseyeview.desktop');

const DATA_DIR = app.getPath('userData'); // %APPDATA%\God's Eye View
const ENV_PATH = path.join(DATA_DIR, '.env');
const CACHE_DIR = path.join(DATA_DIR, '.gev-cache');
const LOG_DIR = path.join(DATA_DIR, '.gev-logs');
const VITE_CACHE_DIR = path.join(DATA_DIR, 'vite-cache');

/** Keys shown on the setup screen, in display order. */
const KEY_FIELDS = [
  { key: 'GOOGLE_MAPS_API_KEY', label: 'Google Maps API key', required: true,
    help: 'Required. Enable the Map Tiles API for this key in Google Cloud.' },
  { key: 'OPENAI_API_KEY', label: 'OpenAI API key', secret: true,
    help: 'Optional. Enables hands-free voice control.' },
  { key: 'CESIUM_ION_TOKEN', label: 'Cesium ion token',
    help: 'Optional. Bing imagery and Cesium World Terrain.' },
  { key: 'OPENSKY_CLIENT_ID', label: 'OpenSky client ID',
    help: 'Optional. Leave blank to use anonymous (rate-limited) aircraft data.' },
  { key: 'OPENSKY_CLIENT_SECRET', label: 'OpenSky client secret', secret: true },
  { key: 'AISSTREAM_API_KEY', label: 'AISStream API key', secret: true,
    help: 'Optional. Live ship positions.' },
  { key: 'TOMTOM_API_KEY', label: 'TomTom API key', secret: true,
    help: 'Optional. Live traffic layer.' },
  { key: 'FIRMS_MAP_KEY', label: 'NASA FIRMS map key', secret: true,
    help: 'Optional. Active fire detections.' },
];

// ---------------------------------------------------------------- .env I/O

function parseEnv(text) {
  const out = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

function readEnvFile() {
  try { return parseEnv(fs.readFileSync(ENV_PATH, 'utf8')); } catch { return {}; }
}

function writeEnvFile(values) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  // Keep any extra keys the user added by hand; overwrite the ones on the form.
  const merged = { ...readEnvFile(), ...values };
  // OpenSky defaults to OAuth; without credentials fall back to anonymous.
  if (!merged.OPENSKY_CLIENT_ID || !merged.OPENSKY_CLIENT_SECRET) merged.OPENSKY_AUTH_MODE = 'anon';
  else if (merged.OPENSKY_AUTH_MODE === 'anon') merged.OPENSKY_AUTH_MODE = 'oauth';
  const lines = [
    "# God's Eye View desktop settings. Edit here or via File > API keys in the app.",
    ...Object.entries(merged)
      .filter(([, v]) => v !== undefined && v !== '')
      .map(([k, v]) => `${k}=${/[\s#"']/.test(v) ? JSON.stringify(v) : v}`),
    '',
  ];
  fs.writeFileSync(ENV_PATH, lines.join('\n'), { encoding: 'utf8', mode: 0o600 });
}

function hasRequiredKeys() {
  const env = readEnvFile();
  return KEY_FIELDS.filter((f) => f.required).every((f) => (env[f.key] || '').trim());
}

// ------------------------------------------------------------- Vite server

let viteServer = null;
let serverUrl = null;
/** Keys we pushed into process.env last time, so a restart can clear them. */
let appliedKeys = [];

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
    srv.listen(preferred, '127.0.0.1', () => srv.close(() => resolve(preferred)));
  });
}

async function startVite() {
  for (const k of appliedKeys) delete process.env[k];
  const env = readEnvFile();
  // Never expose the key-brokering proxies beyond this machine.
  delete env.HOST;
  for (const [k, v] of Object.entries(env)) process.env[k] = v;
  appliedKeys = Object.keys(env);
  process.env.HOST = 'localhost';
  process.env.GEV_CACHE_DIR = CACHE_DIR;
  process.env.GEV_LOG_DIR = LOG_DIR;
  fs.mkdirSync(CACHE_DIR, { recursive: true });

  // vite-plugin-cesium serves node_modules/cesium relative to the cwd.
  process.chdir(APP_DIR);
  const port = await freePort(parseInt(env.PORT, 10) || 4173);
  const { createServer } = await import('vite');
  viteServer = await createServer({
    root: APP_DIR,
    configFile: path.join(APP_DIR, 'vite.config.js'),
    // 'runner' loads the config without writing a temp file next to it, so the
    // install folder can be read-only.
    configLoader: 'runner',
    envDir: DATA_DIR,
    cacheDir: VITE_CACHE_DIR,
    clearScreen: false,
    server: { host: '127.0.0.1', port, strictPort: true, open: false, hmr: { port } },
  });
  await viteServer.listen();
  serverUrl = `http://localhost:${port}/`;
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
let setupWindow = null;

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
  mainWindow.once('ready-to-show', () => mainWindow.show());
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

function openSetupWindow({ firstRun = false } = {}) {
  if (setupWindow) { setupWindow.focus(); return; }
  setupWindow = new BrowserWindow({
    width: 620,
    height: 760,
    resizable: true,
    title: "God's Eye View — API keys",
    parent: firstRun ? undefined : mainWindow ?? undefined,
    modal: !firstRun && !!mainWindow,
    autoHideMenuBar: true,
    backgroundColor: '#0b0f14',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  setupWindow.on('closed', () => {
    setupWindow = null;
    if (firstRun && !hasRequiredKeys()) app.quit();
  });
  setupWindow.loadFile(path.join(__dirname, 'setup.html'), { query: { firstRun: firstRun ? '1' : '0' } });
}

function isAppOrigin(url) {
  try { return !!serverUrl && new URL(url).origin === new URL(serverUrl).origin; } catch { return false; }
}

async function launchApp() {
  if (!mainWindow) createMainWindow();
  else mainWindow.loadFile(path.join(__dirname, 'loading.html'));
  try {
    await stopVite();
    const url = await startVite();
    await mainWindow?.loadURL(url);
  } catch (err) {
    console.error(err);
    dialog.showErrorBox("God's Eye View could not start", String(err?.stack || err));
  }
}

function buildMenu() {
  const template = [
    {
      label: 'File',
      submenu: [
        { label: 'API keys…', accelerator: 'CmdOrCtrl+,', click: () => openSetupWindow() },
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
        { label: 'Project on GitHub', click: () => shell.openExternal('https://github.com/benja-admin/gods-eye-view') },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// --------------------------------------------------------------- IPC + perms

ipcMain.handle('gev:get-config', () => {
  const env = readEnvFile();
  return {
    fields: KEY_FIELDS,
    values: Object.fromEntries(KEY_FIELDS.map((f) => [f.key, env[f.key] || ''])),
    envPath: ENV_PATH,
  };
});

ipcMain.handle('gev:save-config', async (_e, values) => {
  const clean = {};
  for (const f of KEY_FIELDS) clean[f.key] = String(values?.[f.key] ?? '').trim();
  const missing = KEY_FIELDS.filter((f) => f.required && !clean[f.key]).map((f) => f.label);
  if (missing.length) return { ok: false, error: `Required: ${missing.join(', ')}` };
  writeEnvFile(clean);
  setupWindow?.close();
  await launchApp();
  return { ok: true };
});

ipcMain.handle('gev:open-external', (_e, url) => {
  if (/^https:\/\//i.test(String(url))) shell.openExternal(String(url));
});

function setupPermissions() {
  const ses = session.defaultSession;
  // Microphone (voice control) is allowed only for the local app server.
  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    const origin = details?.requestingUrl || wc.getURL();
    const local = isAppOrigin(origin);
    callback(local && (permission === 'media' || permission === 'clipboard-sanitized-write' || permission === 'fullscreen'));
  });
  ses.setPermissionCheckHandler((_wc, permission, origin) => isAppOrigin(origin) && (permission === 'media' || permission === 'clipboard-sanitized-write' || permission === 'fullscreen'));
}

// ----------------------------------------------------------------- lifecycle

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const w = mainWindow || setupWindow;
    if (w) { if (w.isMinimized()) w.restore(); w.focus(); }
  });

  app.whenReady().then(() => {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    setupPermissions();
    buildMenu();
    if (hasRequiredKeys()) launchApp();
    else openSetupWindow({ firstRun: true });
  });

  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', () => { stopVite(); });
}
