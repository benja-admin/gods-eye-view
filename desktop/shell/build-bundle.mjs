#!/usr/bin/env node
// Builds the browser side of the app once, for the fast start (see bundle.mjs).
// Run from the prepared app folder, after `npm install`:
//
//   node desktop-shell/build-bundle.mjs
//
// It is the app's own `vite build` with two changes: the output goes to
// desktop-bundle/, and the settings the app compiles in from .env
// (import.meta.env.GOOGLE_MAPS_API_KEY and friends) are read at run time from
// globalThis.__GEV_ENV__, so one bundle works for every user's keys.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUNDLE_DIR_NAME, BUNDLE_MANIFEST, ENV_GLOBAL } from './bundle.mjs';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** import.meta.env members Vite itself provides. */
const VITE_BUILTINS = new Set(['MODE', 'DEV', 'PROD', 'SSR', 'BASE_URL']);
const SOURCE_FILE = /\.(?:js|mjs|ts|vue|html)$/;

/** Every `import.meta.env.NAME` the app's browser code reads. */
export function scanEnvNames(appDir) {
  const names = new Set();
  const read = (file) => {
    const text = fs.readFileSync(file, 'utf8');
    for (const match of text.matchAll(/import\.meta\.env\??\.([A-Za-z_$][\w$]*)/g)) {
      if (!VITE_BUILTINS.has(match[1])) names.add(match[1]);
    }
  };
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (SOURCE_FILE.test(entry.name) && !/\.test\./.test(entry.name)) read(full);
    }
  };
  walk(path.join(appDir, 'src'));
  read(path.join(appDir, 'index.html'));
  return [...names].sort();
}

/** Vite plugin that points the compiled-in settings at the run-time object. */
export function runtimeEnvPlugin(names) {
  return {
    name: 'gev-desktop-runtime-env',
    enforce: 'post',
    config(config) {
      const define = { ...(config.define || {}) };
      const all = new Set(names);
      for (const key of Object.keys(define)) {
        if (key.startsWith('import.meta.env.')) all.add(key.slice('import.meta.env.'.length));
      }
      for (const name of all) {
        define[`import.meta.env.${name}`] = `(globalThis.${ENV_GLOBAL}||{}).${name}`;
      }
      config.define = define;
    },
  };
}

async function main() {
  process.chdir(APP_DIR);
  const started = Date.now();
  const vite = await import('vite');
  const outDir = path.join(APP_DIR, BUNDLE_DIR_NAME);
  const names = scanEnvNames(APP_DIR);
  console.log(`Building the desktop bundle with Vite ${vite.version}`);
  console.log(`  run-time settings: ${names.join(', ') || '(none)'}`);
  await vite.build({
    root: APP_DIR,
    configFile: path.join(APP_DIR, 'vite.config.js'),
    logLevel: 'warn',
    plugins: [runtimeEnvPlugin(names)],
    // Relative to the root: vite-plugin-cesium copies Cesium next to the page
    // by joining this onto the working directory.
    build: { outDir: BUNDLE_DIR_NAME, emptyOutDir: true, sourcemap: false },
  });

  const index = path.join(outDir, 'index.html');
  if (!fs.existsSync(index)) throw new Error(`the build wrote no ${index}`);
  // Anything the page names that is not in the bundle still loads (the dev
  // server answers it), only slower: report it rather than fail the build.
  for (const match of fs.readFileSync(index, 'utf8').matchAll(/<(?:script|link)\b[^>]*?\b(?:src|href)="\/([^"?#]+)"/g)) {
    if (!fs.existsSync(path.join(outDir, match[1]))) console.warn(`  warning: /${match[1]} is not in the bundle`);
  }
  // A key compiled into the bundle would ship to every user.
  const leaked = [];
  const secrets = ['GOOGLE_MAPS_API_KEY', 'CESIUM_ION_TOKEN', 'MAPILLARY_CLIENT_TOKEN']
    .map((name) => process.env[name])
    .filter((value) => value && value.length >= 8);
  let files = 0;
  let bytes = 0;
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { walk(full); continue; }
      files += 1;
      bytes += fs.statSync(full).size;
      if (secrets.length && /\.(?:js|html|css|json)$/.test(entry.name)) {
        const text = fs.readFileSync(full, 'utf8');
        if (secrets.some((s) => text.includes(s))) leaked.push(full);
      }
    }
  };
  walk(outDir);
  if (leaked.length) throw new Error(`a key from this machine's environment is in the bundle: ${leaked.join(', ')}`);

  fs.writeFileSync(path.join(outDir, BUNDLE_MANIFEST), `${JSON.stringify({
    vite: vite.version,
    env: names,
    files,
    bytes,
  }, null, 2)}\n`);
  console.log(`  ${files} files, ${(bytes / 1048576).toFixed(1)} MB in ${((Date.now() - started) / 1000).toFixed(1)} s -> ${BUNDLE_DIR_NAME}/`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => { console.error(err?.stack || err); process.exit(1); });
}
