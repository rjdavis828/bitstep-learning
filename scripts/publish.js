#!/usr/bin/env node
// Publishes the latest build to the public releases repo, so anyone can download it
// and installed apps can update to it.
//
//   npm run release             build first (version bump, universal .zip + .dmg)
//   npm run publish-release     upload that build to GitHub (asks before it goes public)
//   npm run publish-release -- --yes   skip the question
//
// Needs the GitHub CLI, signed in once:  brew install gh  &&  gh auth login
//
// It creates the release v<version> in the repo named in package.json
// ("studio.releasesRepo") with three files:
//   latest.json                            the feed installed apps check
//   databricks-learning-studio-<v>-universal.zip   the update they download
//   Databricks-Learning-Studio.dmg         the installer people download; the name stays the
//                                          same, so this link always gets the newest version:
//   https://github.com/<repo>/releases/latest/download/Databricks-Learning-Studio.dmg
'use strict';

const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');

const ROOT = path.join(__dirname, '..');
const RELEASES = path.join(ROOT, 'releases');
const DIST = path.join(ROOT, 'dist');
const DMG_NAME = 'Databricks-Learning-Studio.dmg';
const yes = process.argv.includes('--yes');

function fail(msg) { console.error(`✗ ${msg}`); process.exit(1); }
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));

const pkg = readJson(path.join(ROOT, 'package.json'));
const repo = pkg.studio && pkg.studio.releasesRepo;
if (!repo) fail('No "studio.releasesRepo" in package.json.');
const githubFeed = `https://github.com/${repo}/releases/latest/download/latest.json`;

// 1. The build to publish
const feedPath = path.join(RELEASES, 'latest.json');
if (!fs.existsSync(feedPath)) fail('No build yet. Run `npm run release` first.');
const latest = readJson(feedPath);
const { version } = latest;
const zip = path.join(RELEASES, latest.file);
if (!fs.existsSync(zip)) fail(`${latest.file} is missing from releases/. Run \`npm run release\` again.`);
if (!/-universal\.zip$/.test(latest.file)) fail(`${latest.file} isn't a universal build, so it won't run on every Mac. Run \`npm run release\` again.`);
const dmg = fs.existsSync(DIST) && fs.readdirSync(DIST).find((f) => f.endsWith('.dmg') && f.includes(`-${version}-`));
if (!dmg) fail(`No .dmg for ${version} in dist/. Run \`npm run build\`.`);

// The app inside must look for updates on GitHub, or people who install it never get any.
let info = {};
try { info = readJson(path.join(ROOT, 'build-info.json')); } catch { /* checked below */ }
if (info.version !== version || info.feed !== githubFeed) {
  fail(`Build ${version} checks for updates at ${info.feed || '(unknown)'}, not ${githubFeed}.\n  Rebuild without --local: npm run build`);
}

// 2. GitHub CLI, signed in
try { execFileSync('gh', ['--version'], { stdio: 'ignore' }); }
catch { fail('The GitHub CLI isn\'t installed. Run: brew install gh  &&  gh auth login'); }
try { execFileSync('gh', ['auth', 'status'], { stdio: 'ignore' }); }
catch { fail('The GitHub CLI isn\'t signed in. Run: gh auth login'); }

const tag = `v${version}`;
const exists = (() => {
  try { execFileSync('gh', ['release', 'view', tag, '--repo', repo], { stdio: 'ignore' }); return true; }
  catch { return false; }
})();
if (exists) fail(`${tag} is already published in ${repo}. Bump the version with \`npm run release\` first.`);

// 3. Release notes: what changed, then how to install
const notes = `${latest.notes ? latest.notes + '\n\n' : ''}## Install

1. Download **${DMG_NAME}** below and open it.
2. Drag **Databricks Learning Studio** into **Applications**.
3. Open it from Applications. The first time, macOS says it can't check the app. Click **Done** (or **OK**).
4. Open **System Settings → Privacy & Security**, scroll down and click **Open Anyway** next to Databricks Learning Studio, then **Open Anyway** again and enter your Mac password.

You only do step 4 once. After that the app shows an **Update** button when a new version is out.

Works on Apple chip and Intel Macs.
`;

async function confirm() {
  if (yes) return true;
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await new Promise((r) => rl.question(
    `\nPublish ${version} to https://github.com/${repo} ? Anyone with the link can then download it. [y/N] `, r));
  rl.close();
  return /^y(es)?$/i.test(answer.trim());
}

(async () => {
  console.log(`\n▸ Ready to publish Databricks Learning Studio ${version}`);
  console.log(`  ${latest.file}\n  ${DMG_NAME}  (from dist/${dmg})\n  latest.json`);
  if (!(await confirm())) { console.log('Nothing published.'); return; }

  // Upload the DMG under a fixed name so the "latest" download link never changes.
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'dls-publish-'));
  const dmgCopy = path.join(work, DMG_NAME);
  fs.copyFileSync(path.join(DIST, dmg), dmgCopy);
  const notesFile = path.join(work, 'notes.md');
  fs.writeFileSync(notesFile, notes);
  try {
    execFileSync('gh', ['release', 'create', tag, '--repo', repo,
      '--title', `Databricks Learning Studio ${version}`, '--notes-file', notesFile, '--latest',
      zip, dmgCopy, feedPath], { stdio: 'inherit' });
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }

  console.log(`
✓ Published ${version}
  Release page  : https://github.com/${repo}/releases/tag/${tag}
  Download link : https://github.com/${repo}/releases/latest/download/${DMG_NAME}

Installed apps will offer the update within two hours, or right away from
Check for Updates… in the app menu.
`);
})().catch((e) => fail(e.message || String(e)));
