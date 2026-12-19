#!/usr/bin/env node
// Installs the latest release (releases/latest.json) into /Applications.
// Use it once for the first install; after that the app updates itself.
//
//   npm run install-app                 → /Applications/Databricks Learning Studio.app
//   npm run install-app -- ~/Applications
'use strict';

const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const RELEASES = path.join(ROOT, 'releases');
const destDir = path.resolve((process.argv[2] || '/Applications').replace(/^~(?=$|\/)/, os.homedir()));

const feedPath = path.join(RELEASES, 'latest.json');
if (!fs.existsSync(feedPath)) {
  console.error('No release yet. Run `npm run release` first.');
  process.exit(1);
}
const feed = JSON.parse(fs.readFileSync(feedPath, 'utf8'));
const zip = path.join(RELEASES, feed.file);

const running = (() => {
  try { return execFileSync('/usr/bin/pgrep', ['-f', 'Databricks Learning Studio.app/Contents/MacOS/'], { encoding: 'utf8' }).trim(); }
  catch { return ''; }
})();
if (running) {
  console.error('Databricks Learning Studio is running. Quit it first, or use its menu: Check for Updates…');
  process.exit(1);
}

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'dls-install-'));
execFileSync('/usr/bin/ditto', ['-x', '-k', zip, work]);
const appName = fs.readdirSync(work).find((n) => n.endsWith('.app'));
const target = path.join(destDir, appName);

fs.mkdirSync(destDir, { recursive: true });
if (fs.existsSync(target)) fs.rmSync(target, { recursive: true, force: true });
execFileSync('/bin/mv', [path.join(work, appName), target]);
fs.rmSync(work, { recursive: true, force: true });

console.log(`✓ Installed ${appName.replace(/\.app$/, '')} ${feed.version} to ${target}`);
console.log('  Open it from Launchpad, Spotlight or the Applications folder.');
