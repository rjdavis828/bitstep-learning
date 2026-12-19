#!/usr/bin/env node
// Builds the app for one platform, for a GitHub release. Run by
// .github/workflows/release.yml; you can also run it yourself to try a build.
//
//   node scripts/ci-build.js --mac    universal .zip + .dmg (Apple chip + Intel), on a Mac
//   node scripts/ci-build.js --win    x64 NSIS installer (.exe), on Windows
//
// The built app checks for updates in this repo's GitHub releases
// ("studio.releasesRepo" in package.json). Output goes to dist/.
'use strict';

const fs = require('fs');
const path = require('path');
const { build, Platform, Arch } = require('electron-builder');

const ROOT = path.join(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const repo = pkg.studio && pkg.studio.releasesRepo;
if (!repo) throw new Error('No "studio.releasesRepo" in package.json.');

const mac = process.argv.includes('--mac');
const win = process.argv.includes('--win');
if (mac === win) throw new Error('Pass exactly one of --mac or --win.');

const feed = process.env.STUDIO_UPDATE_FEED || `https://github.com/${repo}/releases/latest/download/latest.json`;
fs.writeFileSync(path.join(ROOT, 'build-info.json'),
  JSON.stringify({ version: pkg.version, builtAt: new Date().toISOString(), feed }, null, 2) + '\n');
console.log(`▸ Building ${pkg.build.productName} ${pkg.version} for ${mac ? 'macOS (universal)' : 'Windows (x64)'}\n  update feed: ${feed}`);

// No Developer ID or Windows certificate: the Mac app is ad-hoc signed ("identity": "-").
process.env.CSC_IDENTITY_AUTO_DISCOVERY = 'false';

build({
  projectDir: ROOT,
  targets: mac
    ? Platform.MAC.createTarget(['zip', 'dmg'], Arch.universal)
    : Platform.WINDOWS.createTarget(['nsis'], Arch.x64),
  publish: 'never',
}).then((files) => {
  console.log('✓ Built:\n  ' + files.map((f) => path.relative(ROOT, f)).join('\n  '));
}).catch((err) => {
  console.error(err);
  process.exit(1);
});
