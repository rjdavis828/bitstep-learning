// Bitstep Learning — UI.
'use strict';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const api = window.studio || browserApi();
const TRACKS = { de: 'Data Engineer', analyst: 'Analytics Engineer / Analyst', ml: 'ML / AI Engineer' };
const TYPE_LABEL = { lesson: 'Lesson', project: 'Project', interview: 'Interview prep', setup: 'Setup' };
const WORKSPACE_HOST = /\.(cloud\.databricks\.com|azuredatabricks\.net|gcp\.databricks\.com)$/i;
const NON_WORKSPACE_SUBDOMAIN = /^(accounts|login|www|docs|community|signup|customer-academy|partner-academy)\./i;

let curriculum = [];        // phases with lessons
let progress = null;        // persisted state
let webview = null;         // <webview> (Electron) or <iframe> (browser fallback)

// ---------------------------------------------------------------- utilities
function todayKey(d = new Date()) {
  const z = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
  return z.toISOString().slice(0, 10);
}
function daysBetween(a, b) {
  return Math.floor((new Date(b + 'T00:00:00') - new Date(a + 'T00:00:00')) / 86400000);
}
function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove('show'), ms);
}
function debounce(fn, ms) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

function browserApi() {
  // Used when index.html is opened in a normal browser instead of Electron.
  return {
    isElectron: false,
    readContent: null,
    loadProgress: async () => JSON.parse(localStorage.getItem('dls-progress') || 'null'),
    saveProgress: async (d) => { localStorage.setItem('dls-progress', JSON.stringify(d)); return true; },
    progressPath: async () => 'this browser’s localStorage',
    exportProgress: async (d) => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([JSON.stringify(d, null, 2)], { type: 'application/json' }));
      a.download = `databricks-learning-progress-${todayKey()}.json`;
      a.click();
      return a.download;
    },
    importProgress: () => new Promise((resolve) => {
      const input = Object.assign(document.createElement('input'), { type: 'file', accept: '.json,application/json' });
      input.onchange = async () => resolve(input.files[0] ? JSON.parse(await input.files[0].text()) : null);
      input.click();
    }),
    openExternal: async (url) => window.open(url, '_blank', 'noopener'),
    copyText: async (t) => navigator.clipboard.writeText(t),
    clearDatabricksSession: async () => false,
  };
}

// ---------------------------------------------------------------- progress model
function defaultProgress() {
  return {
    version: 1,
    tasks: {},        // "lessonId::taskId" -> ISO timestamp
    completed: {},    // lessonId -> ISO timestamp (lessons marked done)
    notes: {},        // lessonId -> text
    activity: {},     // YYYY-MM-DD -> count of actions
    quiz: {},         // "lessonId::qHash" -> { ok: bool, at: ISO }
    hints: {},        // "lessonId::hHash" -> ISO timestamp (hint opened, so its solution is unlocked)
    settings: {
      track: 'de',
      workspaceUrl: '',
      homeUrl: 'https://login.databricks.com/',
      startDate: todayKey(),
      theme: 'system',
      motion: 'on',
      split: 0.46,
      swapped: false,
      view: 'both',
      sidebar: true,
      lastLesson: null,
      collapsed: {},
      githubUser: '',     // for the setup check; auto-detected from the GitHub CLI when blank
      portfolioPath: '',  // local clone of databricks-portfolio, if it isn't in a usual folder
    },
  };
}
function normalizeProgress(p) {
  const d = defaultProgress();
  if (!p || typeof p !== 'object') return d;
  return {
    ...d, ...p,
    tasks: { ...(p.tasks || {}) },
    completed: { ...(p.completed || {}) },
    notes: { ...(p.notes || {}) },
    activity: { ...(p.activity || {}) },
    quiz: { ...(p.quiz || {}) },
    hints: { ...(p.hints || {}) },
    settings: { ...d.settings, ...(p.settings || {}), collapsed: { ...((p.settings || {}).collapsed || {}) } },
  };
}
const saveNow = () => api.saveProgress(progress).catch((e) => toast('Could not save progress: ' + e.message, 5000));
const save = debounce(saveNow, 250);

function logActivity() {
  const k = todayKey();
  progress.activity[k] = (progress.activity[k] || 0) + 1;
}

const S = () => progress.settings;
const allLessons = () => curriculum.flatMap((p) => p.lessons);
const isVisible = (l) => !l.track || l.track === S().track;
const visibleLessons = () => allLessons().filter(isVisible);
const findLesson = (id) => allLessons().find((l) => l.id === id);
const taskKey = (lesson, task) => `${lesson.id}::${task.id}`;

function lessonStatus(lesson) {
  const total = lesson.tasks.length;
  if (!total) {
    const done = !!progress.completed[lesson.id];
    return { done: done ? 1 : 0, total: 1, pct: done ? 100 : 0, complete: done };
  }
  const done = lesson.tasks.filter((t) => progress.tasks[taskKey(lesson, t)]).length;
  return { done, total, pct: Math.round((done / total) * 100), complete: done === total };
}
function aggregate(lessons) {
  let done = 0, total = 0, complete = 0;
  for (const l of lessons) {
    const s = lessonStatus(l);
    done += s.done; total += s.total; if (s.complete) complete++;
  }
  return { done, total, complete, lessons: lessons.length, pct: total ? Math.round((done / total) * 100) : 0 };
}
function streak() {
  let n = 0;
  const d = new Date();
  if (!progress.activity[todayKey(d)]) d.setDate(d.getDate() - 1); // today not started yet doesn't break it
  while (progress.activity[todayKey(d)]) { n++; d.setDate(d.getDate() - 1); }
  return n;
}
function nextLesson() {
  const vis = visibleLessons();
  const last = S().lastLesson && findLesson(S().lastLesson);
  if (last && isVisible(last) && !lessonStatus(last).complete) return last;
  return vis.find((l) => !lessonStatus(l).complete) || null;
}

function setTask(lesson, task, on) {
  const key = taskKey(lesson, task);
  const wasComplete = lessonStatus(lesson).complete;
  if (on) progress.tasks[key] = new Date().toISOString(); else delete progress.tasks[key];
  logActivity();
  const nowComplete = lessonStatus(lesson).complete;
  if (nowComplete && !wasComplete) {
    progress.completed[lesson.id] = new Date().toISOString();
    toast(`Lesson complete: ${lesson.title}`);
  } else if (!nowComplete) {
    delete progress.completed[lesson.id];
  }
  save();
  refreshProgressUI(lesson);
}
function setLessonComplete(lesson, on) {
  for (const t of lesson.tasks) {
    const key = taskKey(lesson, t);
    if (on) progress.tasks[key] = progress.tasks[key] || new Date().toISOString(); else delete progress.tasks[key];
  }
  if (on) progress.completed[lesson.id] = new Date().toISOString(); else delete progress.completed[lesson.id];
  logActivity();
  save();
}

