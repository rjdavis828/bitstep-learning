// Pipeline & platform visuals: Auto Loader, streaming checkpoints, watermarks, job DAGs, UC permissions.
'use strict';

(function () {
  const { h, flip, frame, btn, register, sleep } = window.Viz;

  // ------------------------------------------------------------------ auto-loader
  register('auto-loader', (host) => {
    const { stage, caption, controls } = frame(host, 'Auto Loader: only new files, tracked in a checkpoint', 'land files, then run');
    let files, seen, bronzeRows, schema, pendingEvolution, n;
    function reset() { files = []; seen = new Set(); bronzeRows = 0; schema = ['order_id', 'customer_id', 'amount', '_rescued_data']; pendingEvolution = false; n = 0; }
    reset();
    function land(newCol) {
      n++;
      files.push({ name: `orders_${String(n).padStart(3, '0')}.json`, rows: 40 + ((n * 37) % 60), newCol });
      caption.innerHTML = newCol
        ? 'This file has a <b>new field</b> <code>coupon_code</code> the stream has never seen.'
        : 'A new file landed in the volume. Nothing happens yet: with <code>availableNow</code> the stream only runs when you (or a job) start it.';
      render();
    }
    async function run() {
      const todo = files.filter((f) => !seen.has(f.name));
      if (!todo.length) { caption.innerHTML = 'Run finished immediately: <b>0 new files</b>. The checkpoint remembers everything already ingested, so reruns are safe (idempotent).'; return; }
      const evo = todo.find((f) => f.newCol && !schema.includes('coupon_code'));
      if (evo && !pendingEvolution) {
        pendingEvolution = true;
        schema = [...schema.slice(0, -1), 'coupon_code', '_rescued_data'];
        caption.innerHTML = '<b>Stream stopped</b> with <code>UnknownFieldException</code>. In the default <code>addNewColumns</code> mode, Auto Loader records the new column in the schema location and <b>fails on purpose</b> so you notice. <b>Run again</b> and it continues with the new schema. (Jobs handle this with an automatic retry.)';
        render('err');
        return;
      }
      pendingEvolution = false;
      for (const f of todo) {
        seen.add(f.name);
        bronzeRows += f.rows;
        render();
        await sleep(450);
      }
      caption.innerHTML = `Ingested <b>${todo.length} new file(s)</b>. Each is recorded in the checkpoint (a RocksDB key-value store), so the next run skips it.`;
    }
    function render(state) {
      flip(stage, () => {
        stage.innerHTML = '';
        stage.append(h('div', { class: 'al-cols' },
          h('div', { class: 'al-box' }, h('div', { class: 'sk-label' }, '/Volumes/…/landing/orders/'),
            files.length ? files.map((f) => h('div', { class: 'al-file ' + (seen.has(f.name) ? 'done' : 'new') + (f.newCol ? ' evo' : ''), 'data-k': f.name },
              h('span', {}, '📄 ' + f.name), h('em', {}, seen.has(f.name) ? 'ingested' : 'new'))) : h('div', { class: 'muted small' }, 'empty: land a file')),
          h('div', { class: 'al-box' }, h('div', { class: 'sk-label' }, 'checkpoint · files seen'),
            [...seen].map((s) => h('div', { class: 'al-seen', 'data-k': 'seen-' + s }, '✓ ' + s)),
            h('div', { class: 'sk-label', style: { marginTop: '10px' } }, 'schema location'),
            h('div', { class: 'al-schema' + (state === 'err' ? ' err' : '') }, schema.map((c) => h('code', {}, c)))),
          h('div', { class: 'al-box' }, h('div', { class: 'sk-label' }, 'bronze.orders_raw'),
            h('div', { class: 'al-count' }, h('b', {}, String(bronzeRows)), ' rows'),
            h('div', { class: 'small muted' }, `${seen.size} file(s) ingested`))));
      });
    }
    controls.append(btn('Land a file', () => land(false)), btn('Land file with new column', () => land(true)),
      btn('Run stream (availableNow)', run, 'primary'), btn('Reset', () => { reset(); caption.innerHTML = 'Empty landing folder.'; render(); }));
    caption.innerHTML = 'Land a couple of files, run the stream, then land more and run again.';
    render();
  });

  // ------------------------------------------------------------------ streaming-checkpoint
  register('streaming-checkpoint', (host) => {
    const { stage, caption, controls } = frame(host, 'Micro-batches, checkpoints and exactly-once', 'try crashing mid-batch');
    let src, committed, offsetsLog, commitsLog, sink, batch, crashedAt;
    function reset() { src = 0; committed = 0; offsetsLog = []; commitsLog = []; sink = []; batch = 0; crashedAt = null; }
    reset();
    function arrive() { src += 3; caption.innerHTML = '3 new rows arrived in the source.'; render(); }
    async function runBatch(crash) {
      if (crashedAt != null) { caption.innerHTML = 'The stream is down. Click <b>Restart</b>.'; return; }
      if (committed >= src) { caption.innerHTML = 'No new data: the batch is empty, so nothing is written.'; return; }
      const b = batch, from = committed + 1, to = src;
      offsetsLog.push({ b, from, to });
      caption.innerHTML = `Batch ${b}: first write <code>offsets/${b}</code> = rows ${from}–${to} (the plan for this batch).`;
      render(); await sleep(900);
      if (crash) {
        crashedAt = b;
        caption.innerHTML = `<b>Crash!</b> Batch ${b} was planned in <code>offsets/${b}</code> but there is <b>no <code>commits/${b}</code></b>. Did the sink write happen? The engine can't know, so it will redo the batch.`;
        render(); return;
      }
      await write(b, from, to);
    }
    async function write(b, from, to) {
      const already = sink.some((r) => r.b === b);
      if (!already) for (let i = from; i <= to; i++) sink.push({ i, b });
      caption.innerHTML = already
        ? `Delta sink sees batch ${b} was already committed (it stores the stream's batch id in the table log), so it <b>skips the write</b>: no duplicates.`
        : `Batch ${b}: rows ${from}–${to} written to the Delta sink in one atomic commit.`;
      render(); await sleep(900);
      commitsLog.push(b); committed = to; batch = b + 1;
      caption.innerHTML += ` Then <code>commits/${b}</code> marks the batch done.`;
      render();
    }
    async function restart() {
      if (crashedAt == null) { caption.innerHTML = 'Nothing to restart. The stream is healthy.'; return; }
      const o = offsetsLog.find((x) => x.b === crashedAt);
      crashedAt = null;
      caption.innerHTML = `Restart: the checkpoint has <code>offsets/${o.b}</code> without <code>commits/${o.b}</code>, so it <b>re-runs batch ${o.b} with exactly the same rows</b> (${o.from}–${o.to}).`;
      render(); await sleep(1200);
      await write(o.b, o.from, o.to);
    }
    function render() {
      flip(stage, () => {
        stage.innerHTML = '';
        stage.append(h('div', { class: 'sc-cols' },
          h('div', { class: 'al-box' }, h('div', { class: 'sk-label' }, 'source (offsets)'),
            h('div', { class: 'sc-rows' }, Array.from({ length: src }, (_, i) => h('span', { class: 'sc-row ' + (i + 1 <= committed ? 'done' : ''), 'data-k': 'src' + i }, i + 1)))),
          h('div', { class: 'al-box' }, h('div', { class: 'sk-label' }, 'checkpoint/'),
            h('div', { class: 'sc-log' }, h('b', {}, 'offsets/'), offsetsLog.map((o) => h('div', { 'data-k': 'o' + o.b }, `${o.b}: rows ${o.from}–${o.to}`))),
            h('div', { class: 'sc-log' }, h('b', {}, 'commits/'), commitsLog.map((c) => h('div', { 'data-k': 'c' + c }, `${c} ✓`))),
            crashedAt != null ? h('div', { class: 'dl-result bad' }, '✗ stream crashed') : null),
          h('div', { class: 'al-box' }, h('div', { class: 'sk-label' }, 'Delta sink'),
            h('div', { class: 'sc-rows' }, sink.map((r) => h('span', { class: 'sc-row done', 'data-k': 'sink' + r.i }, r.i))),
            h('div', { class: 'small muted' }, `${sink.length} rows · ${new Set(sink.map((r) => r.i)).size === sink.length ? 'no duplicates' : 'DUPLICATES!'}`))));
      });
    }
    controls.append(btn('New data arrives', arrive), btn('Run micro-batch', () => runBatch(false), 'primary'),
      btn('Run & crash', () => runBatch(true), 'danger'), btn('Restart stream', restart), btn('Reset', () => { reset(); caption.innerHTML = 'Fresh stream.'; render(); }));
    caption.innerHTML = 'Make data arrive, then run micro-batches. Then crash one mid-batch and restart.';
    render();
  });

  // ------------------------------------------------------------------ watermark
  register('watermark', (host) => {
    const { stage, caption, controls } = frame(host, 'Watermarks: how late is too late?', 'set the allowed lateness and play');
    // events arrive in this order; t = event-time minute (12:00 + t)
    const EVENTS = [1, 3, 2, 6, 4, 8, 11, 7, 13, 9, 16, 5, 18, 14, 21, 12, 23];
    let delay = 4, idx = 0, playing = false;
    const W = 5, SPAN = 25;
    const slider = h('input', { type: 'range', min: 0, max: 10, value: delay, class: 'viz-range' });
    const dl = h('span', { class: 'viz-count' });
    slider.oninput = () => { delay = +slider.value; idx = 0; render(); };
    function state() {
      let maxT = -Infinity; const placed = [];
      for (let i = 0; i < idx; i++) {
        const t = EVENTS[i];
        const wm = maxT - delay;
        const late = t < wm;
        placed.push({ t, i, late });
        if (!late) maxT = Math.max(maxT, t);
      }
      return { placed, maxT, wm: maxT - delay };
    }
    function render() {
      dl.textContent = `${delay} min`;
      const { placed, maxT, wm } = state();
      const pct = (t) => (t / SPAN) * 100 + '%';
      stage.innerHTML = '';
      const windows = [];
      for (let s = 0; s < SPAN; s += W) {
        const count = placed.filter((p) => !p.late && p.t >= s && p.t < s + W).length;
        const closed = wm >= s + W;
        windows.push(h('div', { class: 'wm-win ' + (closed ? 'closed' : ''), style: { left: pct(s), width: pct(W) } },
          h('span', {}, `12:${String(s).padStart(2, '0')}–${String(s + W).padStart(2, '0')}`), h('b', {}, closed ? `emitted: ${count}` : `${count} so far`)));
      }
      stage.append(h('div', { class: 'wm-axis' },
        windows,
        maxT > -Infinity ? h('div', { class: 'wm-line max', style: { left: pct(maxT) } }, h('em', {}, 'max event time')) : null,
        maxT > -Infinity ? h('div', { class: 'wm-line wm', style: { left: pct(Math.max(0, wm)) } }, h('em', {}, 'watermark')) : null,
        placed.map((p) => h('span', { class: 'wm-ev ' + (p.late ? 'late' : ''), style: { left: pct(p.t), top: (12 + (p.i % 4) * 16) + 'px' }, title: `event at 12:${String(p.t).padStart(2, '0')}` }, p.late ? '✗' : '●'))));
      const last = placed[placed.length - 1];
      caption.innerHTML = !last
        ? 'Events arrive <b>out of order</b>. Watermark = max event time seen − allowed lateness. Windows are only finalized (emitted in append mode) once the watermark passes their end.'
        : last.late
          ? `Event from 12:${String(last.t).padStart(2, '0')} arrived after the watermark (12:${String(Math.max(0, wm)).padStart(2, '0')}), so it is <b>dropped</b> from the aggregation. Bigger lateness means fewer drops but more state kept and later results.`
          : `Event from 12:${String(last.t).padStart(2, '0')} counted. Watermark is now 12:${String(Math.max(0, wm)).padStart(2, '0')}.`;
    }
    async function play() {
      if (playing) return; playing = true;
      if (idx >= EVENTS.length) idx = 0;
      while (playing && idx < EVENTS.length) { idx++; render(); await sleep(700); }
      playing = false;
    }
    controls.append(btn('▶ Play events', play, 'primary'), btn('Next event', () => { if (idx < EVENTS.length) idx++; render(); }),
      btn('Reset', () => { playing = false; idx = 0; render(); }), h('span', { class: 'small' }, 'Allowed lateness:'), slider, dl);
    render();
  });

  // ------------------------------------------------------------------ job-dag
  register('job-dag', (host) => {
    const { stage, caption, controls } = frame(host, 'Lakeflow Jobs: a DAG of tasks, failures and repair runs');
    const TASKS = [
      { id: 'ingest', deps: [], col: 0 },
      { id: 'clean_orders', deps: ['ingest'], col: 1 },
      { id: 'clean_customers', deps: ['ingest'], col: 1 },
      { id: 'build_gold', deps: ['clean_orders', 'clean_customers'], col: 2 },
      { id: 'quality_check', deps: ['build_gold'], col: 3 },
      { id: 'refresh_dashboard', deps: ['quality_check'], col: 4 },
    ];
    let status = {}, failTask = 'clean_customers', willFail = false, retries = 0, running = false, runNo = 0;
    const failSel = h('select', {}, TASKS.map((t) => h('option', { value: t.id }, t.id)));
    failSel.value = failTask;
    failSel.onchange = () => (failTask = failSel.value);
    const failBox = h('label', { class: 'viz-toggle' }, h('input', { type: 'checkbox' }), ' make it fail:');
    failBox.firstChild.onchange = (e) => (willFail = e.target.checked);
    const retrySel = h('select', {}, [0, 1].map((n) => h('option', { value: n }, `${n} retr${n === 1 ? 'y' : 'ies'}`)));
    retrySel.onchange = () => (retries = +retrySel.value);

    async function exec(only) {
      if (running) return; running = true; runNo++;
      const todo = new Set(only || TASKS.map((t) => t.id));
      if (!only) status = {};
      todo.forEach((id) => (status[id] = 'pending'));
      render();
      for (let col = 0; col <= 4; col++) {
        const wave = TASKS.filter((t) => t.col === col && todo.has(t.id));
        await Promise.all(wave.map(async (t) => {
          if (t.deps.some((d) => status[d] !== 'success')) { status[t.id] = 'skipped'; render(); return; }
          status[t.id] = 'running'; render(); await sleep(900);
          // The chosen task fails on its first attempt; a retry models a transient error going away.
          let ok = !(willFail && t.id === failTask && !only);
          if (!ok && retries > 0) { status[t.id] = 'retrying'; render(); await sleep(900); ok = true; }
          status[t.id] = ok ? 'success' : 'failed';
          render();
        }));
      }
      running = false;
      const failed = TASKS.filter((t) => status[t.id] === 'failed');
      caption.innerHTML = failed.length
        ? `<b>${failed[0].id} failed</b>. Tasks downstream of it were <b>skipped</b> (upstream failed); tasks that don't depend on it still ran. Fix the bug, then use <b>Repair run</b>: it re-runs only failed and skipped tasks, keeping the successful ones.`
        : only ? '<b>Repair run</b> succeeded. Only the failed and skipped tasks ran again. This is why tasks must be <b>idempotent</b>: safe to run more than once.'
          : (willFail && retries ? 'The task failed once, then the <b>automatic retry</b> succeeded. Retries handle transient errors (throttling, spot loss), not bugs.' : 'All tasks succeeded. Tasks in the same column ran <b>in parallel</b>.');
    }
    function render() {
      stage.innerHTML = '';
      const cols = [0, 1, 2, 3, 4].map((c) => h('div', { class: 'jd-col' }, TASKS.filter((t) => t.col === c).map((t) =>
        h('div', { class: 'jd-task ' + (status[t.id] || '') }, h('b', {}, t.id), h('em', {}, status[t.id] || 'not run'),
          t.deps.length ? h('span', { class: 'jd-deps' }, '← ' + t.deps.join(', ')) : null))));
      stage.append(h('div', { class: 'jd-row' }, cols), h('div', { class: 'small muted' }, runNo ? `Run #${runNo}` : ''));
    }
    controls.append(btn('Run now', () => exec(), 'primary'),
      btn('Repair run', () => {
        const redo = TASKS.filter((t) => ['failed', 'skipped'].includes(status[t.id])).map((t) => t.id);
        if (!redo.length) { caption.innerHTML = 'Nothing to repair: no failed or skipped tasks.'; return; }
        willFail = false; failBox.firstChild.checked = false;
        exec(redo);
      }),
      failBox, failSel, retrySel);
    caption.innerHTML = 'Run the job. Then tick "make it fail", run again, and repair it.';
    render();
  });

  // ------------------------------------------------------------------ uc-permissions
  register('uc-permissions', (host) => {
    const { stage, caption, controls } = frame(host, 'Unity Catalog: can the analysts group read this table?', 'toggle grants');
    const G = { useCatalog: false, useSchema: false, selectTable: false, selectSchema: false, owner: false };
    const LABELS = {
      useCatalog: 'GRANT USE CATALOG ON CATALOG workspace',
      useSchema: 'GRANT USE SCHEMA ON SCHEMA workspace.sales',
      selectTable: 'GRANT SELECT ON TABLE workspace.sales.orders',
      selectSchema: 'GRANT SELECT ON SCHEMA workspace.sales  (inherited by all tables)',
      owner: 'analysts OWN the table (ALTER … OWNER TO)',
    };
    function verdict() {
      const missing = [];
      if (!G.useCatalog) missing.push('USE CATALOG on <code>workspace</code>');
      if (!G.useSchema) missing.push('USE SCHEMA on <code>workspace.sales</code>');
      if (!G.selectTable && !G.selectSchema && !G.owner) missing.push('SELECT on the table (or on its schema), or ownership');
      return missing;
    }
    function render() {
      const missing = verdict();
      stage.innerHTML = '';
      const node = (label, kind, ok) => h('div', { class: 'uc-node ' + kind + (ok ? ' ok' : '') }, label);
      stage.append(h('div', { class: 'uc-cols' },
        h('div', { class: 'uc-tree' },
          node('metastore', 'ms', true),
          h('div', { class: 'uc-indent' }, node('📚 catalog: workspace', 'cat', G.useCatalog),
            h('div', { class: 'uc-indent' }, node('🗂 schema: sales', 'sch', G.useSchema),
              h('div', { class: 'uc-indent' }, node('▦ table: orders', 'tbl', G.selectTable || G.selectSchema || G.owner),
                node('▦ table: customers', 'tbl', G.selectSchema))))),
        h('div', { class: 'uc-result ' + (missing.length ? 'no' : 'yes') },
          h('code', {}, 'SELECT * FROM workspace.sales.orders'),
          h('b', {}, missing.length ? '✗ PERMISSION_DENIED' : '✓ query runs'),
          missing.length ? h('div', { html: 'Missing: ' + missing.join('; ') }) : h('div', {}, G.selectSchema ? 'SELECT on the schema also covers customers and any future tables.' : 'Least privilege: only this one table is readable.'))));
      caption.innerHTML = 'Reading a table needs privileges at <b>every level</b>: <code>USE CATALOG</code> + <code>USE SCHEMA</code> are like door keys, and <code>SELECT</code> is the permission on the data itself. Grants on a parent are inherited by its children. In real teams, grant to <b>groups</b>, never individuals.';
    }
    for (const k of Object.keys(G)) {
      const cb = h('input', { type: 'checkbox' });
      cb.onchange = () => { G[k] = cb.checked; render(); };
      controls.append(h('label', { class: 'viz-toggle block' }, cb, ' ', h('code', {}, LABELS[k])));
    }
    render();
  });
})();
