// Bitstep Learning — Electron main process.
//
// Why Electron: Databricks login pages send X-Frame-Options / CSP frame-ancestors
// headers, so a normal web page cannot show them in an <iframe>. Electron's
// <webview> tag is an out-of-process frame that is not subject to those headers
// and keeps first-party cookies, so you can sign in and stay signed in.

const { app, BrowserWindow, ipcMain, session, shell, dialog, clipboard, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const { runEnvChecks } = require('./envcheck');
const updater = require('./updater');

// Keep progress and the Databricks sign-in in the same folder whether the app runs
// from source (`npm start`) or installed as "Bitstep Learning".
// The app used to be "Databricks Learning Studio": on first start, bring its progress along.
const DATA_DIR = path.join(app.getPath('appData'), 'bitstep-learning');
const OLD_DATA_DIR = path.join(app.getPath('appData'), 'databricks-learning-studio');
if (!process.argv.includes('--smoke-test') && !fs.existsSync(DATA_DIR) && fs.existsSync(OLD_DATA_DIR)) {
  try { fs.cpSync(OLD_DATA_DIR, DATA_DIR, { recursive: true }); }
  catch (err) { console.error('Could not copy progress from the old app folder:', err.message); }
}
app.setPath('userData', DATA_DIR);

const DATABRICKS_PARTITION = 'persist:databricks';
const SMOKE = process.argv.includes('--smoke-test');

// Hosts that belong to Databricks itself: links to these stay inside the embedded pane.
const DATABRICKS_HOST = /(^|\.)((cloud\.)?databricks\.com|azuredatabricks\.net|gcp\.databricks\.com)$/i;
// Identity providers that open sign-in popups and need window.opener to work.
const AUTH_HOST = /(^|\.)(accounts\.google\.com|login\.microsoftonline\.com|login\.live\.com|okta\.com|oktapreview\.com|auth0\.com|github\.com|appleid\.apple\.com)$/i;

function hostOf(url) {
  try { return new URL(url).hostname; } catch { return ''; }
}
function isHttp(url) {
  try { return ['http:', 'https:'].includes(new URL(url).protocol); } catch { return false; }
}

// A plain Chrome user agent (without "Electron/x.y") so identity providers
// such as Google do not reject the embedded browser.
function chromeUserAgent() {
  const platform = process.platform === 'darwin'
    ? 'Macintosh; Intel Mac OS X 10_15_7'
    : process.platform === 'win32' ? 'Windows NT 10.0; Win64; x64' : 'X11; Linux x86_64';
  return `Mozilla/5.0 (${platform}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome} Safari/537.36`;
}

// ---------- progress persistence ----------
function progressFile() {
  return path.join(app.getPath('userData'), 'progress.json');
}
function readProgress() {
  try { return JSON.parse(fs.readFileSync(progressFile(), 'utf8')); } catch { return null; }
}
function writeProgress(data) {
  const file = progressFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file); // atomic replace so a crash never leaves half a file
  return true;
}

// Version info shown in the top bar: package version + when the app/content files last changed.
ipcMain.handle('app:version', () => {
  const info = updater.buildInfo();
  if (app.isPackaged && info.builtAt) return { version: app.getVersion(), updated: info.builtAt, installed: true };
  let newest = 0;
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const f = path.join(dir, e.name);
      if (e.isDirectory()) walk(f); else newest = Math.max(newest, fs.statSync(f).mtimeMs);
    }
  };
  for (const d of ['app', 'content']) { try { walk(path.join(__dirname, d)); } catch {} }
  for (const f of ['main.js', 'preload.js']) { try { newest = Math.max(newest, fs.statSync(path.join(__dirname, f)).mtimeMs); } catch {} }
  return { version: app.getVersion(), updated: new Date(newest).toISOString() };
});

ipcMain.handle('progress:load', () => readProgress());
ipcMain.handle('progress:save', (_e, data) => writeProgress(data));
ipcMain.handle('progress:path', () => progressFile());

ipcMain.handle('progress:export', async (e, data) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  const stamp = new Date().toISOString().slice(0, 10);
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    title: 'Export learning progress',
    defaultPath: path.join(app.getPath('documents'), `databricks-learning-progress-${stamp}.json`),
    filters: [{ name: 'JSON', extensions: ['json'] }],
  });
  if (canceled || !filePath) return null;
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2));
  return filePath;
});

ipcMain.handle('progress:import', async (e) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    title: 'Import learning progress',
    filters: [{ name: 'JSON', extensions: ['json'] }],
    properties: ['openFile'],
  });
  if (canceled || !filePaths[0]) return null;
  return JSON.parse(fs.readFileSync(filePaths[0], 'utf8'));
});

