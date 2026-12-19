// Self-updater for the installed app (macOS and Windows).
//
// Each release has a small feed, latest.json:
//   { version, file, sha256, releasedAt, notes, windows: { file, sha256 } }
// `file`/`sha256` are the macOS zip; `windows` is the Windows installer. GitHub Actions
// publishes it with every release (see .github/workflows/release.yml); `npm run release`
// writes a Mac-only one to releases/ for local testing.
//
// The installed app reads that feed (a file:// path or an https:// URL, set at build
// time in build-info.json). When the feed has a newer version:
//   macOS    it unpacks the zip, checks it, and swaps it in for the running bundle once
//            the app has quit, then relaunches.
//   Windows  it downloads the installer, checks it, and runs it silently once the app
//            has quit; the installer relaunches the app.
// Progress and the Databricks sign-in live in the user's app-data folder, outside the
// app, so an update never touches them.
//
// This avoids Squirrel/electron-updater, which on macOS needs a Developer ID
// signature to accept an update.
'use strict';

const { app, net } = require('electron');
const { execFile, spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { fileURLToPath, pathToFileURL } = require('url');

function buildInfo() {
  try { return JSON.parse(fs.readFileSync(path.join(__dirname, 'build-info.json'), 'utf8')); } catch { return {}; }
}

// Where updates come from: env override, else what the release script baked in,
// else the releases/ folder of this source tree (useful when running `npm start`).
function feedUrl() {
  if (process.env.STUDIO_UPDATE_FEED) return process.env.STUDIO_UPDATE_FEED;
  const info = buildInfo();
  if (info.feed) return info.feed;
  return pathToFileURL(path.join(__dirname, 'releases', 'latest.json')).href;
}

function cmpVersion(a, b) {
  const pa = String(a).split(/[.-]/).map((n) => parseInt(n, 10) || 0);
  const pb = String(b).split(/[.-]/).map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0) ? 1 : -1;
  }
  return 0;
}

async function readUrl(url, asBuffer = false) {
  if (url.startsWith('file:')) {
    const data = await fs.promises.readFile(fileURLToPath(url));
    return asBuffer ? data : data.toString('utf8');
  }
  const res = await net.fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error(`${url} returned HTTP ${res.status}`);
  return asBuffer ? Buffer.from(await res.arrayBuffer()) : res.text();
}

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(`${cmd} ${args.join(' ')} failed: ${String(stderr || err.message).trim()}`));
      else resolve(String(stdout));
    });
  });
}

// The .app bundle that is running right now (only meaningful when packaged).
function currentBundle() {
  // …/Bitstep Learning.app/Contents/MacOS/Bitstep Learning
  return path.resolve(path.dirname(process.execPath), '..', '..');
}

function canSelfUpdate() {
  if (process.platform !== 'darwin' && process.platform !== 'win32') return { ok: false, reason: 'Self-update is only set up for macOS and Windows.' };
  if (!app.isPackaged) return { ok: false, reason: 'Running from source (npm start). Updates apply to the installed app.' };
  if (process.platform === 'win32') return { ok: true };
  const bundle = currentBundle();
  if (!bundle.endsWith('.app')) return { ok: false, reason: 'Could not find the app bundle.' };
  if (bundle.includes('/AppTranslocation/') || bundle.startsWith('/Volumes/')) {
    return { ok: false, reason: 'Move the app to your Applications folder first, then updates can install.' };
  }
  try { fs.accessSync(path.dirname(bundle), fs.constants.W_OK); } catch {
    return { ok: false, reason: `No permission to write to ${path.dirname(bundle)}.` };
  }
  return { ok: true };
}

let lastCheck = null;

async function checkForUpdates() {
  const url = feedUrl();
  const current = app.getVersion();
  try {
    const feed = JSON.parse(await readUrl(url));
    if (!feed.version || !feed.file) throw new Error('The update feed is missing "version" or "file".');
    if (process.platform === 'win32' && !(feed.windows && feed.windows.file)) {
      throw new Error(`Version ${feed.version} has no Windows download.`);
    }
    lastCheck = {
      ok: true,
      current,
      latest: feed.version,
      available: cmpVersion(feed.version, current) > 0,
      notes: feed.notes || '',
      releasedAt: feed.releasedAt || null,
      feed: url,
      canInstall: canSelfUpdate(),
      _feed: feed,
    };
  } catch (e) {
    const missing = e && (e.code === 'ENOENT' || /HTTP 404/.test(e.message));
    lastCheck = { ok: false, current, available: false, feed: url,
      error: missing ? 'No release has been published yet.' : String(e.message || e) };
  }
  const { _feed, ...pub } = lastCheck;
  return pub;
}