// ---------------------------------------------------------------- theme & layout
function applyTheme() {
  const t = S().theme;
  const dark = t === 'dark' || (t === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.documentElement.dataset.motion = S().motion === 'off' ? 'off' : 'on';
  if (window.mermaid) {
    mermaid.initialize({
      startOnLoad: false, securityLevel: 'strict', theme: dark ? 'dark' : 'default',
      fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Inter, sans-serif',
      flowchart: { curve: 'basis', htmlLabels: true }, themeVariables: { fontSize: '14px' },
    });
  }
}
function applyLayout() {
  const split = $('#split');
  split.classList.remove('view-both', 'view-material', 'view-workspace');
  split.classList.add('view-' + S().view);
  split.classList.toggle('swapped', !!S().swapped);
  $('#materialPane').style.flexBasis = (S().split * 100).toFixed(2) + '%';
  document.body.classList.toggle('no-sidebar', !S().sidebar);
  $$('.seg button').forEach((b) => b.classList.toggle('active', b.dataset.view === S().view));
  $('#trackSelect').value = S().track;
}

function initDivider() {
  const divider = $('#divider');
  const shield = $('#dragShield');
  divider.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    divider.setPointerCapture(e.pointerId);
    shield.hidden = false; // stops the webview from swallowing pointer events mid-drag
    const rect = $('#split').getBoundingClientRect();
    const move = (ev) => {
      let ratio = (ev.clientX - rect.left) / rect.width;
      if (S().swapped) ratio = 1 - ratio;
      S().split = Math.min(0.75, Math.max(0.22, ratio));
      $('#materialPane').style.flexBasis = (S().split * 100).toFixed(2) + '%';
    };
    const up = () => {
      shield.hidden = true;
      divider.removeEventListener('pointermove', move);
      divider.removeEventListener('pointerup', up);
      save();
    };
    divider.addEventListener('pointermove', move);
    divider.addEventListener('pointerup', up);
  });
  divider.addEventListener('dblclick', () => { S().split = 0.46; applyLayout(); save(); });
}

// ---------------------------------------------------------------- sidebar & top bar
function renderTopbar() {
  const a = aggregate(visibleLessons());
  $('#overallFill').style.width = a.pct + '%';
  $('#overallLabel').textContent = `${a.pct}%`;
  $('.overall').title = `${a.done} of ${a.total} tasks · ${a.complete} of ${a.lessons} lessons complete`;
}

function statusIcon(s) {
  if (s.complete) return '<span class="dot done" aria-label="complete"><svg viewBox="0 0 12 12" width="10" height="10"><path d="M2.5 6.2l2.2 2.2 4.8-5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></span>';
  if (s.done > 0) return `<span class="dot partial" style="--p:${s.pct}" aria-label="${s.pct}% done"></span>`;
  return '<span class="dot" aria-label="not started"></span>';
}

function renderSidebar() {
  const route = currentRoute();
  const html = [`<a class="side-link ${route.view === 'overview' ? 'active' : ''}" href="#/">
      <svg viewBox="0 0 20 20" width="16" height="16"><path d="M3 3h6v6H3zM11 3h6v4h-6zM11 9h6v8h-6zM3 11h6v6H3z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>
      Overview</a>`];
  for (const phase of curriculum) {
    const lessons = phase.lessons.filter(isVisible);
    if (!lessons.length) continue;
    const a = aggregate(lessons);
    const collapsed = !!S().collapsed[phase.id];
    html.push(`<div class="phase ${collapsed ? 'collapsed' : ''}" data-phase="${esc(phase.id)}">
      <button class="phase-head" data-toggle-phase="${esc(phase.id)}" aria-expanded="${!collapsed}">
        <span class="chev" aria-hidden="true">▸</span>
        <span class="phase-title">${esc(phase.title)}<small>${esc(phase.weeks)}</small></span>
        <span class="phase-pct ${a.pct === 100 ? 'full' : ''}">${a.pct}%</span>
      </button>
      <ul>${lessons.map((l) => {
        const s = lessonStatus(l);
        const active = route.view === 'lesson' && route.id === l.id;
        return `<li><a class="lesson-link ${active ? 'active' : ''} ${s.complete ? 'complete' : ''}" href="#/lesson/${encodeURIComponent(l.id)}">
          ${statusIcon(s)}<span class="ll-title">${esc(l.title)}</span>
          ${l.type !== 'lesson' ? `<span class="tag t-${esc(l.type)}">${esc(TYPE_LABEL[l.type] || l.type)}</span>` : ''}
        </a></li>`;
      }).join('')}</ul>
    </div>`);
  }
  $('#sidebar').innerHTML = html.join('');
  const active = $('#sidebar .lesson-link.active');
  if (active && renderSidebar.scrollActive) { active.scrollIntoView({ block: 'nearest' }); renderSidebar.scrollActive = false; }
}

function refreshProgressUI(lesson) {
  renderTopbar();
  renderSidebar();
  if (lesson && currentRoute().id === lesson.id) {
    const s = lessonStatus(lesson);
    const fill = $('#lessonFill'); if (fill) fill.style.width = s.pct + '%';
    const lab = $('#lessonProgressLabel'); if (lab) lab.textContent = lesson.tasks.length ? `${s.done}/${s.total} tasks` : (s.complete ? 'Complete' : 'Not complete');
    const btn = $('#markComplete');
    if (btn) { btn.textContent = s.complete ? 'Completed ✓ (undo)' : 'Mark lesson complete'; btn.classList.toggle('primary', !s.complete); }
    for (const t of lesson.tasks) {
      const li = $(`#tasks li[data-task="${CSS.escape(t.id)}"]`);
      if (!li) continue;
      const on = !!progress.tasks[taskKey(lesson, t)];
      li.classList.toggle('checked', on);
      $('input', li).checked = on;
    }
  }
}

// ---------------------------------------------------------------- routing
function currentRoute() {
  const h = location.hash.replace(/^#\/?/, '');
  const m = /^lesson\/(.+)$/.exec(h);
  if (m) return { view: 'lesson', id: decodeURIComponent(m[1]) };
  return { view: 'overview' };
}
function renderRoute() {
  const r = currentRoute();
  if (r.view === 'lesson' && findLesson(r.id)) renderLesson(findLesson(r.id));
  else renderOverview();
  renderSidebar();
  $('#materialPane').scrollTop = 0;
}

// ---------------------------------------------------------------- markdown
marked.use({ gfm: true, breaks: false });

function hashStr(s) {
  let x = 5381;
  for (let i = 0; i < s.length; i++) x = ((x << 5) + x + s.charCodeAt(i)) | 0;
  return (x >>> 0).toString(36);
}

// ```quiz blocks:  "Q: question" / "- [ ] wrong" / "- [x] right" / "> explanation"
function parseQuiz(text) {
  const qs = [];
  let cur = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    let m;
    if ((m = /^Q:\s*(.+)$/.exec(line))) { cur = { q: m[1], options: [], explain: '' }; qs.push(cur); }
    else if (cur && (m = /^[-*]\s+\[( |x|X)\]\s+(.+)$/.exec(line))) cur.options.push({ text: m[2], correct: m[1] !== ' ' });
    else if (cur && line.startsWith('>')) cur.explain += (cur.explain ? ' ' : '') + line.replace(/^>\s?/, '');
    else if (cur) cur.q += ' ' + line;
  }
  return qs.filter((q) => q.options.length >= 2 && q.options.some((o) => o.correct));
}

