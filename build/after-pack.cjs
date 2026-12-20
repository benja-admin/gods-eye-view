// electron-builder afterPack hook.
//
// Vite's dev server needs esbuild's and Rollup's native binaries for the
// *target* OS. npm only installs the host's, so a Windows build made on Linux
// or macOS would ship the wrong ones. This fetches the matching win32-x64
// packages into the packed app. On a Windows build host they are already
// present and nothing is downloaded.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ARCH_NAMES = { 1: 'x64', 3: 'arm64' };

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'win32') return;
  const arch = ARCH_NAMES[context.arch] || 'x64';
  const appNodeModules = path.join(context.appOutDir, 'resources', 'app', 'node_modules');
  const projectDir = context.packager.projectDir;
  const versionOf = (name) => require(path.join(projectDir, 'node_modules', name, 'package.json')).version;

  const needed = [
    [`@esbuild/win32-${arch}`, versionOf('esbuild')],
    [`@rollup/rollup-win32-${arch}-msvc`, versionOf('rollup')],
  ];

  // Drop host-only native binaries that a cross-build would otherwise ship.
  for (const scope of ['@esbuild', '@rollup']) {
    const dir = path.join(appNodeModules, scope);
    if (!fs.existsSync(dir)) continue;
    for (const entry of fs.readdirSync(dir)) {
      if (/^(rollup-)?(linux|darwin|freebsd|android|openbsd|sunos|netbsd|aix)-/.test(entry)) {
        fs.rmSync(path.join(dir, entry), { recursive: true, force: true });
      }
    }
  }

  for (const [name, version] of needed) {
    const dest = path.join(appNodeModules, ...name.split('/'));
    if (fs.existsSync(path.join(dest, 'package.json'))) continue;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gev-native-'));
    try {
      const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
      const tgz = execFileSync(npm, ['pack', `${name}@${version}`, '--silent'], { cwd: tmp, encoding: 'utf8', shell: process.platform === 'win32' })
        .trim().split(/\r?\n/).pop();
      fs.mkdirSync(dest, { recursive: true });
      execFileSync('tar', ['-xzf', path.join(tmp, tgz), '-C', dest, '--strip-components=1']);
      console.log(`  • added ${name}@${version} for the Windows build`);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
};
