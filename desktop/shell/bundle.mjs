// Fast start: serve the app's pre-built browser bundle from the dev server.
//
// The app normally runs unbundled: the page asks the Vite dev server for about
// 1,800 source modules one by one and each is transformed on request. That is
// what made the window take a minute to appear. build-bundle.mjs builds the
// browser side once, when the installer is made; this plugin answers page and
// asset requests from that folder. Everything else (the /api routes, the key
// panel, the live-data proxies) still comes from the dev server.
//
// The app compiles a few settings from .env into the page (the Google Maps
// key, the Cesium token, ...). The bundle reads them at run time instead, from
// /__gev_env.js, which this plugin fills from the dev server's own resolved
// config. A key saved in the app therefore takes effect without a rebuild.
import fs from 'node:fs';
import path from 'node:path';

export const BUNDLE_DIR_NAME = 'desktop-bundle';
export const BUNDLE_MANIFEST = 'gev-bundle.json';
export const ENV_SCRIPT_PATH = '/__gev_env.js';
export const ENV_GLOBAL = '__GEV_ENV__';
const ENV_PREFIX = 'import.meta.env.';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.geojson': 'application/geo+json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.czml': 'application/json; charset=utf-8',
  '.kml': 'application/vnd.google-earth.kml+xml',
  '.glsl': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.ktx2': 'image/ktx2',
  '.wasm': 'application/wasm',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.pdf': 'application/pdf',
};

/** The bundle folder of an app directory, or null when it has no usable bundle. */
export function findBundle(appDir) {
  const dir = path.join(appDir, BUNDLE_DIR_NAME);
  try {
    if (!fs.statSync(path.join(dir, 'index.html')).isFile()) return null;
    JSON.parse(fs.readFileSync(path.join(dir, BUNDLE_MANIFEST), 'utf8'));
    return dir;
  } catch {
    return null;
  }
}

/** import.meta.env members Vite itself provides; the bundle has its own. */
const VITE_BUILTINS = new Set(['MODE', 'DEV', 'PROD', 'SSR', 'BASE_URL']);

/**
 * The script that hands the page its compiled-in settings, as the dev server
 * would compile them: the VITE_* variables Vite exposes from .env (`env`), and
 * every `import.meta.env.NAME` the app's config defines (`define`), which wins.
 */
export function envScript(define = {}, env = {}) {
  const values = {};
  for (const [name, value] of Object.entries(env || {})) {
    if (!VITE_BUILTINS.has(name) && value !== null && value !== undefined) values[name] = value;
  }
  for (const [key, raw] of Object.entries(define || {})) {
    if (!key.startsWith(ENV_PREFIX)) continue;
    const name = key.slice(ENV_PREFIX.length);
    if (VITE_BUILTINS.has(name)) continue;
    delete values[name];
    if (typeof raw !== 'string') continue;
    try {
      const value = JSON.parse(raw);
      if (value !== null && value !== undefined) values[name] = value;
    } catch {
      /* not a plain value: leave it undefined, as an unset key is */
    }
  }
  return `globalThis.${ENV_GLOBAL}=${JSON.stringify(values).replace(/</g, '\\u003c')};\n`;
}

/** index.html with the settings script ahead of every other script. */
export function withEnvScript(html) {
  const tag = `<script src="${ENV_SCRIPT_PATH}"></script>`;
  if (html.includes(tag)) return html;
  const head = /<head[^>]*>/i.exec(html);
  if (!head) return `${tag}${html}`;
  const at = head.index + head[0].length;
  return `${html.slice(0, at)}\n  ${tag}${html.slice(at)}`;
}

/** The file a request path names inside the bundle, or null. */
export function resolveBundleFile(bundleDir, pathname) {
  let decoded;
  try { decoded = decodeURIComponent(pathname); } catch { return null; }
  if (decoded.includes('\0') || decoded.includes('\\')) return null;
  const segments = decoded.split('/').filter(Boolean);
  if (!segments.length || segments.some((s) => s === '..' || s === '.' || s.startsWith('.'))) return null;
  if (segments.length === 1 && segments[0] === BUNDLE_MANIFEST) return null;
  const file = path.join(bundleDir, ...segments);
  const rel = path.relative(bundleDir, file);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return file;
}

function isDocumentRequest(url) {
  return url.pathname === '/' || url.pathname === '/index.html';
}

/**
 * Vite plugin (dev server only) that serves the pre-built bundle.
 * @param {object} options
 * @param {string} options.bundleDir folder made by build-bundle.mjs
 * @param {() => void} [options.onRestart] called when Vite restarts itself
 *   (the app does that after a key is saved); the bundled page has no Vite
 *   client to reload it, so the shell does.
 */
export function bundlePlugin({ bundleDir, onRestart }) {
  let resolved = null;
  let starts = 0;
  let indexHtml = null;

  const documentHeaders = () => ({ ...(resolved?.server?.headers || {}) });

  const send = (req, res, status, headers, body) => {
    res.statusCode = status;
    for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
    if (req.method === 'HEAD' || body === undefined) return res.end();
    res.end(body);
  };

  const handle = (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    let url;
    try { url = new URL(req.url || '/', 'http://localhost'); } catch { return next(); }
    if (url.pathname.startsWith('/api')) return next();

    if (url.pathname === ENV_SCRIPT_PATH) {
      return send(req, res, 200, {
        ...documentHeaders(),
        'Content-Type': MIME['.js'],
        'Cache-Control': 'no-store',
      }, envScript(resolved?.define, resolved?.env));
    }

    if (isDocumentRequest(url)) {
      // Embed-mode documents get their own framing policy from the app.
      if (url.searchParams.get('embed') === '1') return next();
      try {
        indexHtml ??= withEnvScript(fs.readFileSync(path.join(bundleDir, 'index.html'), 'utf8'));
      } catch {
        return next();
      }
      return send(req, res, 200, {
        ...documentHeaders(),
        'Content-Type': MIME['.html'],
        'Cache-Control': 'no-cache',
      }, indexHtml);
    }

    const file = resolveBundleFile(bundleDir, url.pathname);
    if (!file) return next();
    fs.stat(file, (err, stat) => {
      if (err || !stat.isFile()) return next();
      const etag = `"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
      const headers = {
        ...documentHeaders(),
        'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
        ETag: etag,
        // Files under /assets carry a content hash in their name.
        'Cache-Control': url.pathname.startsWith('/assets/')
          ? 'public, max-age=31536000, immutable'
          : 'no-cache',
      };
      if (req.headers['if-none-match'] === etag) return send(req, res, 304, headers);
      headers['Content-Length'] = String(stat.size);
      if (req.method === 'HEAD') return send(req, res, 200, headers);
      res.statusCode = 200;
      for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
      const stream = fs.createReadStream(file);
      stream.on('error', () => { if (!res.headersSent) next(); else res.destroy(); });
      stream.pipe(res);
    });
  };

  return {
    name: 'gev-desktop-bundle',
    apply: 'serve',
    config(config) {
      // Nothing is served unbundled, so there are no dependencies to pre-bundle.
      config.optimizeDeps = { ...(config.optimizeDeps || {}), noDiscovery: true, include: [] };
    },
    configResolved(config) {
      resolved = config;
    },
    configureServer(server) {
      starts += 1;
      server.middlewares.use(handle);
      if (starts > 1) onRestart?.();
    },
  };
}
