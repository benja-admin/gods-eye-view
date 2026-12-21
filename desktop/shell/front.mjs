// The local web server the app window talks to (http://127.0.0.1:4173).
//
// It runs in the Electron main process and does two cheap things:
//   - answers the page and its assets straight from the pre-built bundle, so
//     the window can load at once, before the app's own server is up;
//   - passes everything else (/api, websockets, and in compatibility mode the
//     whole unbundled page) to the app's Vite dev server in server-child.mjs,
//     holding a request until that server is ready.
// It binds to 127.0.0.1 only and forwards requests unchanged, so the app's
// server sees the same Host and Origin the page used and a loopback peer.
import http from 'node:http';
import net from 'node:net';
import { createBundleHandler } from './bundle.mjs';

const HOP_BY_HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'te', 'trailer']);

/**
 * @param {object} options
 * @param {() => string|null} options.bundleDir bundle folder, or null to proxy everything
 * @param {() => Record<string,string>} options.headers document headers
 * @param {() => string} options.envScript /__gev_env.js body
 * @param {() => Promise<number>} options.backendPort resolves with the app
 *   server's port once it is listening (rejects if it cannot start)
 * @param {(line: string) => void} [options.log]
 */
export function createFrontServer({ bundleDir, headers, envScript, backendPort, log = () => {} }) {
  let handler = null;
  let handlerDir = null;
  const bundleHandler = () => {
    const dir = bundleDir();
    if (!dir) return null;
    if (dir !== handlerDir) {
      handlerDir = dir;
      handler = createBundleHandler({ bundleDir: dir, headers, envScript });
    }
    return handler;
  };

  const proxy = async (req, res) => {
    let port;
    try {
      port = await backendPort();
    } catch (err) {
      res.statusCode = 503;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      return res.end(`The app server is not running: ${err?.message || err}`);
    }
    const upstream = http.request({
      host: '127.0.0.1',
      port,
      method: req.method,
      path: req.url,
      headers: req.headers,
    }, (answer) => {
      const head = {};
      for (const [name, value] of Object.entries(answer.headers)) {
        if (!HOP_BY_HOP.has(name) && value !== undefined) head[name] = value;
      }
      res.writeHead(answer.statusCode || 502, answer.statusMessage, head);
      // Streamed answers (server-sent events) must not sit in a buffer.
      res.flushHeaders();
      answer.pipe(res);
    });
    upstream.on('error', (err) => {
      if (res.headersSent) return res.destroy();
      res.statusCode = 502;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.end(`The app server did not answer: ${err.message}`);
    });
    res.on('close', () => { if (!res.writableEnded) upstream.destroy(); });
    req.pipe(upstream);
  };

  const server = http.createServer((req, res) => {
    const fromBundle = bundleHandler();
    if (fromBundle) return fromBundle(req, res, () => proxy(req, res));
    return proxy(req, res);
  });
  // Long-lived streams (events, live data) are normal here.
  server.requestTimeout = 0;
  server.headersTimeout = 0;
  server.keepAliveTimeout = 30_000;

  // Websockets (live vessel data, voice, Vite's own client in compatibility mode).
  server.on('upgrade', async (req, socket, head) => {
    let port;
    try { port = await backendPort(); } catch { return socket.destroy(); }
    const upstream = net.connect(port, '127.0.0.1', () => {
      const lines = [`${req.method} ${req.url} HTTP/${req.httpVersion}`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
      upstream.write(`${lines.join('\r\n')}\r\n\r\n`);
      if (head?.length) upstream.write(head);
      socket.pipe(upstream);
      upstream.pipe(socket);
    });
    upstream.on('error', () => socket.destroy());
    socket.on('error', () => upstream.destroy());
    socket.on('close', () => upstream.destroy());
    upstream.on('close', () => socket.destroy());
  });

  server.on('clientError', (_err, socket) => { if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\n\r\n'); });

  return {
    /** Listen on `preferred` (or any free port when it is taken). */
    listen(preferred) {
      return new Promise((resolve, reject) => {
        const onListening = () => resolve(server.address().port);
        server.once('error', (err) => {
          if (err.code !== 'EADDRINUSE' || !preferred) return reject(err);
          log(`Port ${preferred} is in use, picking another`);
          server.once('error', reject);
          server.listen(0, '127.0.0.1', onListening);
        });
        server.listen(preferred || 0, '127.0.0.1', onListening);
      });
    },
    close() {
      return new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
    },
  };
}