function quizHTML(text, lessonId) {
  const qs = parseQuiz(text);
  const items = qs.map((q, i) => {
    const qid = `${lessonId}::q${hashStr(q.q)}`;
    const multi = q.options.filter((o) => o.correct).length > 1;
    const rec = progress.quiz[qid];
    return `<div class="qz ${rec ? (rec.ok ? 'answered right' : 'answered wrong') : ''}" data-qid="${esc(qid)}" data-multi="${multi ? 1 : 0}">
      <p class="qz-q"><span class="qz-n">${i + 1}</span>${marked.parseInline(q.q)}${multi ? ' <em class="qz-multi">(choose all that apply)</em>' : ''}</p>
      <div class="qz-opts">${q.options.map((o, j) => `<button type="button" class="qz-opt ${rec && o.correct ? 'is-correct' : ''}" data-i="${j}" data-correct="${o.correct ? 1 : 0}" ${rec ? 'disabled' : ''}>${marked.parseInline(o.text)}</button>`).join('')}</div>
      <div class="qz-foot">${multi ? `<button type="button" class="btn qz-check" ${rec ? 'hidden' : ''}>Check answer</button>` : ''}
        <span class="qz-verdict">${rec ? (rec.ok ? '✓ Correct' : '✗ Not quite') : ''}</span>
        <button type="button" class="btn ghost qz-retry" ${rec ? '' : 'hidden'}>Try again</button></div>
      <div class="qz-exp" ${rec ? '' : 'hidden'}>${q.explain ? marked.parseInline(q.explain) : ''}</div>
    </div>`;
  });
  const ids = qs.map((q) => `${lessonId}::q${hashStr(q.q)}`);
  const right = ids.filter((id) => progress.quiz[id] && progress.quiz[id].ok).length;
  return `<section class="quiz" data-qids="${esc(ids.join(' '))}">
    <div class="quiz-head"><span class="quiz-badge">Knowledge check</span><span class="quiz-score">${right}/${ids.length} correct</span></div>
    ${items.join('')}</section>`;
}

const CALLOUTS = { 'tip': 'tip', 'note': 'note', 'warning': 'warn', 'watch out': 'warn', 'common mistake': 'warn',
  'on the job': 'job', 'in the real world': 'job', 'interview': 'interview', 'free edition': 'fe', 'why it matters': 'note', 'try it': 'try' };

function renderMarkdown(md, lessonId = 'x') {
  const html = marked.parse(md);
  const box = document.createElement('div');
  box.innerHTML = html;
  // Callouts: a blockquote that starts with **Tip:**, **On the job:**, **Common mistake:** …
  for (const bq of $$('blockquote', box)) {
    const strong = bq.querySelector('p:first-child > strong:first-child');
    const key = strong && strong.textContent.replace(/[:.]\s*$/, '').trim().toLowerCase();
    if (key && CALLOUTS[key]) bq.classList.add('callout-' + CALLOUTS[key]);
  }
  // Code blocks get a header with Copy / Paste-into-Databricks buttons.
  for (const pre of $$('pre', box)) {
    const code = $('code', pre);
    const lang = ((code && code.className.match(/language-([\w+-]+)/)) || [])[1] || '';
    if (lang === 'quiz') { const d = document.createElement('div'); d.innerHTML = quizHTML(code.textContent, lessonId); pre.replaceWith(d.firstElementChild); continue; }
    if (lang === 'viz') { const d = document.createElement('div'); d.dataset.viz = code.textContent.trim(); pre.replaceWith(d); continue; }
    if (lang === 'setup-checks') { const d = document.createElement('div'); d.className = 'envcheck'; d.dataset.envcheck = '1'; pre.replaceWith(d); continue; }
    if (lang === 'mermaid') { const d = document.createElement('div'); d.className = 'diagram'; d.dataset.mermaid = code.textContent; pre.replaceWith(d); continue; }
    const wrap = document.createElement('div');
    wrap.className = 'code-block';
    wrap.innerHTML = `<div class="code-head"><span class="lang">${esc(lang || 'text')}</span>
      <span class="code-actions">
        <button class="code-btn" data-copy>Copy</button>
        ${api.isElectron ? '<button class="code-btn" data-paste title="Click into a notebook cell or the SQL editor in Databricks first">Paste into Databricks</button>' : ''}
      </span></div>`;
    pre.replaceWith(wrap);
    wrap.appendChild(pre);
  }
  // Links: ws:/path opens in the embedded workspace; http(s) links open in the system browser.
  for (const a of $$('a[href]', box)) {
    const href = a.getAttribute('href');
    // ws:/path → that path in your workspace; pane:https://… → any URL in the Databricks pane.
    const paneTarget = href.startsWith('ws:') ? (href.slice(3) || '/') : href.startsWith('pane:') ? href.slice(5) : null;
    if (paneTarget) { a.dataset.ws = paneTarget; a.classList.add('ws-link'); a.removeAttribute('href'); a.setAttribute('role', 'button'); a.tabIndex = 0; }
    else if (/^https?:/i.test(href)) { a.dataset.external = href; a.classList.add('ext-link'); }
  }
  // <details><summary>Hint</summary> locks the <details> right after it until the hint is opened.
  for (const hint of $$('details', box)) {
    const label = $('summary', hint);
    const solution = hint.nextElementSibling;
    if (!label || !/^hint\b/i.test(label.textContent.trim()) || !solution || !solution.matches('details')) continue;
    hint.dataset.hint = `${lessonId}::h${hashStr(hint.textContent)}`;
    if (progress.hints[hint.dataset.hint]) continue;
    solution.classList.add('locked');
    const lockedLabel = $('summary', solution);
    lockedLabel.setAttribute('aria-disabled', 'true');
    lockedLabel.insertAdjacentHTML('beforeend', '<span class="lock-note">🔒 Open the hint to unlock</span>');
  }
  for (const table of $$('table', box)) {
    const w = document.createElement('div');
    w.className = 'table-wrap';
    table.replaceWith(w); w.appendChild(table);
  }
  return box.innerHTML;
}

// Draw Mermaid diagrams and mount interactive widgets inside freshly rendered content.
let mermaidSeq = 0;
async function renderDiagrams(root) {
  if (!window.mermaid) return { ok: 0, failed: [] };
  let ok = 0; const failed = [];
  for (const el of $$('.diagram[data-mermaid]', root)) {
    try {
      const { svg } = await mermaid.render('mmd' + (++mermaidSeq), el.dataset.mermaid);
      el.innerHTML = svg;
      ok++;
    } catch (e) {
      failed.push(e.message ? e.message.slice(0, 120) : String(e));
      el.innerHTML = `<pre class="diagram-error">Diagram error: ${esc(e.message || e)}</pre>`;
    }
  }
  return { ok, failed };
}
function mountRich(root) {
  if (window.Viz) Viz.mountAll(root);
  renderDiagrams(root);
  for (const el of $$('[data-envcheck]', root)) mountEnvCheck(el);
  for (const el of $$('details[data-hint]', root)) mountHint(el);
}

// Keeps the solution after a hint closed until the hint has been opened once.
function mountHint(hint) {
  const solution = hint.nextElementSibling;
  const label = $('summary', solution);
  const isLocked = () => solution.classList.contains('locked');
  label.addEventListener('click', (e) => { if (isLocked()) e.preventDefault(); });   // Enter and Space also arrive as clicks
  hint.addEventListener('toggle', () => {
    if (!hint.open || !isLocked()) return;
    solution.classList.remove('locked');
    label.removeAttribute('aria-disabled');
    $('.lock-note', label).remove();
    progress.hints[hint.dataset.hint] = new Date().toISOString();
    save();
  });
}

