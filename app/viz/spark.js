// Spark-engine visuals: cluster execution, lazy evaluation, shuffles, skew, data skipping.
'use strict';

(function () {
  const { h, flip, frame, btn, stepper, register, sleep, pulse } = window.Viz;
  const KEY_COLORS = { A: 'var(--v1)', B: 'var(--v2)', C: 'var(--v3)' };

  // ------------------------------------------------------------------ spark-cluster
  // How one action becomes a job, stages, tasks and a shuffle.
  register('spark-cluster', (host) => {
    const { stage, caption, controls } = frame(host, 'How Spark runs df.groupBy("zone").count().collect()');
    // per-partition counts for keys A, B, C (deterministic)
    const counts = { p1: [3, 2, 4], p2: [1, 5, 2], p3: [4, 1, 1], p4: [2, 3, 3], p5: [5, 2, 1], p6: [1, 1, 6] };
    const parts = Object.keys(counts);
    const totals = ['A', 'B', 'C'].map((_, k) => parts.reduce((s, p) => s + counts[p][k], 0));
    const owner = { A: 0, B: 1, C: 2 }; // which executor owns each key after the shuffle

    const steps = [
      'Your data sits in storage as <b>6 partitions</b>. Calling <code>.collect()</code> is an <b>action</b>, so the <b>driver</b> now plans a job.',
      'The driver turns the plan into a <b>DAG</b>, split into <b>2 stages</b> at the shuffle that <code>groupBy</code> needs.',
      '<b>Stage 1:</b> one <b>task per partition</b>. Tasks are scheduled onto executor <b>cores</b>: 3 executors × 2 cores run all 6 at once.',
      'Each task counts its own rows per key (a <i>partial aggregate</i>) and writes them out as <b>shuffle files</b>.',
      '<b>The shuffle:</b> every row with the same key moves over the network to the same executor. This is the expensive part.',
      '<b>Stage 2:</b> each executor adds up the partial counts for the keys it owns.',
      'The final rows go back to the <b>driver</b>. <code>collect()</code> returns them to your notebook. Done: 1 job, 2 stages, 9 tasks.',
    ];

    function dot(id, key) {
      return h('span', { class: 'sk-dot', 'data-k': id, style: { background: KEY_COLORS[key] }, title: key }, key);
    }

    function render(s) {
      flip(stage, () => {
        stage.innerHTML = '';
        const driver = h('div', { class: 'sk-driver' },
          h('div', { class: 'sk-label' }, 'Driver'),
          s >= 1 ? h('div', { class: 'sk-dag' },
            h('span', { class: 'sk-stage ' + (s >= 2 && s <= 3 ? 'on' : '') }, 'Stage 1 · scan + partial count'),
            h('span', { class: 'sk-arrow' }, '→ shuffle →'),
            h('span', { class: 'sk-stage ' + (s >= 5 ? 'on' : '') }, 'Stage 2 · final count')) : h('div', { class: 'sk-dag muted' }, 'waiting for an action…'),
          h('div', { class: 'sk-results' }, s >= 6 ? ['A', 'B', 'C'].map((k, i) =>
            h('span', { class: 'sk-res', 'data-k': 'r' + k, style: { borderColor: KEY_COLORS[k] } }, `${k}: ${totals[i]}`)) : null));

        const execs = h('div', { class: 'sk-execs' });
        for (let e = 0; e < 3; e++) {
          const slots = h('div', { class: 'sk-slots' });
          for (let c = 0; c < 2; c++) {
            const p = parts[e * 2 + c];
            const slot = h('div', { class: 'sk-slot' }, h('span', { class: 'sk-core' }, `core ${c + 1}`));
            if (s === 2) slot.append(h('span', { class: 'sk-part', 'data-k': p }, p.toUpperCase()));
            if (s === 3) slot.append(h('span', { class: 'sk-mini' }, ['A', 'B', 'C'].map((k) => dot(`${p}${k}`, k))));
            slots.append(slot);
          }
          const shuffle = h('div', { class: 'sk-shuffle' });
          if (s === 4) {
            const k = ['A', 'B', 'C'][e];
            parts.forEach((p) => shuffle.append(dot(`${p}${k}`, k)));
          }
          if (s === 5) {
            const k = ['A', 'B', 'C'][e];
            shuffle.append(h('span', { class: 'sk-res', 'data-k': 'r' + k, style: { borderColor: KEY_COLORS[k] } }, `${k}: ${totals[owner[k]]}`));
          }
          execs.append(h('div', { class: 'sk-exec ' + (s >= 2 && s <= 5 ? 'busy' : '') },
            h('div', { class: 'sk-label' }, `Executor ${e + 1}`), slots, shuffle));
        }

        const storage = h('div', { class: 'sk-storage' }, h('div', { class: 'sk-label' }, 'Cloud storage (Delta files)'),
          h('div', { class: 'sk-parts' }, s < 2 ? parts.map((p) => h('span', { class: 'sk-part', 'data-k': p }, p.toUpperCase())) : h('span', { class: 'muted small' }, 'partitions are being read by tasks')));
        stage.append(driver, execs, storage);
      });
    }
    stepper({ controls, caption, steps, render });
  });

  // ------------------------------------------------------------------ lazy-eval
  register('lazy-eval', (host) => {
    const { stage, caption, controls } = frame(host, 'Lazy evaluation: nothing runs until an action', 'add transformations, then call an action');
    const OPS = [
      { id: 'wc', label: '.withColumn("tip_pct", tip / fare)', kind: 'project' },
      { id: 'f1', label: '.filter("fare_amount > 0")', kind: 'filter' },
      { id: 'sel', label: '.select("zone", "fare_amount", "tip_pct")', kind: 'select' },
      { id: 'f2', label: '.filter("zone = \'JFK\'")', kind: 'filter' },
    ];
    let plan = [], optimized = false, jobs = 0, running = false;

    function render(note) {
      flip(stage, () => {
        stage.innerHTML = '';
        const order = optimized
          ? [...plan.filter((o) => o.kind === 'filter'), ...plan.filter((o) => o.kind !== 'filter' && o.kind !== 'select'), ...plan.filter((o) => o.kind === 'select')]
          : plan;
        const hasSelect = plan.some((o) => o.kind === 'select');
        const scan = h('div', { class: 'le-node scan', 'data-k': 'scan' },
          'Scan trips ', h('span', { class: 'muted' }, optimized && hasSelect ? '· reads 4 of 19 columns' : '· all 19 columns'),
          optimized && plan.some((o) => o.kind === 'filter') ? h('span', { class: 'le-push' }, 'filters pushed into scan') : null);
        stage.append(
          h('div', { class: 'le-cols' },
            h('div', { class: 'le-plan' },
              h('div', { class: 'sk-label' }, optimized ? 'Optimized plan (Catalyst)' : 'Your plan (just a description)'),
              scan,
              order.map((o) => h('div', { class: 'le-node ' + o.kind, 'data-k': o.id }, o.label)),
              plan.length ? null : h('div', { class: 'muted small' }, 'Add transformations with the buttons below.')),
            h('div', { class: 'le-side' },
              h('div', { class: 'le-jobs' }, h('b', {}, String(jobs)), h('span', {}, jobs === 1 ? 'job has run' : 'jobs have run')),
              h('div', { class: 'le-bar' }, h('span', { class: 'le-fill' })),
              h('div', { class: 'small muted le-note' }, note || ''))));
      });
    }

    const addBtns = OPS.map((o) => btn(o.label.split('(')[0], () => {
      if (running || plan.find((p) => p.id === o.id)) return;
      optimized = false;
      plan.push(o);
      caption.innerHTML = `Added <code>${o.label}</code>. Still <b>0 work done</b>: a transformation only extends the plan.`;
      render();
    }));
    const action = btn('.count()  ← action', async () => {
      if (running) return;
      running = true;
      optimized = true;
      caption.innerHTML = '<b>Action!</b> Catalyst optimizes the whole plan first: filters move next to the scan (and into the file reader), and only needed columns are read.';
      render();
      await sleep(1400);
      caption.innerHTML = 'Now Spark runs a <b>job</b>: tasks scan only the files and columns they need.';
      const fill = stage.querySelector('.le-fill');
      if (fill) { fill.style.transition = 'width 1.4s ease'; fill.style.width = '100%'; }
      await sleep(1500);
      jobs++;
      render(`Result: count = ${plan.some((o) => o.id === 'f2') ? '1,204' : '21,932'}`);
      caption.innerHTML = 'One action, one job. Calling <code>.count()</code> again runs <b>another</b> job from scratch, unless results are cached.';
      running = false;
    }, 'primary');
    const reset = btn('Reset', () => { plan = []; optimized = false; jobs = 0; caption.innerHTML = 'Start by adding a transformation.'; render(); });
    controls.append(...addBtns, action, reset);
    caption.innerHTML = 'Start by adding a transformation.';
    render();
  });

  // ------------------------------------------------------------------ shuffle-join
  register('shuffle-join', (host) => {
    const { stage, caption, controls } = frame(host, 'Shuffle (sort-merge) join vs. broadcast join');
    const orders = [
      ['o1', 'c1', 0], ['o2', 'c3', 0], ['o3', 'c2', 0], ['o4', 'c2', 1], ['o5', 'c1', 1],
      ['o6', 'c3', 1], ['o7', 'c3', 2], ['o8', 'c1', 2], ['o9', 'c2', 2],
    ];
    const customers = [['c2', 0], ['c3', 1], ['c1', 2]];
    const color = { c1: 'var(--v1)', c2: 'var(--v2)', c3: 'var(--v3)' };
    const home = { c1: 0, c2: 1, c3: 2 };
    let mode = 'smj', phase = 0;

    function render() {
      flip(stage, () => {
        stage.innerHTML = '';
        const row = h('div', { class: 'sj-execs' });
        for (let e = 0; e < 3; e++) {
          const ords = orders.filter(([, c, at]) => (phase && mode === 'smj' ? home[c] : at) === e);
          let custs;
          if (phase && mode === 'bcast') custs = customers.map(([c]) => ({ c, key: `${c}@${e}`, from: c }));
          else custs = customers.filter(([c, at]) => (phase && mode === 'smj' ? home[c] : at) === e).map(([c]) => ({ c, key: c }));
          row.append(h('div', { class: 'sj-exec' },
            h('div', { class: 'sk-label' }, `Executor ${e + 1}`),
            h('div', { class: 'sj-group' }, h('span', { class: 'sj-tag' }, 'orders'),
              ords.map(([o, c]) => h('span', { class: 'sj-row' + (phase ? ' joined' : ''), 'data-k': o, style: { borderColor: color[c] } }, `${o}·${c}`))),
            h('div', { class: 'sj-group' }, h('span', { class: 'sj-tag' }, 'customers'),
              custs.map(({ c, key, from }) => h('span', { class: 'sj-row cust', 'data-k': key, 'data-from': from, style: { background: color[c] } }, c)))));
        }
        stage.append(row);
      });
    }
    const pick = (m) => () => { mode = m; phase = 0; render(); explain(); };
    function explain() {
      caption.innerHTML = phase === 0
        ? (mode === 'smj'
          ? '<b>Sort-merge join</b>: rows of both tables are spread randomly across executors. To join, matching keys must end up together.'
          : '<b>Broadcast join</b>: the small <code>customers</code> table is copied to every executor. The big <code>orders</code> table never moves.')
        : (mode === 'smj'
          ? '<b>Shuffled:</b> 8 of 12 rows crossed the network so each key lives on one executor. On real data that can be terabytes. Look for <code>Exchange</code> in the plan.'
          : '<b>Broadcast:</b> 3 small rows were sent to each executor and 0 orders moved. Spark broadcasts automatically when a side is under <code>spark.sql.autoBroadcastJoinThreshold</code> (10 MB by default), and AQE can switch at runtime.');
    }
    const smjBtn = btn('Sort-merge join', pick('smj'));
    const bBtn = btn('Broadcast join', pick('bcast'));
    controls.append(smjBtn, bBtn,
      btn('Run join →', () => { phase = 1; render(); explain(); }, 'primary'),
      btn('Reset', () => { phase = 0; render(); explain(); }));
    render(); explain();
  });

  // ------------------------------------------------------------------ skew
  register('skew', (host) => {
    const { stage, caption, controls } = frame(host, 'Data skew: one key, one very slow task', 'drag the slider');
    let hot = 50, aqe = false, salt = false;
    const slider = h('input', { type: 'range', min: 5, max: 85, value: hot, class: 'viz-range' });
    const hotLabel = h('span', { class: 'viz-count' });
    const aqeBox = h('label', { class: 'viz-toggle' }, h('input', { type: 'checkbox' }), ' AQE skew join');
    const saltBox = h('label', { class: 'viz-toggle' }, h('input', { type: 'checkbox' }), ' Salt the hot key');
    slider.oninput = () => { hot = +slider.value; render(); };
    aqeBox.firstChild.onchange = (e) => { aqe = e.target.checked; render(); };
    saltBox.firstChild.onchange = (e) => { salt = e.target.checked; render(); };
    controls.append(h('span', { class: 'small' }, 'Rows with key "NYC":'), slider, hotLabel, aqeBox, saltBox);

    function tasks() {
      const total = 800; // seconds of work
      const n = 8;
      const hotRows = (total * hot) / 100;
      const rest = (total - hotRows) / n;
      if (salt) return Array.from({ length: n }, () => total / n);
      const base = Array.from({ length: n }, (_, i) => rest + (i === 0 ? hotRows : 0));
      if (!aqe) return base;
      const target = Math.max(rest * 1.5, 30);
      const pieces = Math.ceil(base[0] / target);
      return [...Array.from({ length: pieces }, () => base[0] / pieces), ...base.slice(1)];
    }
    function render() {
      const t = tasks();
      const max = Math.max(...t);
      const stageTime = (max / 8).toFixed(1); // pretend 8 cores
      hotLabel.textContent = `${hot}%`;
      stage.innerHTML = '';
      stage.append(h('div', { class: 'skew-bars' }, t.map((v, i) =>
        h('div', { class: 'skew-col' },
          h('div', { class: 'skew-bar' + (v === max && !salt && t.length && v > (t[t.length - 1] * 1.6) ? ' hot' : ''), style: { height: Math.max(4, (v / 800) * 100 * 1.9) + 'px' } }),
          h('span', { class: 'skew-l' }, `t${i + 1}`)))),
      h('div', { class: 'skew-stat' }, h('b', {}, `${stageTime} s`), ' stage time: a stage is as slow as its slowest task'));
      caption.innerHTML = salt
        ? '<b>Salting</b> appends a random suffix to the hot key (e.g. <code>NYC_0…NYC_7</code>) so its rows spread over many tasks. The other table must be expanded to match, so it costs extra work.'
        : aqe
          ? '<b>Adaptive Query Execution</b> detects the oversized shuffle partition at runtime and splits it into smaller tasks. It\'s on by default on Databricks, and usually the only fix you need.'
          : (hot > 30 ? 'One task holds every <code>NYC</code> row, so 7 cores sit idle while it runs. In the Spark UI this shows as one task taking far longer than the median.' : 'Data is fairly even, so all tasks finish at about the same time.');
    }
    render();
  });

  // ------------------------------------------------------------------ data-skipping
  register('data-skipping', (host) => {
    const { stage, caption, controls } = frame(host, 'Data skipping: min/max stats + clustering', 'move the filter value');
    let clustered = false, value = 42;
    const files = 8;
    const ranges = () => clustered
      ? Array.from({ length: files }, (_, i) => [i * 12.5, i * 12.5 + 12.4])
      : [[0, 99], [2, 97], [1, 100], [4, 95], [0, 98], [3, 99], [1, 96], [0, 100]];
    const slider = h('input', { type: 'range', min: 0, max: 100, value, class: 'viz-range' });
    const vLabel = h('code', {});
    slider.oninput = () => { value = +slider.value; render(); };
    const t1 = btn('Unclustered', () => { clustered = false; render(); });
    const t2 = btn('CLUSTER BY customer_id + OPTIMIZE', () => { clustered = true; render(); }, 'primary');
    controls.append(t1, t2, h('span', { class: 'small' }, 'WHERE customer_id ='), slider, vLabel);

    function render() {
      vLabel.textContent = value;
      const r = ranges();
      const read = r.filter(([a, b]) => value >= a && value <= b).length;
      flip(stage, () => {
        stage.innerHTML = '';
        stage.append(h('div', { class: 'ds-axis' },
          h('div', { class: 'ds-line', style: { left: value + '%' } }),
          r.map(([a, b], i) => {
            const hit = value >= a && value <= b;
            return h('div', { class: 'ds-row' },
              h('span', { class: 'ds-name' }, `file ${i + 1}`),
              h('div', { class: 'ds-track' },
                h('div', { class: 'ds-range ' + (hit ? 'read' : 'skip'), 'data-k': 'f' + i, style: { left: a + '%', width: Math.max(2, b - a) + '%' } })),
              h('span', { class: 'ds-state ' + (hit ? 'read' : 'skip') }, hit ? 'read' : 'skipped'));
          })),
        h('div', { class: 'skew-stat' }, h('b', {}, `${read} of ${files} files read`), ` · ~${read * 128} MB scanned`));
      });
      caption.innerHTML = clustered
        ? 'After clustering, each file covers a <b>narrow, non-overlapping</b> range of <code>customer_id</code>. The file statistics in the Delta log rule out almost every file before reading it.'
        : 'Each Delta file stores <b>min/max per column</b>. When rows are written in random order, every file spans almost the whole range, so nothing can be skipped.';
      t1.classList.toggle('primary', !clustered);
      t2.classList.toggle('primary', clustered);
    }
    render();
  });
})();
