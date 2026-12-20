#!/usr/bin/env node
// Picks the version for the next desktop release.
//
//   node desktop/next-version.mjs <upstreamVersion> [latestReleaseTag]
//
// Uses the upstream package.json version when it is newer than the last
// desktop release; otherwise bumps the last release's patch number. Versions
// therefore always increase, which electron-updater needs to offer an update.

/** @param {string} v */
function parse(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(v || '').trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** @param {number[]} a @param {number[]} b */
function compare(a, b) {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

export function nextVersion(upstreamVersion, latestTag) {
  const upstream = parse(upstreamVersion) || [0, 0, 0];
  const latest = parse(latestTag);
  if (!latest || compare(upstream, latest) > 0) return upstream.join('.');
  return [latest[0], latest[1], latest[2] + 1].join('.');
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('next-version.mjs')) {
  const [upstreamVersion, latestTag] = process.argv.slice(2);
  if (!upstreamVersion) {
    console.error('usage: next-version.mjs <upstreamVersion> [latestReleaseTag]');
    process.exit(2);
  }
  process.stdout.write(`${nextVersion(upstreamVersion, latestTag)}\n`);
}