function answerQuiz(qz, picked) {
  const opts = $$('.qz-opt', qz);
  const correct = opts.filter((o) => o.dataset.correct === '1').map((o) => +o.dataset.i).sort().join(',');
  const ok = picked.slice().sort().join(',') === correct;
  opts.forEach((o) => {
    o.disabled = true;
    if (o.dataset.correct === '1') o.classList.add('is-correct');
    if (picked.includes(+o.dataset.i) && o.dataset.correct !== '1') o.classList.add('is-wrong');
  });
  qz.classList.add('answered', ok ? 'right' : 'wrong');
  $('.qz-verdict', qz).textContent = ok ? '✓ Correct' : '✗ Not quite';
  $('.qz-exp', qz).hidden = false;
  $('.qz-retry', qz).hidden = false;
  const chk = $('.qz-check', qz); if (chk) chk.hidden = true;
  progress.quiz[qz.dataset.qid] = { ok, at: new Date().toISOString() };
  logActivity();
  save();
  updateQuizScore(qz.closest('.quiz'));
  renderTopbar();
}
function resetQuizQuestion(qz) {
  qz.classList.remove('answered', 'right', 'wrong');
  $$('.qz-opt', qz).forEach((o) => { o.disabled = false; o.classList.remove('is-correct', 'is-wrong', 'picked'); });
  $('.qz-verdict', qz).textContent = '';
  $('.qz-exp', qz).hidden = true;
  $('.qz-retry', qz).hidden = true;
  const chk = $('.qz-check', qz); if (chk) chk.hidden = false;
}
function updateQuizScore(quiz) {
  if (!quiz) return;
  const ids = quiz.dataset.qids.split(' ').filter(Boolean);
  const right = ids.filter((id) => progress.quiz[id] && progress.quiz[id].ok).length;
  $('.quiz-score', quiz).textContent = `${right}/${ids.length} correct`;
}
function quizTotals() {
  const ids = Object.keys(progress.quiz);
  return { answered: ids.length, right: ids.filter((k) => progress.quiz[k].ok).length };
}

// ---------------------------------------------------------------- setup checks (```setup-checks blocks)
// The main process runs read-only checks (envcheck.js): Git, GitHub, the Databricks CLI, VS Code.
// Passing checks tick the matching checklist items in the current lesson.
const ENV_ICON = { pass: '✓', warn: '!', fail: '✗', skip: '–', running: '' };
const ENV_TICKS = [   // checklist item (matched on its text) ← checks that must all pass
  { task: /commit name/i, checks: ['git', 'git-identity'] },
  { task: /public github repo/i, checks: ['github-repo', 'repo-layout'] },
  { task: /clone .*(computer|laptop)/i, checks: ['local-clone', 'repo-layout'] },
  { task: /databricks cli/i, checks: ['cli', 'cli-auth'] },
  { task: /vs code/i, checks: ['vscode', 'vscode-ext'] },
  { task: /git folder/i, checks: ['dbx-git-cred', 'dbx-git-folder'] },
];
let envLast = null;        // last result, kept while the app is open so revisiting the lesson is instant