// Download/copy, verify and unpack the new version, then hand off to a small
// shell script that swaps bundles after this process exits and relaunches.
async function installUpdate() {
  const can = canSelfUpdate();
  if (!can.ok) throw new Error(can.reason);
  if (!lastCheck || !lastCheck.ok || !lastCheck.available) await checkForUpdates();
  if (!lastCheck.ok) throw new Error(lastCheck.error);
  if (!lastCheck.available) throw new Error('Already up to date.');
  const feed = lastCheck._feed;
  if (process.platform === 'win32') return installWindows(feed);

  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'dls-update-'));
  const zipUrl = new URL(feed.file, feedUrl()).href;
  const zip = await readUrl(zipUrl, true);
  if (feed.sha256) {
    const got = crypto.createHash('sha256').update(zip).digest('hex');
    if (got !== feed.sha256) throw new Error('The downloaded update is corrupt (checksum mismatch).');
  }
  const zipPath = path.join(work, 'update.zip');
  fs.writeFileSync(zipPath, zip);

  // ditto keeps the framework symlinks and code signatures intact (a JS unzip would not).
  const unpacked = path.join(work, 'unpacked');
  await run('/usr/bin/ditto', ['-x', '-k', zipPath, unpacked]);
  const newApp = fs.readdirSync(unpacked).find((n) => n.endsWith('.app'));
  if (!newApp) throw new Error('The update zip has no .app inside.');
  const newBundle = path.join(unpacked, newApp);

  // Sanity checks: same app, the version the feed promised, and a valid signature.
  const plist = (bundle, key) => run('/usr/libexec/PlistBuddy', ['-c', `Print :${key}`, path.join(bundle, 'Contents', 'Info.plist')]).then((s) => s.trim());
  const [newId, newVersion, curId] = await Promise.all([
    plist(newBundle, 'CFBundleIdentifier'), plist(newBundle, 'CFBundleShortVersionString'), plist(currentBundle(), 'CFBundleIdentifier')]);
  if (newId !== curId) throw new Error(`Update is for a different app (${newId}).`);
  if (newVersion !== feed.version) throw new Error(`Update says ${newVersion} but the feed says ${feed.version}.`);
  await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', newBundle]);
  await run('/usr/bin/xattr', ['-dr', 'com.apple.quarantine', newBundle]).catch(() => {});

  const target = currentBundle();
  const log = path.join(app.getPath('userData'), 'update.log');
  const script = path.join(work, 'swap.sh');
  fs.writeFileSync(script, `#!/bin/sh
# Waits for the old app to quit, swaps in the new bundle, relaunches. Rolls back on failure.
PID="$1"; NEW="$2"; TARGET="$3"; WORK="$4"
exec >>"$5" 2>&1
echo "--- $(date) updating $TARGET"
i=0; while kill -0 "$PID" 2>/dev/null && [ $i -lt 300 ]; do sleep 0.2; i=$((i+1)); done
OLD="$TARGET.old-$$"
if mv "$TARGET" "$OLD" && mv "$NEW" "$TARGET"; then
  rm -rf "$OLD"; echo "installed"
else
  echo "swap failed, restoring"; [ -d "$OLD" ] && [ ! -d "$TARGET" ] && mv "$OLD" "$TARGET"
fi
open "$TARGET"
rm -rf "$WORK"
`, { mode: 0o755 });

  const child = spawn('/bin/sh', [script, String(process.pid), newBundle, target, work, log], { detached: true, stdio: 'ignore' });
  child.unref();
  return { version: feed.version };
}

// Windows: download the NSIS installer, check it, and start it detached so it runs once
// this process quits (the caller quits right after). /S installs silently, --updated
// marks it as an update and --force-run starts the app again afterwards.
async function installWindows(feed) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'bitstep-update-'));
  const exeUrl = new URL(feed.windows.file, feedUrl()).href;
  const exe = await readUrl(exeUrl, true);
  if (feed.windows.sha256) {
    const got = crypto.createHash('sha256').update(exe).digest('hex');
    if (got !== feed.windows.sha256) throw new Error('The downloaded update is corrupt (checksum mismatch).');
  }
  const exePath = path.join(work, path.basename(feed.windows.file));
  fs.writeFileSync(exePath, exe);
  const child = spawn(exePath, ['--updated', '/S', '--force-run'], { detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
  return { version: feed.version };
}

module.exports = { checkForUpdates, installUpdate, feedUrl, canSelfUpdate, buildInfo };
