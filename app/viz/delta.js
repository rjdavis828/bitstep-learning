// Delta Lake and modeling visuals: transaction log, MERGE, SCD2, medallion flow.
'use strict';

(function () {
  const { h, flip, frame, btn, stepper, register, pulse } = window.Viz;

  // ------------------------------------------------------------------ delta-log
  register('delta-log', (host) => {
    const { stage, caption, controls } = frame(host, 'Inside a Delta table: data files + _delta_log', 'run operations, then time-travel');
    let files, commits, nextFile, viewVersion;
    function reset() {
      files = [{ id: 1, rows: 100, added: 0, removed: null, vacuumed: false }];
      commits = [{ v: 0, op: 'CREATE TABLE AS SELECT', add: [1], remove: [] }];
      nextFile = 2;
      viewVersion = 0;
    }
    reset();
    const latest = () => commits.length - 1;
    const activeAt = (v) => files.filter((f) => f.added <= v && (f.removed == null || f.removed > v));
    const liveFiles = () => activeAt(latest());

    function commit(op, add, remove, note) {
      const v = commits.length;
      remove.forEach((f) => (f.removed = v));
      add.forEach((f) => { f.added = v; files.push(f); });
      commits.push({ v, op, add: add.map((f) => f.id), remove: remove.map((f) => f.id) });
      viewVersion = v;
      caption.innerHTML = note;
      render();
    }
    const newFile = (rows) => ({ id: nextFile++, rows, removed: null, vacuumed: false });

    const ops = {
      INSERT: () => commit('WRITE (append)', [newFile(50)], [],
        '<b>INSERT</b> writes a <b>new Parquet file</b> and a commit that says <code>add file</code>. Existing files are never modified.'),
      UPDATE: () => {
        const f = liveFiles()[0];
        if (!f) return;
        commit('UPDATE', [newFile(f.rows)], [f],
          `<b>UPDATE</b> can't edit a Parquet file in place. It <b>rewrites</b> the file containing matching rows (file ${f.id} → file ${nextFile - 1}) and commits <code>remove</code> + <code>add</code>. With <b>deletion vectors</b> on, Delta can mark rows deleted instead of rewriting right away.`);
      },
      DELETE: () => {
        const f = liveFiles()[liveFiles().length - 1];
        if (!f) return;
        commit('DELETE', [newFile(Math.max(10, f.rows - 30))], [f],
          '<b>DELETE</b> also rewrites the affected file without the deleted rows. The old file is only <i>logically</i> removed: it\'s still in storage, which is what makes time travel possible.');
      },
      OPTIMIZE: () => {
        const small = liveFiles();
        if (small.length < 2) { caption.innerHTML = 'OPTIMIZE needs at least 2 files to compact. Insert a few batches first.'; return; }
        commit('OPTIMIZE', [newFile(small.reduce((s, f) => s + f.rows, 0))], small,
          `<b>OPTIMIZE</b> compacts ${small.length} small files into one bigger file. Same rows, fewer files, faster reads. The table <i>data</i> didn't change, but it's still a new version.`);
      },
      VACUUM: () => {
        const dead = files.filter((f) => f.removed != null && !f.vacuumed);
        if (!dead.length) { caption.innerHTML = 'Nothing to vacuum: no files have been logically removed yet.'; return; }
        dead.forEach((f) => (f.vacuumed = true));
        viewVersion = latest();
        caption.innerHTML = `<b>VACUUM</b> physically deletes ${dead.length} file(s) no longer referenced by the current version (in real life, only those older than the retention period, 7 days by default). Saves storage, but <b>older versions that needed them can no longer be read</b>. Try time travel now.`;
        render();
      },
    };

    const slider = h('input', { type: 'range', min: 0, max: 0, value: 0, class: 'viz-range' });
    slider.oninput = () => { viewVersion = +slider.value; render(); };
    const vLabel = h('span', { class: 'viz-count' });
    controls.append(
      ...Object.keys(ops).map((k) => btn(k, ops[k], k === 'VACUUM' ? 'danger' : '')),
      h('span', { class: 'small', style: { marginLeft: '8px' } }, 'Time travel:'), slider, vLabel,
      btn('Reset', () => { reset(); caption.innerHTML = 'Fresh table: version 0, one data file.'; render(); }));

    function render() {
      slider.max = latest();
      slider.value = viewVersion;
      const inView = activeAt(viewVersion);
      const broken = inView.some((f) => f.vacuumed);
      vLabel.textContent = `VERSION AS OF ${viewVersion}`;
      flip(stage, () => {
        stage.innerHTML = '';
        stage.append(h('div', { class: 'dl-cols' },
          h('div', { class: 'dl-log' }, h('div', { class: 'sk-label' }, '_delta_log/'),
            commits.map((c) => h('div', { class: 'dl-commit' + (c.v === viewVersion ? ' on' : ''), 'data-k': 'c' + c.v },
              h('code', {}, String(c.v).padStart(4, '0') + '.json'),
              h('span', { class: 'dl-op' }, c.op),
              h('span', { class: 'dl-ar' },
                c.add.map((id) => h('span', { class: 'dl-add' }, `+f${id}`)),
                c.remove.map((id) => h('span', { class: 'dl-rm' }, `−f${id}`)))))),
          h('div', { class: 'dl-files' }, h('div', { class: 'sk-label' }, 'Data files in storage'),
            h('div', { class: 'dl-grid' }, files.filter((f) => !f.vacuumed || f.removed > viewVersion - 1).map((f) => {
              const inV = inView.includes(f);
              const cls = f.vacuumed ? 'gone' : inV ? 'live' : f.removed != null ? 'tomb' : 'future';
              return h('div', { class: 'dl-file ' + cls, 'data-k': 'f' + f.id },
                h('b', {}, `f${f.id}.parquet`), h('span', {}, `${f.rows} rows`),
                h('span', { class: 'dl-state' }, f.vacuumed ? 'vacuumed' : inV ? 'in this version' : f.removed != null ? 'removed (still on disk)' : 'not yet written'));
            })),
            h('div', { class: 'dl-result ' + (broken ? 'bad' : '') }, broken
              ? `✗ Version ${viewVersion} can't be read: some of its files were vacuumed.`
              : `SELECT COUNT(*) … VERSION AS OF ${viewVersion} → ${inView.reduce((s, f) => s + f.rows, 0)} rows`))));
      });
    }
    caption.innerHTML = 'A Delta table is just Parquet files plus a log of JSON commits. Click an operation to see what it writes.';
    render();
  });

  // ------------------------------------------------------------------ merge
  register('merge', (host) => {
    const { stage, caption, controls } = frame(host, 'MERGE INTO target USING source ON id');
    const T0 = [{ id: 1, city: 'Austin' }, { id: 2, city: 'Denver' }, { id: 3, city: 'Boston' }, { id: 4, city: 'Miami' }];
    const S0 = [{ id: 2, city: 'Seattle' }, { id: 3, city: 'Boston' }, { id: 5, city: 'Chicago' }];
    let target, source, phase, bySource, dupe;
    function reset() { target = T0.map((r) => ({ ...r, st: '' })); source = S0.map((r) => ({ ...r })); phase = 0; render(); explain(); }
    bySource = false; dupe = false;

    function run() {
      if (dupe) {
        phase = 1;
        caption.innerHTML = '<b>Error:</b> <code>[DELTA_MULTIPLE_SOURCE_ROW_MATCHING_TARGET_ROW_IN_MERGE]</code>. Two source rows match target id 2, so Delta can\'t decide which update wins. Deduplicate the source first (e.g. latest row per key with <code>ROW_NUMBER()</code>).';
        render(true);
        return;
      }
      const t = target.map((r) => ({ ...r }));
      for (const s of source) {
        const m = t.find((r) => r.id === s.id);
        if (m) m.st = m.city !== s.city ? 'upd' : 'same', m.city = s.city;
        else t.push({ ...s, st: 'ins' });
      }
      if (bySource) t.forEach((r) => { if (!source.find((s) => s.id === r.id)) r.st = 'del'; });
      target = t;
      phase = 1;
      render();
      const n = (st) => target.filter((r) => r.st === st).length;
      caption.innerHTML = `Result: <b>${n('upd')} updated</b> (matched & changed), <b>${n('ins')} inserted</b> (not matched)` +
        (bySource ? `, <b>${n('del')} deleted</b> (not matched by source)` : '') +
        `, ${n('same')} matched but unchanged. One atomic commit; only files containing matched rows are rewritten.`;
    }
    function explain() {
      caption.innerHTML = 'Rows are paired on <code>t.id = s.id</code>. <span class="tag-upd">matched</span> → <code>WHEN MATCHED THEN UPDATE</code>; unmatched source rows → <code>WHEN NOT MATCHED THEN INSERT</code>.';
    }
    const srcRows = () => (dupe ? [...source, { id: 2, city: 'Portland' }] : source);
    function render(err) {
      flip(stage, () => {
        stage.innerHTML = '';
        const ids = new Set(srcRows().map((s) => s.id));
        const table = (title, rows, isT) => h('div', { class: 'mg-table' }, h('div', { class: 'sk-label' }, title),
          h('div', { class: 'mg-head' }, h('span', {}, 'id'), h('span', {}, 'city')),
          rows.map((r, i) => h('div', {
            class: 'mg-row ' + (isT ? (r.st || (phase === 0 && ids.has(r.id) ? 'match' : '')) : (target.find((t) => t.id === r.id) ? 'match' : 'new')) + (err && !isT && r.id === 2 ? ' err' : ''),
            'data-k': (isT ? 't' : 's') + r.id + (isT ? '' : '-' + i),
          }, h('span', {}, r.id), h('span', {}, r.city), isT && r.st ? h('em', {}, { upd: 'updated', ins: 'inserted', del: 'deleted', same: 'unchanged' }[r.st]) : null)));
        stage.append(h('div', { class: 'mg-cols' }, table('target (Delta table)', target, true), h('div', { class: 'mg-arrow' }, '⟵ MERGE'), table('source (updates)', srcRows(), false)));
      });
    }
    const t1 = h('label', { class: 'viz-toggle' }, h('input', { type: 'checkbox' }), ' WHEN NOT MATCHED BY SOURCE THEN DELETE');
    const t2 = h('label', { class: 'viz-toggle' }, h('input', { type: 'checkbox' }), ' Duplicate key in source');
    t1.firstChild.onchange = (e) => { bySource = e.target.checked; reset(); };
    t2.firstChild.onchange = (e) => { dupe = e.target.checked; reset(); };
    controls.append(btn('Run MERGE', run, 'primary'), btn('Reset', reset), t1, t2);
    reset();
  });

  // ------------------------------------------------------------------ scd2
  register('scd2', (host) => {
    const { stage, caption, controls } = frame(host, 'Slowly changing dimension: Type 1 vs Type 2', 'apply changes, then query "as of" a date');
    const EVENTS = [
      { d: '2026-02-01', set: { city: 'Dallas' }, label: 'Moves to Dallas (Feb 1)' },
      { d: '2026-03-10', set: { tier: 'gold' }, label: 'Upgraded to gold (Mar 10)' },
      { d: '2026-04-02', set: { city: 'Seattle' }, label: 'Moves to Seattle (Apr 2)' },
    ];
    let type = 2, applied = 0, asOf = '2026-03-15';
    function rows() {
      let cur = { id: 1, name: 'Ana', city: 'Austin', tier: 'silver', from: '2026-01-10', to: null };
      if (type === 1) { for (let i = 0; i < applied; i++) Object.assign(cur, EVENTS[i].set); return [{ ...cur, current: true }]; }
      const out = [];
      for (let i = 0; i < applied; i++) {
        out.push({ ...cur, to: EVENTS[i].d, current: false });
        cur = { ...cur, ...EVENTS[i].set, from: EVENTS[i].d, to: null };
      }
      out.push({ ...cur, current: true });
      return out;
    }
    const dateIn = h('input', { type: 'date', value: asOf, min: '2026-01-10', max: '2026-06-30' });
    dateIn.onchange = () => { asOf = dateIn.value; render(); };
    function render() {
      const rs = rows();
      flip(stage, () => {
        stage.innerHTML = '';
        stage.append(h('div', { class: 'table-wrap' }, h('table', { class: 'viz-table' },
          h('thead', {}, h('tr', {}, ['customer_id', 'name', 'city', 'tier', ...(type === 2 ? ['valid_from', 'valid_to', 'is_current'] : [])].map((c) => h('th', {}, c)))),
          h('tbody', {}, rs.map((r, i) => {
            const hit = type === 2 && asOf >= r.from && (!r.to || asOf < r.to);
            return h('tr', { 'data-k': 'r' + (type === 2 ? r.from : 'one'), class: hit ? 'hit' : (r.current ? '' : 'old') },
              [r.id, r.name, r.city, r.tier, ...(type === 2 ? [r.from, r.to || 'NULL', String(r.current)] : [])].map((v) => h('td', {}, v)));
          })))));
      });
      caption.innerHTML = type === 1
        ? '<b>Type 1</b> overwrites in place. One row, always current. You can no longer answer "what tier was Ana in when she ordered in February?"'
        : `<b>Type 2</b> closes the old row (<code>valid_to</code>, <code>is_current = false</code>) and inserts a new version. The highlighted row is what Ana looked like on <b>${asOf}</b>: a point-in-time join uses exactly this condition.`;
      evBtns.forEach((b, i) => (b.disabled = i !== applied));
    }
    const evBtns = EVENTS.map((e, i) => btn(e.label, () => { applied = i + 1; render(); }));
    controls.append(btn('Type 1', () => { type = 1; render(); }), btn('Type 2', () => { type = 2; render(); }, 'primary'),
      ...evBtns, h('span', { class: 'small' }, 'As of:'), dateIn, btn('Reset', () => { applied = 0; render(); }));
    render();
  });

  // ------------------------------------------------------------------ medallion
  register('medallion', (host) => {
    const { stage, caption, controls } = frame(host, 'Medallion architecture: data flowing bronze → silver → gold');
    const recs = [
      { id: 'o1', ok: true, day: 'Mon', amt: 40 }, { id: 'o2', ok: true, day: 'Mon', amt: 25 },
      { id: 'o3', ok: false, why: 'no customer', day: 'Mon' }, { id: 'o4', ok: true, day: 'Tue', amt: 60 },
      { id: 'o2', dup: true, day: 'Mon', amt: 25 }, { id: 'o5', ok: true, day: 'Tue', amt: 35 },
      { id: 'o6', ok: false, why: 'qty = −1', day: 'Tue' }, { id: 'o7', ok: true, day: 'Wed', amt: 80 },
    ];
    const steps = [
      'Raw JSON files land in a <b>volume</b>: messy, possibly duplicated, possibly broken.',
      '<b>Bronze</b> ingests <i>everything</i> exactly as it arrived, plus metadata (<code>_ingested_at</code>, <code>_source_file</code>). Never fix data here. Bronze is your replay buffer.',
      '<b>Silver</b> validates, types and deduplicates. Bad rows go to a <b>quarantine</b> table with the reason, not silently into the void. The duplicate <code>o2</code> is dropped.',
      '<b>Gold</b> shapes data for consumers: here, revenue per day for a dashboard. If a rule changes, rebuild silver and gold from bronze.',
    ];
    function chip(r, i, layer) {
      const cls = layer === 'silver' || layer === 'gold' ? 'ok' : r.dup ? 'dup' : r.ok === false ? 'bad' : '';
      return h('span', { class: 'md-chip ' + cls, 'data-k': `${layer}-${i}`, 'data-from': layer === 'bronze' ? `land-${i}` : `bronze-${i}` }, r.id + (r.dup ? '′' : ''));
    }
    function render(s) {
      flip(stage, () => {
        stage.innerHTML = '';
        const col = (name, cls, kids, sub) => h('div', { class: 'md-col ' + cls }, h('div', { class: 'md-name' }, name), sub ? h('div', { class: 'md-sub' }, sub) : null, h('div', { class: 'md-body' }, kids));
        const landing = s === 0 ? recs.map((r, i) => h('span', { class: 'md-chip raw', 'data-k': `land-${i}` }, r.id)) : [h('span', { class: 'muted small' }, 'files processed')];
        const bronze = s >= 1 ? recs.map((r, i) => chip(r, i, 'bronze')) : [];
        const silver = s >= 2 ? recs.map((r, i) => (r.ok && !r.dup ? chip(r, i, 'silver') : null)) : [];
        const quarantine = s >= 2 ? recs.map((r, i) => (r.ok === false ? h('span', { class: 'md-chip bad', 'data-k': `q-${i}`, 'data-from': `bronze-${i}`, title: r.why }, `${r.id}: ${r.why}`) : null)) : [];
        const days = ['Mon', 'Tue', 'Wed'];
        const gold = s >= 3 ? days.map((d) => {
          const v = recs.filter((r) => r.ok && !r.dup && r.day === d).reduce((a, r) => a + r.amt, 0);
          return h('div', { class: 'md-bar', 'data-k': 'g' + d }, h('span', { style: { height: v + 'px' } }), h('em', {}, `${d} $${v}`));
        }) : [];
        stage.append(h('div', { class: 'md-flow' },
          col('Landing', 'land', landing, 'volume: /Volumes/…/landing'),
          col('Bronze', 'bronze', bronze, 'raw + metadata · append-only'),
          h('div', { class: 'md-stack' }, col('Silver', 'silver', silver, 'clean · typed · deduped'), col('Quarantine', 'quar', quarantine, 'failed rules + reason')),
          col('Gold', 'gold', h('div', { class: 'md-bars' }, gold), 'daily_revenue')));
      });
    }
    stepper({ controls, caption, steps, render });
  });
})();