function envRowHTML(c) {
  const fix = c.fix && c.status !== 'pass' ? `<div class="ec-fix">
      ${c.fix.text ? `<p>${esc(c.fix.text)}</p>` : ''}
      ${(c.fix.cmds || []).map((cmd) => `<div class="ec-cmd"><code>${esc(cmd)}</code><button class="code-btn" data-copy-text="${esc(cmd)}">Copy</button></div>`).join('')}
      ${c.fix.link ? `<p><a data-external="${esc(c.fix.link)}" class="ext-link">${esc(c.fix.link.replace(/^https:\/\//, ''))}</a></p>` : ''}
      ${c.fix.ws ? `<p><a data-ws="${esc(c.fix.ws)}" class="ws-link" role="button" tabindex="0">Open in Databricks</a></p>` : ''}
    </div>` : '';
  const link = c.url && c.status === 'pass' ? ` <a data-external="${esc(c.url)}" class="ext-link">open</a>` : '';
  return `<li class="ec-row ec-${c.status}"><span class="ec-icon" aria-label="${c.status}">${ENV_ICON[c.status] ?? ''}</span>
    <div class="ec-body"><div class="ec-title">${esc(c.title)}</div><div class="ec-detail">${esc(c.detail || '')}${link}</div>${fix}</div></li>`;
}

function envSummary(r) {
  const all = r.groups.flatMap((g) => g.checks);
  const n = (st) => all.filter((c) => c.status === st).length;
  const parts = [`${n('pass')}/${all.length} passing`, n('fail') && `${n('fail')} to fix`, n('warn') && `${n('warn')} to look at`].filter(Boolean);
  return parts.join(' · ');
}

function renderEnvCheck(el, r, running) {
  const head = `<div class="ec-head"><span class="ec-badge">Setup check</span>
      <span class="ec-summary">${running ? 'Checking your computer, GitHub and Databricks…' : r ? esc(envSummary(r)) : ''}</span>
      <button class="btn ${r ? 'ghost' : 'primary'} ec-run" ${running ? 'disabled' : ''}>${running ? '<span class="ec-spin"></span>Checking' : r ? 'Re-run checks' : 'Run checks'}</button></div>
    <div class="ec-inputs">
      <label>GitHub username <input class="ec-user" placeholder="${esc((r && r.detectedGithubUser) || 'auto-detected from gh')}" value="${esc(S().githubUser)}" spellcheck="false" /></label>
      <label>Local clone folder <input class="ec-path" placeholder="searched automatically" value="${esc(S().portfolioPath)}" spellcheck="false" /></label>
    </div>`;
  if (!r) {
    el.innerHTML = head + `<p class="muted small ec-intro">Looks at Git, GitHub, the Databricks CLI, VS Code and your workspace’s Git folders.
      It only reads things (versions, settings, sign-in status) and changes nothing.</p>`;
    return;
  }
  el.innerHTML = head + r.groups.map((g) => `<div class="ec-group"><h4>${esc(g.title)}</h4><ul>${g.checks.map(envRowHTML).join('')}</ul></div>`).join('') +
    `<p class="muted small ec-foot">Checked ${new Date(r.ranAt).toLocaleTimeString()} in ${(r.ms / 1000).toFixed(1)} s. Fix something, then re-run.</p>`;
}

function autoTickFromChecks(r) {
  const route = currentRoute();
  const lesson = route.view === 'lesson' && findLesson(route.id);
  if (!lesson) return 0;
  const status = Object.fromEntries(r.groups.flatMap((g) => g.checks).map((c) => [c.id, c.status]));
  let ticked = 0;
  for (const rule of ENV_TICKS) {
    if (!rule.checks.every((id) => status[id] === 'pass')) continue;
    const t = lesson.tasks.find((x) => rule.task.test(x.text));
    if (t && !progress.tasks[taskKey(lesson, t)]) { setTask(lesson, t, true); ticked++; }
  }
  if (ticked) {
    refreshProgressUI(lesson);
    for (const li of $$('#tasks li', $('#material'))) {
      const on = !!progress.tasks[`${lesson.id}::${li.dataset.task}`];
      li.classList.toggle('checked', on); $('input', li).checked = on;
    }
  }
  return ticked;
}

async function runEnvCheck(el) {
  renderEnvCheck(el, envLast, true);
  try {
    envLast = await api.checkEnvironment({ workspaceUrl: S().workspaceUrl, githubUser: S().githubUser, portfolioPath: S().portfolioPath });
  } catch (e) {
    el.innerHTML = `<div class="callout warn-box">Setup check failed to run: ${esc(e.message || e)}</div>`;
    return;
  }
  if (el.isConnected) renderEnvCheck(el, envLast, false);
  const n = autoTickFromChecks(envLast);
  if (n) toast(`Ticked ${n} checklist item${n === 1 ? '' : 's'} from passing checks`);
}

function mountEnvCheck(el) {
  if (!api.checkEnvironment) {
    el.innerHTML = `<div class="ec-head"><span class="ec-badge">Setup check</span></div>
      <p class="muted small">The setup check runs in the desktop app (<code>npm start</code>), where it can look at your installed tools.</p>`;
    return;
  }
  el.addEventListener('click', (e) => {
    if (e.target.closest('.ec-run')) { runEnvCheck(el); return; }
    const cp = e.target.closest('[data-copy-text]');
    if (cp) { e.stopPropagation(); api.copyText(cp.dataset.copyText); cp.textContent = 'Copied'; setTimeout(() => (cp.textContent = 'Copy'), 1200); }
  });
  el.addEventListener('change', (e) => {
    if (e.target.matches('.ec-user')) { S().githubUser = e.target.value.trim(); save(); }
    if (e.target.matches('.ec-path')) { S().portfolioPath = e.target.value.trim(); save(); }
  });
  el.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('.ec-inputs input')) { e.target.dispatchEvent(new Event('change', { bubbles: true })); runEnvCheck(el); } });
  renderEnvCheck(el, envLast, false);
  if (!envLast) runEnvCheck(el);   // first visit: check straight away
}

// ---------------------------------------------------------------- lesson view
function lessonNeighbors(lesson) {
  const vis = visibleLessons();
  const i = vis.findIndex((l) => l.id === lesson.id);
  return { prev: vis[i - 1] || null, next: vis[i + 1] || null };
}

function lessonHTML(lesson) {
  const phase = curriculum.find((p) => p.id === lesson.phaseId);
  const s = lessonStatus(lesson);
  const { prev, next } = lessonNeighbors(lesson);
  const meta = [
    lesson.week !== null ? `Week ${lesson.week}` : null,
    lesson.minutes ? `~${lesson.minutes >= 60 ? (lesson.minutes / 60).toFixed(lesson.minutes % 60 ? 1 : 0) + ' h' : lesson.minutes + ' min'}` : null,
  ].filter(Boolean);
  return `
    <div class="crumbs"><a href="#/">Overview</a> <span>/</span> ${esc(phase.title)} <span>·</span> ${esc(phase.weeks)}</div>
    <h1>${esc(lesson.title)}</h1>
    <div class="lesson-meta">
      <span class="tag t-${esc(lesson.type)}">${esc(TYPE_LABEL[lesson.type] || lesson.type)}</span>
      ${lesson.track ? `<span class="tag t-track">${esc(TRACKS[lesson.track])}</span>` : ''}
      ${meta.map((m) => `<span class="meta-item">${esc(m)}</span>`).join('')}
      <span class="lesson-progress"><span class="bar"><span id="lessonFill" style="width:${s.pct}%"></span></span>
        <span id="lessonProgressLabel">${lesson.tasks.length ? `${s.done}/${s.total} tasks` : (s.complete ? 'Complete' : 'Not complete')}</span></span>
    </div>
    ${lesson.workspace.length ? `<div class="ws-quick"><span class="muted small">Open in Databricks:</span>
      ${lesson.workspace.map((w) => `<button class="chip ws-chip" data-ws="${esc(w.path)}">${esc(w.label)} ↗</button>`).join('')}</div>` : ''}
    <article class="md">${renderMarkdown(lesson.body, lesson.id)}</article>
    ${lesson.tasks.length ? `
      <section class="checklist" id="tasks">
        <h2>Checklist</h2>
        <p class="muted small">Tick these off as you do them in the Databricks pane. They drive your progress.</p>
        <ul>${lesson.tasks.map((t) => {
          const on = !!progress.tasks[taskKey(lesson, t)];
          return `<li data-task="${esc(t.id)}" class="${on ? 'checked' : ''}"><label>
            <input type="checkbox" ${on ? 'checked' : ''} data-task-id="${esc(t.id)}" />
            <span>${marked.parseInline(t.text)}</span></label></li>`;
        }).join('')}</ul>
      </section>` : ''}
    <section class="notes">
      <h2>Your notes</h2>
      <textarea id="lessonNotes" placeholder="What clicked, what broke, what to ask about in an interview… (saved automatically)">${esc(progress.notes[lesson.id] || '')}</textarea>
    </section>
    <footer class="lesson-foot">
      ${prev ? `<a class="btn ghost" href="#/lesson/${encodeURIComponent(prev.id)}">← ${esc(prev.title)}</a>` : '<span></span>'}
      <button class="btn ${s.complete ? '' : 'primary'}" id="markComplete">${s.complete ? 'Completed ✓ (undo)' : 'Mark lesson complete'}</button>
      ${next ? `<a class="btn ghost" href="#/lesson/${encodeURIComponent(next.id)}">${esc(next.title)} →</a>` : '<span></span>'}
    </footer>`;
}

function renderLesson(lesson) {
  if (!isVisible(lesson)) { S().track = lesson.track; applyLayout(); }
  S().lastLesson = lesson.id;
  save();
  const root = $('#material');
  root.innerHTML = lessonHTML(lesson);
  renderSidebar.scrollActive = true;
  mountRich(root);

  $$('#tasks input[type=checkbox]', root).forEach((cb) => {
    cb.addEventListener('change', () => setTask(lesson, lesson.tasks.find((t) => t.id === cb.dataset.taskId), cb.checked));
  });
  const notes = $('#lessonNotes', root);
  const saveNotes = debounce(() => {
    const v = notes.value;
    if (v.trim()) progress.notes[lesson.id] = v; else delete progress.notes[lesson.id];
    save();
  }, 400);
  notes.addEventListener('input', saveNotes);
  $('#markComplete', root).addEventListener('click', () => {
    const on = !lessonStatus(lesson).complete;
    setLessonComplete(lesson, on);
    refreshProgressUI(lesson);
    if (on) toast(`Lesson complete: ${lesson.title}`);
  });
}

// ---------------------------------------------------------------- overview / dashboard
function scheduleInfo() {
  const start = S().startDate || todayKey();
  const days = Math.max(0, daysBetween(start, todayKey()));
  const lastWeek = Math.max(12, ...allLessons().map((l) => l.week ?? 0));
  const week = Math.min(lastWeek, Math.floor(days / 7));
  const vis = visibleLessons();
  const due = vis.filter((l) => l.week !== null && l.week < week);
  const behind = due.filter((l) => !lessonStatus(l).complete);
  return { week, days, behind, dueCount: due.length };
}

function heatmapHTML() {
  const cells = [];
  const end = new Date();
  const startDay = new Date(end); startDay.setDate(end.getDate() - 7 * 12 + 1);
  startDay.setDate(startDay.getDate() - startDay.getDay()); // align to Sunday
  for (let d = new Date(startDay); d <= end; d.setDate(d.getDate() + 1)) {
    const k = todayKey(d);
    const n = progress.activity[k] || 0;
    const lvl = n === 0 ? 0 : n < 3 ? 1 : n < 6 ? 2 : n < 10 ? 3 : 4;
    cells.push(`<span class="hm l${lvl}" title="${k}: ${n} action${n === 1 ? '' : 's'}"></span>`);
  }
  return `<div class="heatmap">${cells.join('')}</div>`;
}

function renderOverview() {
  const vis = visibleLessons();
  const a = aggregate(vis);
  const sch = scheduleInfo();
  const nxt = nextLesson();
  const activeDays = Object.keys(progress.activity).length;
  const projects = vis.filter((l) => l.type === 'project');
  const pace = sch.behind.length === 0
    ? `<span class="good">On pace</span>`
    : `<span class="warn">${sch.behind.length} lesson${sch.behind.length === 1 ? '' : 's'} behind</span>`;

  $('#material').innerHTML = `
    <div class="overview">
      <div class="ov-head">
        <div>
          <div class="crumbs">${Math.max(12, ...allLessons().map((l) => l.week ?? 0))}-week Databricks plan · ${esc(TRACKS[S().track])} track</div>
          <h1>${a.pct === 0 ? 'Let’s get you started' : a.pct === 100 ? 'Plan complete' : 'Keep going'}</h1>
          <p class="muted">Every phase ends with something you can show in an interview. Read on the left, build on the right, tick tasks off as you go.</p>
        </div>
        <div class="ring" style="--p:${a.pct}"><span>${a.pct}%</span></div>
      </div>

      ${nxt ? `<a class="continue" href="#/lesson/${encodeURIComponent(nxt.id)}">
        <span class="muted small">${lessonStatus(nxt).done ? 'Continue' : 'Up next'} · Week ${nxt.week ?? '–'}</span>
        <strong>${esc(nxt.title)}</strong>
        <span class="go">Open lesson →</span></a>` : ''}

      <div class="stats">
        <div class="stat"><b>${a.complete}<small>/${a.lessons}</small></b><span>lessons done</span></div>
        <div class="stat"><b>${a.done}<small>/${a.total}</small></b><span>tasks done</span></div>
        <div class="stat"><b>Week ${sch.week}</b><span>${pace}</span></div>
        <div class="stat"><b>${streak()}<small> day${streak() === 1 ? '' : 's'}</small></b><span>streak · ${activeDays} active</span></div>
        <div class="stat"><b>${quizTotals().right}<small>/${quizTotals().answered}</small></b><span>quiz answers correct</span></div>
      </div>

      ${sch.behind.length ? `<div class="callout warn-box"><b>Catch up:</b> ${sch.behind.slice(0, 4).map((l) => `<a href="#/lesson/${encodeURIComponent(l.id)}">${esc(l.title)}</a>`).join(' · ')}${sch.behind.length > 4 ? ` and ${sch.behind.length - 4} more` : ''}</div>` : ''}

      <h2>Phases</h2>
      <div class="phase-grid">
        ${curriculum.map((p) => {
          const ls = p.lessons.filter(isVisible);
          if (!ls.length) return '';
          const pa = aggregate(ls);
          const first = ls.find((l) => !lessonStatus(l).complete) || ls[0];
          return `<a class="phase-card ${pa.pct === 100 ? 'done' : ''}" href="#/lesson/${encodeURIComponent(first.id)}">
            <div class="pc-top"><span class="muted small">${esc(p.weeks)}</span><span class="pc-pct">${pa.pct}%</span></div>
            <strong>${esc(p.title)}</strong>
            <p>${esc(p.summary)}</p>
            <div class="bar"><span style="width:${pa.pct}%"></span></div>
            <span class="muted small">${pa.complete}/${pa.lessons} lessons</span>
          </a>`;
        }).join('')}
      </div>

      <div class="two-col">
        <section>
          <h2>Portfolio projects</h2>
          <ul class="proj-list">
            ${projects.map((l) => {
              const s = lessonStatus(l);
              return `<li><a href="#/lesson/${encodeURIComponent(l.id)}">${statusIcon(s)}<span>${esc(l.title)}</span><span class="muted small">${s.done}/${s.total}</span></a></li>`;
            }).join('')}
          </ul>
        </section>
        <section>
          <h2>Activity <span class="muted small">last 12 weeks</span></h2>
          ${heatmapHTML()}
        </section>
      </div>

      <section class="ws-status">
        <h2>Databricks connection</h2>
        ${S().workspaceUrl
          ? `<p>Workspace: <code>${esc(S().workspaceUrl)}</code> <button class="chip ws-chip" data-ws="/">Open ↗</button></p>`
          : `<p class="muted">Not connected yet. Sign in (or create a free account) in the Databricks pane. Your workspace URL is picked up automatically. Start with <a href="#/lesson/w0-free-edition">Create your Free Edition workspace</a>.</p>`}
      </section>
    </div>`;
}

// ---------------------------------------------------------------- workspace pane
function workspaceOriginOf(url) {
  try {
    const u = new URL(url);
    if (u.protocol === 'https:' && WORKSPACE_HOST.test(u.hostname) && !NON_WORKSPACE_SUBDOMAIN.test(u.hostname)) return u.origin;
  } catch { /* ignore */ }
  return null;
}

function onWorkspaceNavigated(url) {
  const input = $('#wsUrl');
  if (document.activeElement !== input) input.value = url;
  const origin = workspaceOriginOf(url);
  const btn = $('#wsSaveHome');
  if (!origin) { btn.hidden = true; return; }
  const hint = $('#googleHint'); if (hint) hint.remove();   // signed in: the hint is no longer needed
  if (!S().workspaceUrl) {
    S().workspaceUrl = origin;
    autoTickSignIn();
    save();
    toast(`Connected to ${new URL(origin).hostname}`);
    if (currentRoute().view === 'overview') renderOverview();
    btn.hidden = true;
  } else {
    btn.hidden = origin === S().workspaceUrl;
    btn.dataset.origin = origin;
  }
}

// Signing in completes a Week 0 task automatically.
function autoTickSignIn() {
  const l = findLesson('w0-free-edition');
  const t = l && l.tasks.find((x) => x.id === 'signed-in');
  if (t && !progress.tasks[taskKey(l, t)]) setTask(l, t, true);
}

function goWorkspace(pathOrUrl) {
  let url = pathOrUrl;
  if (!/^https?:/i.test(url)) {
    if (!S().workspaceUrl) { toast('Sign in to Databricks first. Your workspace URL is saved automatically.', 4000); return; }
    url = S().workspaceUrl.replace(/\/$/, '') + (url.startsWith('/') ? url : '/' + url);
  }
  if (S().view === 'material') { S().view = 'both'; applyLayout(); save(); }
  loadInPane(url);
}

function loadInPane(url) {
  if (!webview) return;
  if (api.isElectron) webview.loadURL(url).catch(() => {});
  else webview.src = url;
  $('#wsUrl').value = url;
}

function initWorkspace() {
  const container = $('#wsContainer');
  const start = S().workspaceUrl || S().homeUrl;

  if (api.isElectron) {
    webview = document.createElement('webview');
    webview.setAttribute('partition', 'persist:databricks');
    webview.setAttribute('allowpopups', '');
    webview.setAttribute('src', start);
    container.appendChild(webview);

    const spinner = $('#wsSpinner');
    webview.addEventListener('did-start-loading', () => { spinner.hidden = false; });
    webview.addEventListener('did-stop-loading', () => { spinner.hidden = true; });
    webview.addEventListener('did-navigate', (e) => {
      if (/(^|\.)accounts\.google\.com$/i.test(new URL(e.url).hostname)) showGoogleHint();
      onWorkspaceNavigated(e.url);
    });
    if (api.onGoogleBlocked) api.onGoogleBlocked(showGoogleHint);
    webview.addEventListener('did-navigate-in-page', (e) => { if (e.isMainFrame) onWorkspaceNavigated(e.url); });
    webview.addEventListener('did-fail-load', (e) => {
      if (!e.isMainFrame || e.errorCode === -3) return; // -3 = aborted (normal during redirects)
      showWsError(`Couldn’t load ${e.validatedURL || 'the page'} (${e.errorDescription || e.errorCode}).`);
    });
    webview.addEventListener('dom-ready', () => hideWsError(), { once: false });
  } else {
    const note = document.createElement('div');
    note.className = 'ws-banner';
    note.innerHTML = `<b>You’re viewing this in a regular browser.</b> Databricks blocks being embedded in web pages, so sign-in won’t work here.
      Run the desktop app with <code>npm start</code> for the embedded, signed-in workspace, or
      <a href="#" id="wsPopout">open Databricks in a new window</a>.`;
    container.appendChild(note);
    webview = document.createElement('iframe');
    webview.src = start;
    container.appendChild(webview);
    $('#wsPopout').addEventListener('click', (e) => { e.preventDefault(); api.openExternal(webview.src); });
  }
  $('#wsUrl').value = start;

  $('#wsBack').onclick = () => api.isElectron && webview.canGoBack() && webview.goBack();
  $('#wsForward').onclick = () => api.isElectron && webview.canGoForward() && webview.goForward();
  $('#wsReload').onclick = () => (api.isElectron ? webview.reload() : (webview.src = webview.src));
  $('#wsHome').onclick = () => loadInPane(S().workspaceUrl || S().homeUrl);
  $('#wsExternal').onclick = () => api.openExternal(api.isElectron ? webview.getURL() : webview.src);
  $('#wsShortcuts').onchange = (e) => { if (e.target.value) goWorkspace(e.target.value); e.target.value = ''; };
  $('#wsUrl').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const v = e.target.value.trim();
    if (!v) return;
    if (v.startsWith('/')) goWorkspace(v);
    else loadInPane(/^https?:\/\//i.test(v) ? v : 'https://' + v);
    e.target.blur();
  });
  $('#wsSaveHome').onclick = (e) => {
    S().workspaceUrl = e.currentTarget.dataset.origin;
    e.currentTarget.hidden = true;
    save();
    toast('Workspace saved');
  };
}

// Google blocks sign-in inside embedded browsers, so point people to email sign-in.
function showGoogleHint() {
  if ($('#googleHint')) return;
  const box = document.createElement('div');
  box.id = 'googleHint';
  box.className = 'ws-banner';
  box.innerHTML = `<b>Google doesn’t allow signing in inside apps.</b> Use <b>Continue with email</b> with the same address instead:
    Databricks emails you a one-time code, and this app keeps you signed in afterwards.
    <div class="row" style="margin-top:8px"><button class="btn primary" id="hintBack">Back to sign-in</button>
    <button class="btn ghost" id="hintClose">Dismiss</button></div>`;
  $('#wsContainer').prepend(box);
  $('#hintBack').onclick = () => { box.remove(); loadInPane(S().homeUrl); };
  $('#hintClose').onclick = () => box.remove();
}

function showWsError(msg) {
  let box = $('#wsError');
  if (!box) {
    box = document.createElement('div');
    box.id = 'wsError';
    box.className = 'ws-error';
    $('#wsContainer').appendChild(box);
  }
  box.innerHTML = `<p>${esc(msg)}</p><p class="muted small">Check your internet connection, then retry.</p>
    <div class="row"><button class="btn primary" id="wsRetry">Retry</button> <button class="btn ghost" id="wsSignin">Go to sign-in page</button></div>`;
  $('#wsRetry').onclick = () => { hideWsError(); webview.reload(); };
  $('#wsSignin').onclick = () => { hideWsError(); loadInPane(S().homeUrl); };
}
function hideWsError() { const b = $('#wsError'); if (b) b.remove(); }

// ---------------------------------------------------------------- settings
async function openSettings() {
  const d = $('#settingsDialog');
  $('#setWorkspace').value = S().workspaceUrl;
  $('#setHome').value = S().homeUrl;
  $('#setStart').value = S().startDate;
  $('#setTheme').value = S().theme;
  $('#setMotion').value = S().motion || 'on';
  $('#progressPath').textContent = await api.progressPath();
  d.showModal();
  refreshUpdateStatus();
}

// ---------------------------------------------------------------- app updates
function describeUpdate(u) {
  if (!u) return '';
  if (!u.ok) return `Version ${u.current}. ${u.error}`;
  if (!u.available) return `Version ${u.current} — up to date.`;
  return `Version ${u.latest} is available (you have ${u.current}).` + (u.canInstall && !u.canInstall.ok ? ' ' + u.canInstall.reason : '');
}
function showUpdatePill(u) {
  const b = $('#updateBtn');
  if (!b || !u || !u.available) return;
  b.textContent = `Update to v${u.latest}`;
  b.hidden = false;
}
async function refreshUpdateStatus() {
  if (!api.checkForUpdates) { $('#updateStatus').textContent = 'Updates are available in the desktop app.'; $('#setCheckUpdates').hidden = true; return; }
  $('#updateStatus').textContent = 'Checking for updates…';
  const u = await api.checkForUpdates();
  $('#updateStatus').textContent = describeUpdate(u);
  $('#setInstallUpdate').hidden = !(u.available && u.canInstall && u.canInstall.ok);
  showUpdatePill(u);
}
function initUpdates() {
  if (!api.checkForUpdates) return;
  api.onUpdateAvailable(showUpdatePill);
  $('#updateBtn').onclick = () => api.installUpdate();
  $('#setCheckUpdates').onclick = refreshUpdateStatus;
  $('#setInstallUpdate').onclick = () => api.installUpdate();
}
function initSettings() {
  const d = $('#settingsDialog');
  initUpdates();
  $('#settingsBtn').onclick = openSettings;
  d.addEventListener('close', () => {
    const ws = $('#setWorkspace').value.trim();
    S().workspaceUrl = ws ? (workspaceOriginOf(ws) || ws.replace(/\/$/, '')) : '';
    S().homeUrl = $('#setHome').value.trim() || defaultProgress().settings.homeUrl;
    S().startDate = $('#setStart').value || todayKey();
    S().theme = $('#setTheme').value;
    S().motion = $('#setMotion').value;
    applyTheme();
    save();
    renderRoute();
  });
  $('#setExport').onclick = async () => {
    const where = await api.exportProgress(progress);
    if (where) toast('Exported to ' + where, 4000);
  };
  $('#setImport').onclick = async () => {
    try {
      const data = await api.importProgress();
      if (!data) return;
      if (!data.tasks || !data.settings) throw new Error('That file doesn’t look like a progress export.');
      progress = normalizeProgress(data);
      await saveNow();
      d.close();
      applyTheme(); applyLayout(); renderTopbar(); renderRoute();
      toast('Progress imported');
    } catch (e) { toast('Import failed: ' + e.message, 5000); }
  };
  $('#setReset').onclick = async () => {
    if (!confirm('Reset all progress, notes and activity? Your settings are kept. This cannot be undone. Export first if you want a backup.')) return;
    const keep = progress.settings;
    progress = defaultProgress();
    progress.settings = { ...keep, lastLesson: null };
    await saveNow();
    d.close();
    renderTopbar(); renderRoute();
    toast('Progress reset');
  };
  $('#setSignOut').onclick = async () => {
    if (!api.isElectron) { toast('Only available in the desktop app'); return; }
    if (!confirm('Sign out of Databricks in this app? This clears its cookies and cached data for the embedded pane.')) return;
    await api.clearDatabricksSession();
    loadInPane(S().homeUrl);
    toast('Signed out');
  };
}

// ---------------------------------------------------------------- global events
function initEvents() {
  window.addEventListener('hashchange', renderRoute);
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { applyTheme(); renderRoute(); });

  $('#toggleSidebar').onclick = () => { S().sidebar = !S().sidebar; applyLayout(); save(); };
  $('#swapBtn').onclick = () => { S().swapped = !S().swapped; applyLayout(); save(); };
  $$('.seg button').forEach((b) => (b.onclick = () => { S().view = b.dataset.view; applyLayout(); save(); }));
  $('#trackSelect').onchange = (e) => {
    S().track = e.target.value;
    save();
    const r = currentRoute();
    const l = r.view === 'lesson' && findLesson(r.id);
    if (l && !isVisible(l)) location.hash = '#/';
    renderTopbar(); renderRoute();
    toast(`Track: ${TRACKS[S().track]}`);
  };

  $('#sidebar').addEventListener('click', (e) => {
    const t = e.target.closest('[data-toggle-phase]');
    if (!t) return;
    const id = t.dataset.togglePhase;
    S().collapsed[id] = !S().collapsed[id];
    save();
    renderSidebar();
  });

  // Delegated handlers for content inside the material pane.
  $('#material').addEventListener('click', async (e) => {
    const opt = e.target.closest('.qz-opt');
    if (opt && !opt.disabled) {
      const qz = opt.closest('.qz');
      if (qz.dataset.multi === '1') { opt.classList.toggle('picked'); return; }
      answerQuiz(qz, [+opt.dataset.i]);
      return;
    }
    if (e.target.closest('.qz-check')) {
      const qz = e.target.closest('.qz');
      const picked = $$('.qz-opt.picked', qz).map((o) => +o.dataset.i);
      if (!picked.length) { toast('Pick at least one answer'); return; }
      answerQuiz(qz, picked);
      return;
    }
    if (e.target.closest('.qz-retry')) { resetQuizQuestion(e.target.closest('.qz')); return; }
    const ws = e.target.closest('[data-ws]');
    if (ws) { e.preventDefault(); goWorkspace(ws.dataset.ws); return; }
    const ext = e.target.closest('[data-external]');
    if (ext) { e.preventDefault(); api.openExternal(ext.dataset.external); return; }
    const copy = e.target.closest('[data-copy]');
    const paste = e.target.closest('[data-paste]');
    if (copy || paste) {
      const code = e.target.closest('.code-block').querySelector('code').textContent.replace(/\n$/, '');
      await api.copyText(code);
      if (copy) { copy.textContent = 'Copied'; setTimeout(() => (copy.textContent = 'Copy'), 1200); return; }
      if (S().view === 'material') { S().view = 'both'; applyLayout(); }
      webview.focus();
      webview.paste();
      toast('Pasted into the focused Databricks editor (also on your clipboard)');
    }
  });
  $('#material').addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('a.ws-link')) { e.preventDefault(); goWorkspace(e.target.dataset.ws); }
  });

  document.addEventListener('keydown', (e) => {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === 'b') { e.preventDefault(); $('#toggleSidebar').click(); }
    if (e.altKey && (e.key === 'ArrowRight' || e.key === 'ArrowLeft') && !e.target.matches('input, textarea')) {
      const r = currentRoute();
      const l = r.view === 'lesson' && findLesson(r.id);
      const target = l ? lessonNeighbors(l)[e.key === 'ArrowRight' ? 'next' : 'prev'] : (e.key === 'ArrowRight' ? nextLesson() : null);
      if (target) location.hash = '#/lesson/' + encodeURIComponent(target.id);
    }
  });

  window.addEventListener('beforeunload', () => { api.saveProgress(progress); });
}

// ---------------------------------------------------------------- self-test (used by `npm run smoke`)
window.__studioSelfTest = async () => {
  const failures = [];
  let checkboxes = 0, codeBlocks = 0, quizQuestions = 0, vizOk = 0, diagramsOk = 0, minutes = 0;
  const vizFailed = [], diagramFailed = [];
  const holder = document.createElement('div');
  holder.style.cssText = 'position:absolute;left:-10000px;top:0;width:900px';
  document.body.appendChild(holder);
  for (const l of allLessons()) {
    try {
      holder.innerHTML = lessonHTML(l);
      minutes += l.minutes || 0;
      checkboxes += $$('#tasks input', holder).length;
      codeBlocks += $$('.code-block', holder).length;
      quizQuestions += $$('.qz', holder).length;
      if ($$('.quiz', holder).some((q) => !$('.qz', q))) failures.push(l.id + ': empty quiz block');
      if (!$('h1', holder)) failures.push(l.id + ': no title');
      const v = Viz.mountAll(holder);
      vizOk += v.ok; v.failed.forEach((n) => vizFailed.push(`${l.id}: ${n}`));
      const d = await renderDiagrams(holder);
      diagramsOk += d.ok; d.failed.forEach((m) => diagramFailed.push(`${l.id}: ${m}`));
    } catch (e) { failures.push(l.id + ': ' + e.message); }
  }
  holder.parentNode.removeChild(holder);
  const ids = allLessons().map((l) => l.id);
  const dupes = ids.filter((id, i) => ids.indexOf(id) !== i);
  return {
    phases: curriculum.length,
    lessons: ids.length,
    visibleLessons: visibleLessons().length,
    tasks: allLessons().reduce((n, l) => n + l.tasks.length, 0),
    renderedCheckboxes: checkboxes,
    codeBlocks,
    duplicateIds: dupes,
    renderFailures: failures,
    quizQuestions, vizOk, vizFailed, diagramsOk, diagramFailed,
    hours: Math.round(minutes / 60),
    widgetsRegistered: Object.keys(Viz.registry),
    sidebarLinks: $$('#sidebar .lesson-link').length,
    materialHeading: ($('#material h1') || {}).textContent || null,
    isElectron: !!api.isElectron,
    hasWebview: !!$('#wsContainer webview'),
  };
};

// ---------------------------------------------------------------- boot
(async function boot() {
  try {
    progress = normalizeProgress(await api.loadProgress());
    applyTheme();
    applyLayout();
    curriculum = await window.StudioContent.loadCurriculum();
    initDivider();
    initEvents();
    initSettings();
    initWorkspace();
    renderTopbar();
    renderRoute();
    if (!location.hash && S().lastLesson && findLesson(S().lastLesson)) {
      location.hash = '#/lesson/' + encodeURIComponent(S().lastLesson);
    }
  } catch (e) {
    console.error(e);
    $('#material').innerHTML = `<div class="callout warn-box"><b>Couldn’t start:</b> ${esc(e.message)}</div>`;
  }
})();

// Show "v2.0.0 · updated 18 Dec 2026 14:05" in the top bar and window title.
(async () => {
  const el = document.getElementById('appVersion');
  if (!el || !window.studio?.appVersion) return;
  const { version, updated } = await window.studio.appVersion();
  const when = new Date(updated).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  el.textContent = `v${version} · updated ${when}`;
  el.title = `Version ${version}. Lesson and app files last changed ${when}.`;
  document.title = `Bitstep Learning v${version}`;
})();