// Training material lives as Markdown under ./content; the UI reads it through here.
const CONTENT_DIR = path.join(__dirname, 'content');
ipcMain.handle('content:read', (_e, rel) => {
  const file = path.resolve(CONTENT_DIR, String(rel));
  if (!file.startsWith(CONTENT_DIR + path.sep)) throw new Error('Path outside content directory');
  return fs.readFileSync(file, 'utf8');
});

ipcMain.handle('open-external', (_e, url) => {
  if (isHttp(url)) return shell.openExternal(url);
  return false;
});

// Read-only checks of Git, GitHub, the Databricks CLI and VS Code (see envcheck.js).
ipcMain.handle('env:check', (_e, opts) => runEnvChecks(opts || {}));

// ---------- updates (see updater.js) ----------
ipcMain.handle('update:check', () => updater.checkForUpdates());
ipcMain.handle('update:install', (e) => promptAndInstall(BrowserWindow.fromWebContents(e.sender)));

let installing = false;
async function promptAndInstall(win, check) {
  if (installing) return false;
  check = check || await updater.checkForUpdates();
  if (!check.ok) { await dialog.showMessageBox(win, { type: 'warning', message: 'Couldn’t check for updates', detail: check.error }); return false; }
  if (!check.available) { await dialog.showMessageBox(win, { type: 'info', message: 'You’re up to date', detail: `Version ${check.current} is the latest.` }); return false; }
  if (!check.canInstall.ok) { await dialog.showMessageBox(win, { type: 'info', message: `Version ${check.latest} is available`, detail: check.canInstall.reason }); return false; }
  const { response } = await dialog.showMessageBox(win, {
    type: 'info', buttons: ['Install and Restart', 'Later'], defaultId: 0, cancelId: 1,
    message: `Update to version ${check.latest}?`,
    detail: `You have ${check.current}.${check.notes ? '\n\n' + check.notes : ''}\n\nYour progress, notes and Databricks sign-in are kept.`,
  });
  if (response !== 0) return false;
  installing = true;
  try {
    await updater.installUpdate();
    app.quit(); // the swap script waits for this process to exit, installs, then relaunches
    return true;
  } catch (err) {
    installing = false;
    await dialog.showMessageBox(win, { type: 'error', message: 'The update didn’t install', detail: String(err.message || err) });
    return false;
  }
}

// Quietly look for a new version at start-up and every couple of hours; tell the UI if there is one.
function scheduleUpdateChecks() {
  if (SMOKE || !app.isPackaged) return;
  const check = async () => {
    const res = await updater.checkForUpdates();
    if (res.available) for (const w of BrowserWindow.getAllWindows()) w.webContents.send('update:available', res);
  };
  setTimeout(check, 5000);
  setInterval(check, 2 * 60 * 60 * 1000);
}

