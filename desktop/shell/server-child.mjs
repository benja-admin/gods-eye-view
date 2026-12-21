// The app's own Vite dev server, in a process of its own.
//
// main.mjs starts this with utilityProcess.fork. It used to run inside the
// Electron main process, where its start-up work (loading Vite, the app's
// providers and their caches) held up the window and the page's requests.
// Here it can take as long as it needs: front.mjs serves the page meanwhile.
//
// Messages to the parent:
//   { type: 'config', envScript, headers, restart } every time Vite resolves
//       its config (at start, and again when it restarts after .env changes)
//   { type: 'ready', port, vite, ms }               the server is listening
//   { type: 'error', message }                      it could not start
import path from 'node:path';
import { envScript } from './bundle.mjs';

const APP_DIR = process.env.GEV_APP_DIR;
const PORT = Number(process.env.GEV_SERVER_PORT);
const CACHE_DIR = process.env.GEV_VITE_CACHE_DIR;
const BUNDLED = process.env.GEV_BUNDLED === '1';
const started = Date.now();

const post = (message) => process.parentPort.postMessage(message);

/** Reports the settings the page needs and, when bundled, skips dev-only work. */
function desktopPlugin() {
  let starts = 0;
  let resolved = null;
  return {
    name: 'gev-desktop',
    apply: 'serve',
    config(config) {
      // Bundled, nothing is served unbundled: no dependencies to pre-bundle.
      if (BUNDLED) config.optimizeDeps = { ...(config.optimizeDeps || {}), noDiscovery: true, include: [] };
    },
    configResolved(config) {
      resolved = config;
    },
    configureServer() {
      starts += 1;
      const headers = {};
      for (const [name, value] of Object.entries(resolved?.server?.headers || {})) {
        if (typeof value === 'string') headers[name] = value;
      }
      post({
        type: 'config',
        envScript: envScript(resolved?.define, resolved?.env),
        headers,
        restart: starts > 1,
      });
    },
  };
}

async function main() {
  // vite-plugin-cesium serves node_modules/cesium relative to the cwd, and the
  // app's providers keep their caches in <cwd>/.gev-cache.
  process.chdir(APP_DIR);
  const vite = await import('vite');
  const major = Number.parseInt(vite.version, 10) || 0;
  const server = await vite.createServer({
    root: APP_DIR,
    configFile: path.join(APP_DIR, 'vite.config.js'),
    // Load the config without writing a temp file next to it ('native' needs
    // Vite 7+, 'runner' is the Vite 6 equivalent).
    configLoader: major >= 7 ? 'native' : 'runner',
    cacheDir: CACHE_DIR,
    clearScreen: false,
    plugins: [desktopPlugin()],
    // Never expose the key-brokering proxies beyond this machine.
    server: { host: '127.0.0.1', port: PORT, strictPort: true, open: false },
  });
  await server.listen();
  post({ type: 'ready', port: PORT, vite: vite.version, ms: Date.now() - started });
}

main().catch((err) => {
  post({ type: 'error', message: String(err?.stack || err) });
  setTimeout(() => process.exit(1), 100);
});
