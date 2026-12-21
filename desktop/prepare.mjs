#!/usr/bin/env node
// Turns a checkout of the upstream God's Eye View repo into an Electron app
// that electron-builder can package for Windows.
//
//   node desktop/prepare.mjs <upstreamCheckoutDir> --version 0.4.1 --repo owner/name
//
// It never edits upstream source files except package.json, so it keeps
// working as the upstream project changes:
//   - copies desktop/shell     -> <app>/desktop-shell     (Electron main process,
//     and build-bundle.mjs, which pre-builds the page for a fast start)
//   - copies desktop/resources -> <app>/desktop-resources (icon, and the setup
//     wizard's pages and images), plus the app's LICENSE for the wizard
//   - patches <app>/package.json: version, main entry, electron-builder config,
//     the auto-update feed (GitHub Releases of --repo), and dependencies.
//
// Upstream lists Vite and its plugins as devDependencies because it runs as a
// dev server. electron-builder only ships `dependencies`, so everything the dev
// server may load moves there; test, lint and screenshot tooling stays behind.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** devDependencies that are never loaded by the running app. */
const DEV_ONLY = new Set([
  '@happy-dom/global-registrator',
  '@vue/test-utils',
  'happy-dom',
  'opencc-js',
  'flag-icons',
  'prettier',
  'puppeteer',
  'sharp',
  'typescript',
]);

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) out[a.slice(2)] = argv[++i];
    else out._.push(a);
  }
  return out;
}

export function preparePackageJson(pkg, { version, owner, repo, desktopPkg, hasLicense = false }) {
  const next = structuredClone(pkg);
  next.version = version;
  next.main = 'desktop-shell/main.mjs';
  if (!next.author) next.author = 'God\'s Eye View contributors';
  if (!next.description) next.description = "God's Eye View";

  const deps = { ...(next.dependencies || {}) };
  const devDeps = {};
  for (const [name, range] of Object.entries(next.devDependencies || {})) {
    if (DEV_ONLY.has(name)) devDeps[name] = range;
    else deps[name] = range;
  }
  Object.assign(deps, desktopPkg.dependencies);
  Object.assign(devDeps, desktopPkg.devDependencies);
  next.dependencies = sortKeys(deps);
  next.devDependencies = sortKeys(devDeps);

  next.build = {
    appId: 'com.godseyeview.desktop',
    productName: "God's Eye View",
    copyright: 'Copyright (c) Bilawal Sidhu and contributors. MIT License.',
    directories: { output: 'release', buildResources: 'desktop-resources' },
    // The Vite dev server reads source files from disk at runtime.
    asar: false,
    files: [
      '**/*',
      '!release/**',
      // The app's own build output; the desktop bundle is desktop-bundle/.
      '!dist/**',
      '!.git/**',
      '!.github/**',
      '!.agents/**',
      '!pinokio/**',
      '!changelog.d/**',
      '!docs/media/**',
      '!**/*.test.mjs',
      '!**/*.test.js',
      '!**/*.map',
      // Never ship the build machine's keys or caches.
      '!.env',
      '!.env.local',
      '!.env.*.local',
      '!.gev-cache/**',
      '!.gev-logs/**',
      '!node_modules/.vite/**',
    ],
    win: {
      target: [{ target: 'nsis', arch: ['x64'] }],
      icon: 'desktop-resources/icon.png',
      artifactName: 'GodsEyeView-Setup-${version}.${ext}',
    },
    nsis: {
      // A normal setup wizard instead of a one-click install, so people see
      // what is being installed, where, and what each step is doing. The pages
      // and their wording are in desktop/resources/installer.nsh.
      oneClick: false,
      // Still always a per-user install into %LOCALAPPDATA%\Programs: no admin
      // prompt, and the folder stays writable so updates install silently and
      // the app's runtime caches can live next to it. For the same reason the
      // wizard shows the folder but does not offer to change it.
      perMachine: false,
      allowToChangeInstallationDirectory: false,
      include: 'installer.nsh',
      installerSidebar: 'installerSidebar.bmp',
      uninstallerSidebar: 'installerSidebar.bmp',
      installerHeader: 'installerHeader.bmp',
      ...(hasLicense ? { license: 'license.txt' } : {}),
      createDesktopShortcut: 'always',
      createStartMenuShortcut: true,
      shortcutName: "God's Eye View",
      runAfterFinish: true,
      deleteAppDataOnUninstall: false,
      artifactName: 'GodsEyeView-Setup-${version}.${ext}',
    },
    // Writes app-update.yml into the app and latest.yml next to the installer:
    // the installed app checks this repo's GitHub Releases for new versions.
    publish: [{ provider: 'github', owner, repo, releaseType: 'release' }],
  };
  return next;
}

function sortKeys(obj) {
  return Object.fromEntries(Object.entries(obj).sort(([a], [b]) => a.localeCompare(b)));
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const appDir = path.resolve(args._[0] || '');
  const version = args.version;
  const [owner, repo] = String(args.repo || process.env.GITHUB_REPOSITORY || '').split('/');
  if (!args._[0] || !version || !owner || !repo) {
    console.error('usage: prepare.mjs <upstreamCheckoutDir> --version X.Y.Z --repo owner/name');
    process.exit(2);
  }
  if (!/^\d+\.\d+\.\d+$/.test(version)) {
    console.error(`version must be X.Y.Z, got ${version}`);
    process.exit(2);
  }
  const pkgPath = path.join(appDir, 'package.json');
  if (!fs.existsSync(pkgPath) || !fs.existsSync(path.join(appDir, 'vite.config.js'))) {
    console.error(`${appDir} does not look like a God's Eye View checkout (needs package.json and vite.config.js)`);
    process.exit(1);
  }

  fs.cpSync(path.join(HERE, 'shell'), path.join(appDir, 'desktop-shell'), { recursive: true });
  fs.cpSync(path.join(HERE, 'resources'), path.join(appDir, 'desktop-resources'), { recursive: true });
  // electron-builder keeps its buildResources folder out of the packaged app,
  // so the splash screen's copy of the icon lives with the shell.
  fs.copyFileSync(path.join(HERE, 'resources', 'icon.png'), path.join(appDir, 'desktop-shell', 'icon.png'));

  // The wizard's license page shows the app's own license.
  const license = ['LICENSE', 'LICENSE.md', 'LICENSE.txt'].map((f) => path.join(appDir, f)).find((f) => fs.existsSync(f));
  if (license) fs.copyFileSync(license, path.join(appDir, 'desktop-resources', 'license.txt'));

  const desktopPkg = JSON.parse(fs.readFileSync(path.join(HERE, 'package.json'), 'utf8'));
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const next = preparePackageJson(pkg, { version, owner, repo, desktopPkg, hasLicense: Boolean(license) });
  fs.writeFileSync(pkgPath, `${JSON.stringify(next, null, 2)}\n`);

  const moved = Object.keys(next.dependencies).filter((d) => pkg.devDependencies?.[d]);
  console.log(`Prepared ${appDir} as God's Eye View ${version}`);
  console.log(`  installer license page: ${license ? path.basename(license) : '(no LICENSE file found, page left out)'}`);
  console.log(`  update feed: github.com/${owner}/${repo} releases`);
  console.log(`  devDependencies shipped at runtime: ${moved.join(', ') || '(none)'}`);
}

main();
