// Local setup checks for the "GitHub, VS Code and the Databricks CLI" lesson.
//
// Runs in the Electron main process. The UI can only ask for this fixed list of
// checks (it can't run arbitrary commands). Every command is read-only: versions,
// config values, auth status and "list" calls against GitHub and your workspace.
'use strict';

const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const HOME = os.homedir();
const REPO = 'databricks-portfolio';
const LAYOUT = ['README.md', '01-exploratory-analysis', '02-lakehouse-pipeline', '03-specialization'];

// Apps started from Finder/Dock don't get your shell's PATH, so add the usual install spots.
const EXTRA_PATH = process.platform === 'win32' ? [] : [
  '/opt/homebrew/bin', '/usr/local/bin', path.join(HOME, '.local', 'bin'), path.join(HOME, 'bin'),
  '/Applications/Visual Studio Code.app/Contents/Resources/app/bin',
];
const ENV = {
  ...process.env,
  PATH: [...new Set([...(process.env.PATH || '').split(path.delimiter), ...EXTRA_PATH])].filter(Boolean).join(path.delimiter),
  NO_COLOR: '1',
  GH_PROMPT_DISABLED: '1',     // never wait for input
  GIT_TERMINAL_PROMPT: '0',
  DATABRICKS_CLI_UPGRADE_CHECK: 'false',
};

function run(cmd, args, timeout = 15000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { env: ENV, timeout, maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        missing: !!err && err.code === 'ENOENT',
        timedOut: !!err && err.killed,
        stdout: String(stdout || '').trim(),
        stderr: String(stderr || '').trim(),
      });
    });
  });
}
const firstLine = (s) => String(s || '').split(/\r?\n/).find((l) => l.trim()) || '';
const parseJson = (s) => { try { return JSON.parse(s); } catch { return null; } };
const exists = (p) => { try { fs.accessSync(p); return true; } catch { return false; } };
const tilde = (p) => (p.startsWith(HOME) ? '~' + p.slice(HOME.length) : p);
const originOf = (u) => { try { return new URL(/^https?:/i.test(u) ? u : 'https://' + u).origin.toLowerCase(); } catch { return ''; } };

// Result helpers. `fix` is shown under a failing row: plain text plus optional commands to copy.
const pass = (detail, extra = {}) => ({ status: 'pass', detail, ...extra });
const warn = (detail, fix, extra = {}) => ({ status: 'warn', detail, fix, ...extra });
const fail = (detail, fix, extra = {}) => ({ status: 'fail', detail, fix, ...extra });
const skip = (detail) => ({ status: 'skip', detail });

// ------------------------------------------------------------------ Git + GitHub
async function checkGit() {
  // On macOS /usr/bin/git is a stub that pops an installer dialog when the
  // Command Line Tools are missing; check for them first so we never trigger it.
  if (process.platform === 'darwin') {
    const brewGit = ['/opt/homebrew/bin/git', '/usr/local/bin/git'].some(exists);
    if (!brewGit && !(await run('xcode-select', ['-p'])).ok) {
      return fail('Git isn’t installed.', { text: 'Install Apple’s Command Line Tools (includes Git), or Git from Homebrew:', cmds: ['xcode-select --install', 'brew install git'] });
    }
  }
  const r = await run('git', ['--version']);
  if (r.missing) return fail('Git isn’t installed.', { text: 'Install Git:', cmds: [process.platform === 'win32' ? 'winget install Git.Git' : 'brew install git'] });
  if (!r.ok) return fail(firstLine(r.stderr) || 'git --version failed.');
  return pass(firstLine(r.stdout));
}

async function checkGitIdentity() {
  const [name, email] = await Promise.all([
    run('git', ['config', '--global', 'user.name']),
    run('git', ['config', '--global', 'user.email']),
  ]);
  if (name.missing) return skip('Needs Git.');
  const missing = [!name.stdout && 'name', !email.stdout && 'email'].filter(Boolean);
  if (missing.length) {
    return fail(`Commits have no author ${missing.join(' or ')} yet.`, {
      text: 'Use the email on your GitHub account (or its noreply address) so commits count on your profile:',
      cmds: ['git config --global user.name "Your Name"', 'git config --global user.email "you@example.com"'],
    });
  }
  return pass(`Commits are signed ${name.stdout} <${email.stdout}>`);
}

