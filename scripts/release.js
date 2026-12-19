#!/usr/bin/env node
// Builds a new Mac version on this Mac and publishes it to a local update feed, for
// testing before a real release. Real releases (Mac and Windows) are built by GitHub
// Actions when you push a version tag: see "Release a new version" in the README.
//
//   npm run release                    bump the patch version (2.0.0 → 2.0.1), build, publish
//   npm run release -- --minor         2.0.1 → 2.1.0   (also --major, --no-bump)
//   npm run release -- --notes "New Phase 3 lesson on Auto Loader"
//
// Output:
//   dist/                              the .app, .dmg and .zip from electron-builder
//   releases/latest.json               the feed the installed app checks
//   releases/<name>-<version>.zip      the update it downloads
//
// One universal build runs on both Apple chip and Intel Macs.
//
// The feed defaults to this folder's releases/ (file://), so an app installed from
// this build updates from local builds only. Set STUDIO_UPDATE_FEED to an https URL
// of a latest.json to point it somewhere else.
'use strict';

const { execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, '..');
const RELEASES = path.join(ROOT, 'releases');
const DIST = path.join(ROOT, 'dist');
const KEEP = 3; // zips to keep in releases/

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const notesIdx = args.indexOf('--notes');
const notes = notesIdx >= 0 ? args[notesIdx + 1] || '' : '';

function bump(v, kind) {
  const [maj, min, pat] = v.split('.').map((n) => parseInt(n, 10) || 0);
  if (kind === 'major') return `${maj + 1}.0.0`;
  if (kind === 'minor') return `${maj}.${min + 1}.0`;
  return `${maj}.${min}.${pat + 1}`;
}

// 1. Version
const pkgPath = path.join(ROOT, 'package.json');
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
const prev = pkg.version;
if (!flag('--no-bump')) {
  pkg.version = bump(prev, flag('--major') ? 'major' : flag('--minor') ? 'minor' : 'patch');
  fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');
  const lockPath = path.join(ROOT, 'package-lock.json');
  if (fs.existsSync(lockPath)) {
    const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    lock.version = pkg.version;
    if (lock.packages && lock.packages['']) lock.packages[''].version = pkg.version;
    fs.writeFileSync(lockPath, JSON.stringify(lock, null, 2) + '\n');
  }
}
const version = pkg.version;
console.log(`\n▸ Building ${pkg.build.productName} ${version}${version !== prev ? ` (was ${prev})` : ''}`);

// 2. What the packaged app needs to know about itself
const feed = process.env.STUDIO_UPDATE_FEED || pathToFileURL(path.join(RELEASES, 'latest.json')).href;
fs.writeFileSync(path.join(ROOT, 'build-info.json'),
  JSON.stringify({ version, builtAt: new Date().toISOString(), feed }, null, 2) + '\n');

// 3. Build (.app → zip + dmg). Universal (Apple chip + Intel). Ad-hoc signed, so no
// Developer ID is needed; other Macs click "Open Anyway" once on first open.
execFileSync(path.join(ROOT, 'node_modules', '.bin', 'electron-builder'),
  ['--mac', '--universal', '--publish', 'never'],
  { cwd: ROOT, stdio: 'inherit', env: { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: 'false' } });

// 4. Publish to the feed
const zipName = fs.readdirSync(DIST).find((f) => f.endsWith('.zip') && f.includes(`-${version}-`));
if (!zipName) throw new Error(`No zip for ${version} in dist/`);
fs.mkdirSync(RELEASES, { recursive: true });
fs.copyFileSync(path.join(DIST, zipName), path.join(RELEASES, zipName));
const sha256 = crypto.createHash('sha256').update(fs.readFileSync(path.join(RELEASES, zipName))).digest('hex');
const latest = { version, file: zipName, sha256, releasedAt: new Date().toISOString(), notes };
const tmp = path.join(RELEASES, 'latest.json.tmp');
fs.writeFileSync(tmp, JSON.stringify(latest, null, 2) + '\n');
fs.renameSync(tmp, path.join(RELEASES, 'latest.json')); // atomic: the app never reads half a feed

// 5. Keep only the newest few zips
const zips = fs.readdirSync(RELEASES).filter((f) => f.endsWith('.zip'))
  .map((f) => ({ f, t: fs.statSync(path.join(RELEASES, f)).mtimeMs })).sort((a, b) => b.t - a.t);
for (const { f } of zips.slice(KEEP)) fs.rmSync(path.join(RELEASES, f));

const dmg = fs.readdirSync(DIST).find((f) => f.endsWith('.dmg') && f.includes(`-${version}`));
console.log(`
✓ Released ${version}
  Update feed : ${feed}
  Update zip  : releases/${zipName}
  Installer   : ${dmg ? 'dist/' + dmg : '(none)'}

An app installed from a local build will offer this update within a few seconds of
starting (or now: app menu → Check for Updates…). First install: npm run install-app
`);
