#!/usr/bin/env node
// Gathers the Mac and Windows builds for a GitHub release and writes the update feed.
// Run by .github/workflows/release.yml after both builds finish.
//
//   node scripts/ci-feed.js <folder with the built files>
//
// Writes <folder>/upload/ with the files to attach to the release:
//   latest.json                              the feed installed apps check
//   bitstep-learning-<v>-universal.zip       the Mac update the app downloads
//   bitstep-learning-setup-<v>.exe           the Windows update the app downloads
//   Bitstep-Learning.dmg                     Mac installer people download
//   Bitstep-Learning-Setup.exe               Windows installer people download
// The two installers keep the same name in every release, so these links always get
// the newest version:
//   https://github.com/<repo>/releases/latest/download/Bitstep-Learning.dmg
//   https://github.com/<repo>/releases/latest/download/Bitstep-Learning-Setup.exe
// Also writes <folder>/notes.md, the release page text with install steps.
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const dir = path.resolve(process.argv[2] || 'out');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const { version } = pkg;
const repo = pkg.studio.releasesRepo;

const files = fs.readdirSync(dir);
function pick(re, what) {
  const found = files.filter((f) => re.test(f));
  if (found.length !== 1) throw new Error(`Expected one ${what} for ${version} in ${dir}, found ${found.length}: ${found.join(', ') || 'none'}`);
  return found[0];
}
const esc = version.replace(/\./g, '\\.');
const macZip = pick(new RegExp(`^bitstep-learning-${esc}-universal\\.zip$`), 'Mac zip');
const macDmg = pick(new RegExp(`^bitstep-learning-${esc}-universal\\.dmg$`), 'Mac dmg');
const winExe = pick(new RegExp(`^bitstep-learning-setup-${esc}\\.exe$`), 'Windows installer');

const sha256 = (f) => crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, f))).digest('hex');

const upload = path.join(dir, 'upload');
fs.mkdirSync(upload, { recursive: true });
fs.copyFileSync(path.join(dir, macZip), path.join(upload, macZip));
fs.copyFileSync(path.join(dir, winExe), path.join(upload, winExe));
fs.copyFileSync(path.join(dir, macDmg), path.join(upload, 'Bitstep-Learning.dmg'));
fs.copyFileSync(path.join(dir, winExe), path.join(upload, 'Bitstep-Learning-Setup.exe'));

const latest = {
  version,
  file: macZip,
  sha256: sha256(macZip),
  windows: { file: winExe, sha256: sha256(winExe) },
  releasedAt: new Date().toISOString(),
  notes: process.env.RELEASE_NOTES || '',
};
fs.writeFileSync(path.join(upload, 'latest.json'), JSON.stringify(latest, null, 2) + '\n');

const base = `https://github.com/${repo}/releases/latest/download`;
fs.writeFileSync(path.join(dir, 'notes.md'), `${latest.notes ? latest.notes + '\n\n' : ''}## Install

**Mac** (Apple chip or Intel): download [Bitstep-Learning.dmg](${base}/Bitstep-Learning.dmg)
1. Open the DMG and drag **Bitstep Learning** into **Applications**.
2. Open it from Applications. The first time, macOS says it can't check the app. Click **Done** (or **OK**).
3. Open **System Settings → Privacy & Security**, scroll down and click **Open Anyway** next to Bitstep Learning, then **Open Anyway** again and enter your Mac password.

**Windows** (64-bit): download [Bitstep-Learning-Setup.exe](${base}/Bitstep-Learning-Setup.exe)
1. Run it. If Windows shows **Windows protected your PC**, click **More info**, then **Run anyway**.
2. It installs for your user account (no admin needed) and opens Bitstep Learning.

You only do the security step once. After that, an **Update** button appears in the app when a new version is out.
`);

console.log(`✓ Release files for ${version} in ${upload}:\n  ${fs.readdirSync(upload).join('\n  ')}`);