// Who you are on GitHub: from the GitHub CLI if it's signed in, else the username typed in the panel.
async function ghStatus() {
  const r = await run('gh', ['auth', 'status', '--hostname', 'github.com'], 10000);
  if (r.missing) return { installed: false, authed: false };
  if (!r.ok) return { installed: true, authed: false };
  const me = await run('gh', ['api', 'user', '--jq', '.login'], 10000);
  return { installed: true, authed: true, login: me.ok ? me.stdout : '' };
}

function checkGhAuth(gh) {
  if (!gh.installed) {
    return warn('GitHub CLI not installed. Optional, but it makes creating repos and pushing painless.',
      { text: 'Install it and sign in (answer “Yes” to authenticating Git):', cmds: ['brew install gh', 'gh auth login'] });
  }
  if (!gh.authed) return fail('GitHub CLI is installed but not signed in.', { text: 'Sign in with your browser:', cmds: ['gh auth login'] });
  return pass(`Signed in to GitHub as ${gh.login || 'you'}${gh.login ? '' : ' (couldn’t read the username)'}.`);
}

async function githubGet(apiPath, gh) {
  if (gh.authed) {
    const r = await run('gh', ['api', apiPath], 12000);
    if (r.ok) return { status: 200, body: parseJson(r.stdout) };
    return { status: /HTTP 404|Not Found/i.test(r.stderr) ? 404 : 0, error: firstLine(r.stderr) };
  }
  try {
    const res = await fetch('https://api.github.com/' + apiPath, {
      headers: { 'User-Agent': 'databricks-learning-studio', Accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(10000),
    });
    return { status: res.status, body: res.ok ? await res.json() : null, error: res.ok ? '' : `HTTP ${res.status}` };
  } catch (e) {
    return { status: 0, error: e.name === 'TimeoutError' ? 'GitHub didn’t answer in time.' : e.message };
  }
}

async function checkGithubRepo(user, gh) {
  if (!user) return { repo: skip('Enter your GitHub username above (or sign in with the GitHub CLI) to check your repo.'), layout: skip('Needs the repo.') };
  const full = `${user}/${REPO}`;
  const r = await githubGet(`repos/${full}`, gh);
  if (r.status === 404) {
    return {
      repo: fail(`No repo at github.com/${full}${gh.authed ? '' : ' (or it’s private)'}.`, {
        text: 'Create it (from the folder where you keep projects):',
        cmds: [`gh repo create ${REPO} --public --add-readme --clone`],
        link: 'https://github.com/new',
      }),
      layout: skip('Needs the repo.'),
    };
  }
  if (r.status !== 200 || !r.body) return { repo: warn(`Couldn’t reach GitHub: ${r.error || 'unknown error'}`), layout: skip('Needs the repo.') };
  const repo = r.body.private
    ? warn(`github.com/${full} exists but is private. Recruiters can’t see it.`, { text: 'Make it public:', cmds: [`gh repo edit ${full} --visibility public --accept-visibility-change-consequences`] }, { url: r.body.html_url })
    : pass(`github.com/${full} is public (default branch ${r.body.default_branch}).`, { url: r.body.html_url });

  const c = await githubGet(`repos/${full}/contents/`, gh);
  let layout;
  if (c.status === 200 && Array.isArray(c.body)) {
    const names = new Set(c.body.map((e) => e.name));
    const miss = LAYOUT.filter((n) => !names.has(n));
    layout = miss.length
      ? fail(`Missing on GitHub: ${miss.join(', ')}`, {
          text: 'Git doesn’t store empty folders, so give each one a README. From inside your local clone, run:',
          cmds: [
            `for d in ${LAYOUT.slice(1).join(' ')}; do mkdir -p "$d"; [ -f "$d/README.md" ] || printf '# %s\\n\\nComing soon.\\n' "$d" > "$d/README.md"; done`,
            'git add . && git commit -m "Scaffold portfolio layout" && git push',
          ],
        })
      : pass('README.md and all three project folders are on GitHub.');
  } else if (c.status === 404) {
    layout = fail('The repo is empty: nothing has been pushed yet.', { text: 'Add a README and the three folders, then push.' });
  } else {
    layout = warn(`Couldn’t list the repo: ${c.error || 'unknown error'}`);
  }
  return { repo, layout };
}

async function checkLocalClone(preferred, user) {
  const owner = user || '<you>';
  if (preferred) preferred = path.resolve(String(preferred).replace(/^~(?=[\/\\]|$)/, HOME));
  const roots = [HOME, 'learning', 'Learning', 'projects', 'Projects', 'code', 'Code', 'dev', 'src', 'repos', 'git', 'GitHub', 'Documents/GitHub', 'Documents', 'Desktop']
    .map((d) => (d === HOME ? HOME : path.join(HOME, d)));
  const candidates = [...new Set([preferred, ...roots.map((r) => path.join(r, REPO))].filter(Boolean))];
  for (const dir of candidates) {
    if (!exists(path.join(dir, '.git'))) continue;
    const [remote, status] = await Promise.all([
      run('git', ['-C', dir, 'remote', 'get-url', 'origin']),
      run('git', ['-C', dir, 'status', '--porcelain', '--branch']),
    ]);
    if (!remote.ok) return warn(`${tilde(dir)} is a Git repo with no GitHub remote.`, { text: 'Connect it:', cmds: [`git -C ${tilde(dir)} remote add origin https://github.com/${owner}/${REPO}.git`] }, { path: dir });
    const lines = status.stdout.split(/\r?\n/);
    const ahead = (/ahead (\d+)/.exec(lines[0] || '') || [])[1];
    const dirty = lines.slice(1).filter(Boolean).length;
    const notes = [ahead && `${ahead} commit${ahead === '1' ? '' : 's'} not pushed`, dirty && `${dirty} uncommitted change${dirty === 1 ? '' : 's'}`].filter(Boolean);
    return pass(`${tilde(dir)} → ${remote.stdout}${notes.length ? ` (${notes.join(', ')})` : ''}`, { path: dir });
  }
  return warn(`No local clone found in the usual folders (~/learning, ~/projects, ~/code, ~/Documents/GitHub…).`, {
    text: 'Clone it so VS Code and the CLI can work on it (or type its folder in the box above):',
    cmds: [`mkdir -p ~/projects && cd ~/projects && git clone https://github.com/${owner}/${REPO}.git`],
  });
}

// ------------------------------------------------------------------ Databricks CLI
const CLI_INSTALL = process.platform === 'win32'
  ? ['winget install Databricks.DatabricksCLI']
  : ['brew tap databricks/tap', 'brew install databricks'];

async function checkCli() {
  const r = await run('databricks', ['--version']);
  if (r.missing) return fail('The Databricks CLI isn’t installed.', { text: 'Install it, then re-run the check:', cmds: CLI_INSTALL });
  const out = r.stdout || r.stderr;
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(out);
  if (!m) return warn(`Couldn’t read the version: ${firstLine(out)}`);
  const [maj, min] = [Number(m[1]), Number(m[2])];
  if (maj === 0 && min < 205) {
    return fail(`Found the old Python CLI (v${m[0]}). It can’t do OAuth sign-in or Asset Bundles.`, {
      text: 'Remove it and install the current one:', cmds: ['pip uninstall -y databricks-cli', ...CLI_INSTALL],
    });
  }
  return pass(`Databricks CLI v${m[0]}`, { version: m[0] });
}

async function cliProfiles() {
  const r = await run('databricks', ['auth', 'profiles', '--output', 'json'], 30000);
  if (!r.ok && !r.stdout) return { error: firstLine(r.stderr) || 'databricks auth profiles failed', profiles: [] };
  const j = parseJson(r.stdout);
  const list = Array.isArray(j) ? j : (j && (j.profiles || j.Profiles)) || [];
  return { profiles: list.map((p) => ({ name: p.name || p.Name, host: p.host || p.Host || '', valid: p.valid ?? p.Valid })) };
}

async function checkCliAuth(workspaceUrl) {
  const want = originOf(workspaceUrl || '');
  const login = `databricks auth login --host ${want || 'https://<your-workspace>.cloud.databricks.com'}`;
  const { profiles, error } = await cliProfiles();
  if (error && !profiles.length) return { result: fail(`Couldn’t read CLI profiles: ${error}`, { cmds: [login] }) };
  if (!profiles.length) return { result: fail('The CLI isn’t signed in to any workspace yet.', { text: 'Sign in (opens your browser):', cmds: [login] }) };

  const matching = want ? profiles.filter((p) => originOf(p.host) === want) : profiles;
  if (!matching.length) {
    return { result: warn(`The CLI has profiles for ${profiles.map((p) => originOf(p.host).replace('https://', '')).join(', ')}, but not for this app’s workspace (${want.replace('https://', '')}).`, { text: 'Sign in to the same workspace:', cmds: [login] }) };
  }
  const profile = matching.find((p) => p.valid) || matching[0];
  const me = await run('databricks', ['current-user', 'me', '--profile', profile.name, '--output', 'json'], 20000);
  const user = me.ok && parseJson(me.stdout);
  if (!user) {
    return { result: fail(`Profile “${profile.name}” exists but its sign-in has expired or failed${me.stderr ? `: ${firstLine(me.stderr)}` : '.'}`,
      { text: 'Sign in again:', cmds: [`databricks auth login --profile ${profile.name}`] }) };
  }
  const note = want ? '' : ' The app has no workspace saved yet, so this used your first profile.';
  return { profile: profile.name, user: user.userName, result: pass(`Signed in as ${user.userName} (profile “${profile.name}”, ${originOf(profile.host).replace('https://', '')}).${note}`) };
}

function listFrom(j, key) {
  if (Array.isArray(j)) return j;
  if (j && Array.isArray(j[key])) return j[key];
  return [];
}

// Git folders live in your home folder (/Users/<you>/…); `repos list` without a path only covers the
// old /Repos location. So: list your home folder, look up each folder there, and also ask /Repos.
async function findGitFolders(profile, userName) {
  const p = ['--profile', profile, '--output', 'json'];
  const [home, legacy] = await Promise.all([
    userName ? run('databricks', ['workspace', 'list', `/Users/${userName}`, ...p], 20000) : Promise.resolve({ ok: false }),
    run('databricks', ['repos', 'list', ...p], 20000),
  ]);
  if (!home.ok && !legacy.ok) return { error: firstLine(home.stderr || legacy.stderr) || 'unknown error' };
  const objects = home.ok ? listFrom(parseJson(home.stdout), 'objects') : [];
  // Git folders can be listed as REPO or as a plain DIRECTORY (with directory_info.is_git_folder),
  // so ask `repos get` about every folder in your home folder: it fails for ordinary folders.
  const folders = objects.filter((o) => ['REPO', 'DIRECTORY'].includes(o.object_type) && !path.posix.basename(o.path || '').startsWith('.'));
  const details = await Promise.all(folders.map((o) => run('databricks', ['repos', 'get', String(o.object_id), ...p], 20000)));
  const repos = [
    ...details.map((r, i) => (r.ok ? { path: folders[i].path, ...(parseJson(r.stdout) || {}) } : null)).filter(Boolean),
    ...(legacy.ok ? listFrom(parseJson(legacy.stdout), 'repos') : []),
  ];
  const plainFolder = folders.find((o, i) => !details[i].ok && path.posix.basename(o.path || '').toLowerCase() === REPO);
  return { repos, plainFolder };
}

async function checkWorkspaceGit(profile, userName) {
  if (!profile) return { cred: skip('Needs a signed-in CLI profile.'), folder: skip('Needs a signed-in CLI profile.') };
  const [creds, found] = await Promise.all([
    run('databricks', ['git-credentials', 'list', '--profile', profile, '--output', 'json'], 20000),
    findGitFolders(profile, userName),
  ]);
  let cred;
  if (!creds.ok) cred = warn(`Couldn’t read linked Git accounts: ${firstLine(creds.stderr) || 'unknown error'}`);
  else {
    const gh = listFrom(parseJson(creds.stdout), 'credentials').find((c) => /github/i.test(c.git_provider || ''));
    cred = gh
      ? pass(`GitHub is linked${gh.git_username ? ` as ${gh.git_username}` : ''}.`)
      : fail('GitHub isn’t linked to your Databricks user yet.', { text: 'In Databricks: your avatar → Settings → Linked accounts → Add Git credential → GitHub → Link Git account.' });
  }
  const createIt = 'In Databricks: Workspace → your home folder → Create → Git folder → paste your repo URL (https://github.com/<you>/databricks-portfolio).';
  let folder;
  if (found.error) folder = warn(`Couldn’t list Git folders: ${found.error}`);
  else {
    const hit = found.repos.find((r) => (r.url || '').toLowerCase().includes(REPO));
    if (hit) folder = pass(`Git folder ${hit.path} tracks ${hit.url}${hit.branch ? ` (branch ${hit.branch})` : ''}.`);
    else if (found.plainFolder) {
      folder = fail(`${found.plainFolder.path} is an ordinary folder, not a Git folder, so it isn’t connected to GitHub.`, {
        text: 'Rename that folder (⋮ → Rename, e.g. to databricks-portfolio-old) so the name is free, then: Create → Git folder → paste your repo URL. Move anything you want to keep into the new Git folder, then delete the old one.',
        ws: '/browse',
      });
    } else {
      const n = found.repos.length;
      folder = fail(n ? `You have ${n} Git folder${n === 1 ? '' : 's'}, but none for ${REPO}.` : 'No Git folders in your home folder yet.', { text: createIt, ws: '/browse' });
    }
  }
  return { cred, folder };
}

// ------------------------------------------------------------------ VS Code
function vscodeApp() {
  const spots = process.platform === 'darwin'
    ? ['/Applications/Visual Studio Code.app', path.join(HOME, 'Applications/Visual Studio Code.app')]
    : process.platform === 'win32'
      ? [path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Microsoft VS Code'), path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Microsoft VS Code')]
      : ['/usr/share/code', '/usr/lib/code', '/snap/code/current', '/opt/visual-studio-code'];
  return spots.find(exists) || null;
}