function buildMenu() {
  const isMac = process.platform === 'darwin';
  const checkItem = { label: 'Check for Updates…', click: () => promptAndInstall(BrowserWindow.getFocusedWindow()) };
  const template = [
    ...(isMac ? [{ label: app.name, submenu: [
      { role: 'about' }, checkItem, { type: 'separator' },
      { role: 'services' }, { type: 'separator' },
      { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' },
    ] }] : []),
    { role: 'fileMenu' }, { role: 'editMenu' }, { role: 'viewMenu' }, { role: 'windowMenu' },
    ...(isMac ? [] : [{ role: 'help', submenu: [checkItem] }]),
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

ipcMain.handle('clipboard:write', (_e, text) => { clipboard.writeText(String(text)); return true; });

ipcMain.handle('databricks:clear-session', async () => {
  const ses = session.fromPartition(DATABRICKS_PARTITION);
  await ses.clearStorageData();
  await ses.clearCache();
  return true;
});

// ---------- the embedded Databricks session ----------
function configureDatabricksSession() {
  const ses = session.fromPartition(DATABRICKS_PARTITION);
  ses.setUserAgent(chromeUserAgent());

  // Databricks notebooks use the clipboard for copy/paste of cells; allow that,
  // and deny everything else (camera, mic, geolocation…) by default.
  const allowed = new Set(['clipboard-read', 'clipboard-sanitized-write', 'fullscreen']);
  ses.setPermissionRequestHandler((_wc, permission, cb) => cb(allowed.has(permission)));
  ses.setPermissionCheckHandler((_wc, permission) => allowed.has(permission));
}

app.on('web-contents-created', (_event, contents) => {
  // Lock down any <webview> the renderer attaches.
  contents.on('will-attach-webview', (_e, webPreferences, params) => {
    delete webPreferences.preload;
    webPreferences.nodeIntegration = false;
    webPreferences.contextIsolation = true;
    params.partition = DATABRICKS_PARTITION;
  });

  if (contents.getType() !== 'webview') return;

  contents.setWindowOpenHandler(({ url }) => {
    const host = hostOf(url);
    if (!isHttp(url)) return { action: 'deny' };
    // Google refuses sign-in from embedded browsers ("This browser or app may not be secure").
    // Don't open a popup that will fail; tell the UI to suggest email sign-in instead.
    if (/(^|\.)accounts\.google\.com$/i.test(host)) {
      if (contents.hostWebContents) contents.hostWebContents.send('auth:google-blocked');
      return { action: 'deny' };
    }
    // Sign-in popups keep their opener so the login flow can complete.
    if (AUTH_HOST.test(host)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 520, height: 720, autoHideMenuBar: true,
          webPreferences: { partition: DATABRICKS_PARTITION, contextIsolation: true, nodeIntegration: false },
        },
      };
    }
    // Workspace links that would open a new tab (notebooks, jobs, dashboards)
    // open in the embedded pane instead.
    if (DATABRICKS_HOST.test(host)) {
      contents.loadURL(url);
      return { action: 'deny' };
    }
    // Everything else (docs, blog posts, GitHub) goes to the system browser.
    shell.openExternal(url);
    return { action: 'deny' };
  });
});

// ---------- window ----------
function createWindow() {
  const win = new BrowserWindow({
    width: 1600,
    height: 1000,
    minWidth: 1000,
    minHeight: 640,
    title: 'Bitstep Learning',
    backgroundColor: '#0f1115',
    show: !SMOKE,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true,
      sandbox: true,
    },
  });

  win.loadFile(path.join(__dirname, 'app', 'index.html'));

  // The app shell itself never navigates away; external links open in the browser.
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('file://')) { e.preventDefault(); if (isHttp(url)) shell.openExternal(url); }
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isHttp(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  if (SMOKE) runSmokeTest(win);
  return win;
}

// `npm run smoke`: loads the app off-screen, waits for the Databricks pane,
// prints a JSON report and writes screenshots, then quits.
function runSmokeTest(win) {
  const outDir = process.env.SMOKE_OUT || app.getPath('temp');
  const errors = [];
  win.webContents.on('console-message', (_e, level, message) => { if (level >= 3) errors.push(message); });
  win.webContents.once('did-finish-load', async () => {
    try {
      await new Promise((r) => setTimeout(r, Number(process.env.SMOKE_WAIT || 15000)));
      // Optional UI steps to drive before the report (e.g. open a lesson and tick a task).
      const steps = process.env.SMOKE_JS ? await win.webContents.executeJavaScript(process.env.SMOKE_JS) : undefined;
      await new Promise((r) => setTimeout(r, 1500));
      const report = await win.webContents.executeJavaScript(`window.__studioSelfTest ? window.__studioSelfTest() : null`);
      const guest = require('electron').webContents.getAllWebContents().find((w) => w.getType() === 'webview');
      report.webview = guest ? { url: guest.getURL(), title: guest.getTitle(), loading: guest.isLoading() } : null;
      report.consoleErrors = errors;
      report.steps = steps;
      report.savedProgress = readProgress();
      fs.writeFileSync(path.join(outDir, 'smoke-app.png'), (await win.webContents.capturePage()).toPNG());
      if (guest) fs.writeFileSync(path.join(outDir, 'smoke-webview.png'), (await guest.capturePage()).toPNG());
      console.log('SMOKE_REPORT ' + JSON.stringify(report));
    } catch (err) {
      console.log('SMOKE_ERROR ' + (err && err.stack || err));
    }
    app.quit();
  });
}

// Optional isolated profile (used by the smoke test so it never touches your real progress).
if (process.env.STUDIO_USER_DATA) app.setPath('userData', process.env.STUDIO_USER_DATA);
else if (SMOKE) app.setPath('userData', fs.mkdtempSync(path.join(app.getPath('temp'), 'dls-smoke-')));

app.whenReady().then(async () => {
  // `open -a "Bitstep Learning" --args --update-now` installs a waiting update without asking.
  if (process.argv.includes('--update-now') && app.isPackaged) {
    const res = await updater.checkForUpdates();
    if (res.available && res.canInstall.ok) {
      try { await updater.installUpdate(); app.quit(); return; }
      catch (err) { console.error('update failed:', err.message); }
    } else console.log('no update installed:', res.error || (res.canInstall && res.canInstall.reason) || 'up to date');
  }
  configureDatabricksSession();
  buildMenu();
  createWindow();
  scheduleUpdateChecks();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin' || SMOKE) app.quit(); });