async function checkVscode() {
  const app = vscodeApp();
  let version = '';
  if (app) {
    const pkg = process.platform === 'darwin' ? path.join(app, 'Contents/Resources/app/package.json') : path.join(app, 'resources/app/package.json');
    try { version = JSON.parse(fs.readFileSync(pkg, 'utf8')).version; } catch { /* fine */ }
  }
  const cli = process.platform === 'win32' ? { ok: !!app } : await run('code', ['--version'], 10000);
  if (!app && !cli.ok) {
    return fail('VS Code isn’t installed.', { text: 'Install it:', cmds: [process.platform === 'win32' ? 'winget install Microsoft.VisualStudioCode' : 'brew install --cask visual-studio-code'], link: 'https://code.visualstudio.com/download' });
  }
  version = version || firstLine(cli.stdout);
  if (process.platform !== 'win32' && !cli.ok) {
    return warn(`VS Code ${version} is installed, but the \`code\` command isn’t on your PATH.`,
      { text: 'In VS Code press ⌘⇧P, run “Shell Command: Install ‘code’ command in PATH”, then open a new terminal.' });
  }
  return pass(`VS Code ${version}${process.platform === 'win32' ? '' : ' (and the `code` command works)'}.`);
}

function checkVscodeExtension() {
  const dir = path.join(HOME, '.vscode', 'extensions');
  let obsolete = {};
  try { obsolete = JSON.parse(fs.readFileSync(path.join(dir, '.obsolete'), 'utf8')); } catch { /* none */ }
  let entries = [];
  try { entries = fs.readdirSync(dir); } catch { /* no extensions yet */ }
  const found = entries.filter((n) => /^databricks\.databricks-\d/.test(n) && !obsolete[n]).sort().pop();
  if (!found) {
    return fail('The Databricks extension isn’t installed in VS Code.', {
      text: 'Install it from the Extensions view (search “Databricks”, publisher Databricks) or run:',
      cmds: ['code --install-extension databricks.databricks'],
    });
  }
  return pass(`Databricks extension v${(/-(\d+\.\d+\.\d+)/.exec(found) || [])[1] || '?'} is installed.`);
}

// ------------------------------------------------------------------ all together
const TITLES = {
  git: 'Git is installed',
  'git-identity': 'Git knows who you are',
  'gh-auth': 'GitHub CLI is signed in',
  'github-repo': `Public ${REPO} repo on GitHub`,
  'repo-layout': 'Repo has the folder layout',
  'local-clone': 'Repo is cloned on this computer',
  cli: 'Databricks CLI is installed (new version)',
  'cli-auth': 'CLI is signed in to your workspace',
  'dbx-git-cred': 'GitHub is linked in Databricks',
  'dbx-git-folder': 'Repo is a Git folder in your workspace',
  vscode: 'VS Code is installed',
  'vscode-ext': 'Databricks extension for VS Code',
};
const GROUPS = [
  { id: 'github', title: 'Git and GitHub', checks: ['git', 'git-identity', 'gh-auth', 'github-repo', 'repo-layout', 'local-clone'] },
  { id: 'cli', title: 'Databricks CLI', checks: ['cli', 'cli-auth'] },
  { id: 'vscode', title: 'VS Code', checks: ['vscode', 'vscode-ext'] },
  { id: 'workspace', title: 'Git folders in Databricks', checks: ['dbx-git-cred', 'dbx-git-folder'] },
];

async function runEnvChecks(opts = {}) {
  const started = Date.now();
  const out = {};
  const guard = async (ids, fn) => {
    try { Object.assign(out, await fn()); } catch (e) { for (const id of ids) out[id] = warn('Check crashed: ' + (e && e.message || e)); }
  };

  await Promise.all([
    guard(['git', 'git-identity', 'gh-auth', 'github-repo', 'repo-layout', 'local-clone'], async () => {
      const [git, gh] = await Promise.all([checkGit(), ghStatus()]);
      const user = String(opts.githubUser || '').trim() || gh.login || '';
      const noGit = git.status === 'fail';
      const [identity, local, { repo, layout }] = await Promise.all([
        noGit ? skip('Needs Git.') : checkGitIdentity(),
        noGit ? skip('Needs Git.') : checkLocalClone(opts.portfolioPath, user),
        checkGithubRepo(user, gh),
      ]);
      return { git, 'git-identity': identity, 'gh-auth': checkGhAuth(gh), 'github-repo': repo, 'repo-layout': layout, 'local-clone': local, _githubUser: gh.login || '' };
    }),
    guard(['cli', 'cli-auth', 'dbx-git-cred', 'dbx-git-folder'], async () => {
      const cli = await checkCli();
      if (cli.status === 'fail') {
        const s = skip('Needs the Databricks CLI.');
        return { cli, 'cli-auth': s, 'dbx-git-cred': s, 'dbx-git-folder': s };
      }
      const auth = await checkCliAuth(opts.workspaceUrl);
      const { cred, folder } = await checkWorkspaceGit(auth.profile, auth.user);
      return { cli, 'cli-auth': auth.result, 'dbx-git-cred': cred, 'dbx-git-folder': folder };
    }),
    guard(['vscode', 'vscode-ext'], async () => ({ vscode: await checkVscode(), 'vscode-ext': checkVscodeExtension() })),
  ]);

  const detectedGithubUser = out._githubUser; delete out._githubUser;
  return {
    ranAt: new Date().toISOString(),
    ms: Date.now() - started,
    detectedGithubUser,
    groups: GROUPS.map((g) => ({ ...g, checks: g.checks.map((id) => ({ id, title: TITLES[id], ...(out[id] || skip('Not run.')) })) })),
  };
}

module.exports = { runEnvChecks };
