// ML / AI and analytics visuals: model registry aliases, RAG retrieval, chunking,
// drift (PSI) and the "average of averages" trap.
'use strict';

(function () {
  const { h, flip, frame, btn, register, pulse } = window.Viz;
  const fmt = (n, d = 2) => Number(n).toFixed(d);

  // ------------------------------------------------------------------ model-registry
  register('model-registry', (host) => {
    const { stage, caption, controls } = frame(host, 'Unity Catalog model registry: versions, aliases and who follows them',
      'train, promote, then check each consumer');
    let versions, alias, endpointV, batchV;
    function reset() {
      versions = [{ v: 1, mae: 3.12 }, { v: 2, mae: 2.84 }];
      alias = { champion: 1, challenger: 2 };
      endpointV = 1;
      batchV = null;
    }
    reset();

    const actions = {
      train() {
        const last = versions[versions.length - 1];
        const v = last.v + 1;
        versions.push({ v, mae: Math.max(1.6, last.mae - 0.15 - (v % 2) * 0.08) });
        alias.challenger = v;
        caption.innerHTML = `A new run was logged and <b>registered as version ${v}</b>. Versions are immutable. We point the <code>challenger</code> alias at it for evaluation. Nothing in production changed.`;
        render();
      },
      promote() {
        if (alias.challenger == null) { caption.innerHTML = 'No challenger to promote. Train a new version first.'; return; }
        alias.champion = alias.challenger;
        alias.challenger = null;
        caption.innerHTML = `<code>champion</code> now points to <b>v${alias.champion}</b>. Moving an alias is instant and reversible. But which consumers actually use the new version? Run the batch job and look at the endpoint.`;
        render();
      },
      rollback() {
        const prev = versions.filter((x) => x.v < alias.champion).pop();
        if (!prev) { caption.innerHTML = 'Champion is already the oldest version.'; return; }
        alias.champion = prev.v;
        caption.innerHTML = `Rollback = move the alias back to <b>v${prev.v}</b>. The next batch run loads it. The endpoint still needs its config updated.`;
        render();
      },
      batch() {
        batchV = alias.champion;
        caption.innerHTML = `The batch job loads <code>models:/…@champion</code>. The alias is <b>resolved when the model is loaded</b>, so this run used <b>v${batchV}</b>. Good practice: write the model version into the predictions table.`;
        render();
        pulse(stage.querySelector('.ml-consumer.batch'));
      },
      endpoint() {
        endpointV = alias.champion;
        caption.innerHTML = `The serving endpoint's config was updated to <b>v${endpointV}</b>. Endpoints serve a <b>pinned version</b>: they don't follow aliases by themselves, so promotion needs this deploy step (usually automated by a deployment job).`;
        render();
        pulse(stage.querySelector('.ml-consumer.serve'));
      },
    };

    controls.append(
      btn('Train + register', actions.train, 'primary'),
      btn('Promote challenger → champion', actions.promote),
      btn('Roll back champion', actions.rollback),
      btn('Run batch job (@champion)', actions.batch),
      btn('Update endpoint to champion', actions.endpoint),
      btn('Reset', () => { reset(); caption.innerHTML = 'Fresh registry: v1 is champion, v2 is challenger.'; render(); }));

    function render() {
      flip(stage, () => {
        stage.innerHTML = '';
        const best = Math.min(...versions.map((x) => x.mae));
        stage.append(
          h('div', { class: 'sk-label' }, 'workspace.ml.order_cancel_model'),
          h('div', { class: 'ml-versions' }, versions.map((x) => h('div', {
            class: 'ml-ver' + (alias.champion === x.v ? ' champ' : '') + (alias.challenger === x.v ? ' chall' : ''), 'data-k': 'v' + x.v,
          },
          h('b', {}, `Version ${x.v}`),
          h('span', { class: 'small' }, `val MAE ${fmt(x.mae)}${x.mae === best ? ' ★' : ''}`),
          h('div', { class: 'ml-tags' },
            alias.champion === x.v ? h('span', { class: 'ml-alias champ', 'data-k': 'a-champ' }, '@champion') : null,
            alias.challenger === x.v ? h('span', { class: 'ml-alias chall', 'data-k': 'a-chall' }, '@challenger') : null)))),
          h('div', { class: 'ml-consumers' },
            h('div', { class: 'ml-consumer batch' },
              h('b', {}, '🗓 Batch scoring job'),
              h('code', {}, 'models:/…@champion'),
              h('span', {}, batchV == null ? 'Not run yet' : `Last run used v${batchV}`),
              h('span', { class: 'ml-ok' }, 'Follows the alias at load time')),
            h('div', { class: 'ml-consumer serve' + (endpointV !== alias.champion ? ' stale' : '') },
              h('b', {}, '⚡ Serving endpoint'),
              h('code', {}, `entity_version: ${endpointV}`),
              h('span', {}, `Serving v${endpointV}`),
              endpointV !== alias.champion
                ? h('span', { class: 'ml-warn' }, `⚠ Champion is v${alias.champion}: endpoint not updated`)
                : h('span', { class: 'ml-ok' }, 'Matches champion'))));
      });
    }
    caption.innerHTML = 'Logged runs become <b>model versions</b> when registered. <b>Aliases</b> are movable labels. Try: train → promote → run the batch job → look at the endpoint.';
    render();
  });

  // ------------------------------------------------------------------ rag-retrieval
  register('rag-retrieval', (host) => {
    const { stage, caption, controls } = frame(host, 'Retrieval: the question becomes a vector, the nearest chunks become context',
      'pick a question, change k');
    const DOCS = {
      exp: { name: 'Expenses policy', color: 'var(--v1)', c: [22, 28] },
      pto: { name: 'Time-off policy', color: 'var(--v2)', c: [74, 26] },
      sec: { name: 'Security policy', color: 'var(--v3)', c: [28, 74] },
      onb: { name: 'Onboarding guide', color: 'var(--ok)', c: [72, 72] },
    };
    const TEXT = {
      exp: ['Meals up to $60/day are reimbursable', 'Submit receipts within 30 days', 'Flights need manager approval', 'Hotels: up to $250/night', 'Client gifts max $100', 'Mileage paid at the federal rate'],
      pto: ['Full-time staff get 25 days PTO', 'PTO accrues monthly', 'Carry over up to 5 days', 'Sick leave is separate and unlimited', 'Request PTO 2 weeks ahead', 'Public holidays follow the office calendar'],
      sec: ['Use SSO for every internal app', 'Never share access tokens', 'Report phishing to security@', 'Laptops must use disk encryption', 'Customer data stays in approved systems', 'Rotate service credentials every 90 days'],
      onb: ['Day 1: laptop and accounts', 'Week 1: shadow the on-call engineer', 'Your buddy answers process questions', 'First PR in your first two weeks', 'Read the data platform runbook', '30/60/90-day goals with your manager'],
    };
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const chunks = [];
    Object.entries(DOCS).forEach(([k, d]) => TEXT[k].forEach((t, i) => chunks.push({
      id: `${k}-${i}`, doc: k, text: t, x: d.c[0] + (rnd() - 0.5) * 26, y: d.c[1] + (rnd() - 0.5) * 24,
    })));
    const QUESTIONS = [
      { q: 'How much can I spend on dinner with a client?', x: 20, y: 25, ans: 'exp' },
      { q: 'How many vacation days do I get?', x: 77, y: 22, ans: 'pto' },
      { q: 'Can I paste my token into Slack for a teammate?', x: 31, y: 70, ans: 'sec' },
      { q: 'What should I do in my first week?', x: 69, y: 74, ans: 'onb' },
      { q: 'What is the CEO\'s favourite colour?', x: 50, y: 50, ans: null },
    ];
    let qi = 0, k = 3;
    const MIN_SCORE = 0.8;
    const sel = h('select', {}, QUESTIONS.map((q, i) => h('option', { value: i }, q.q)));
    sel.onchange = () => { qi = +sel.value; render(); };
    const kIn = h('input', { type: 'range', min: 1, max: 8, value: k, class: 'viz-range' });
    const kLab = h('span', { class: 'viz-count' });
    kIn.oninput = () => { k = +kIn.value; render(); };
    controls.append(h('span', { class: 'small' }, 'Question:'), sel, h('span', { class: 'small' }, 'k ='), kIn, kLab);

    function render() {
      kLab.textContent = `top ${k}`;
      const Q = QUESTIONS[qi];
      const scored = chunks.map((c) => ({ ...c, score: 1 - Math.hypot(c.x - Q.x, c.y - Q.y) / 110 }))
        .sort((a, b) => b.score - a.score);
      const top = scored.slice(0, k);
      const topIds = new Set(top.map((c) => c.id));
      const grounded = top[0].score >= MIN_SCORE;
      const lines = top.map((c) => `<line x1="${Q.x}" y1="${Q.y}" x2="${c.x}" y2="${c.y}" class="ml-ray"/>`).join('');
      const dots = chunks.map((c) => `<circle cx="${c.x}" cy="${c.y}" r="${topIds.has(c.id) ? 2.6 : 1.8}" fill="${DOCS[c.doc].color}" class="${topIds.has(c.id) ? 'ml-hit' : 'ml-dim'}"><title>${c.text}</title></circle>`).join('');
      const labels = Object.values(DOCS).map((d) => `<text x="${d.c[0]}" y="${d.c[1] - 15}" class="ml-doclabel">${d.name}</text>`).join('');
      stage.innerHTML = '';
      stage.append(h('div', { class: 'ml-rag' },
        h('div', { class: 'ml-space', html: `<svg viewBox="0 0 100 100" preserveAspectRatio="xMidYMid meet">${labels}${lines}${dots}<circle cx="${Q.x}" cy="${Q.y}" r="3" class="ml-q"/><text x="${Q.x + 4}" y="${Q.y + 1}" class="ml-qlabel">question</text></svg>` }),
        h('div', { class: 'ml-ctx' },
          h('div', { class: 'sk-label' }, `Retrieved context (k=${k})`),
          top.map((c, i) => h('div', { class: 'ml-chunk', style: { borderLeftColor: DOCS[c.doc].color } },
            h('code', {}, `[${c.id}]`), ' ', c.text, h('span', { class: 'ml-score' + (c.score < MIN_SCORE ? ' low' : '') }, fmt(c.score)))),
          h('div', { class: 'ml-answer ' + (grounded ? 'ok' : 'none') }, grounded
            ? `✓ Answer grounded in ${top.filter((c) => c.score >= MIN_SCORE).length} relevant chunk(s), with citations`
            : '∅ Best score below the threshold → "That\'s not in the docs."'))));
      const offTopic = top.filter((c) => Q.ans && c.doc !== Q.ans).length;
      caption.innerHTML = !Q.ans
        ? 'Nothing in the docs is close to this question. A good system <b>refuses</b> instead of letting the model guess: check the top similarity score and tell the prompt to say "not in the docs".'
        : offTopic
          ? `With k=${k}, <b>${offTopic} chunk(s) come from another document</b>. Too large a k adds noise to the prompt (and cost); too small a k can miss the answer. Tune k with an evaluation set, not by feel.`
          : `All ${k} retrieved chunks come from the <b>${DOCS[Q.ans].name}</b>. Retrieval quality decides answer quality: most "the LLM is wrong" bugs are really retrieval bugs.`;
    }
    render();
  });

  // ------------------------------------------------------------------ chunking
  register('chunking', (host) => {
    const { stage, caption, controls } = frame(host, 'Chunking playground: size, overlap and where the cuts land', 'move the sliders');
    const TEXT = '## Expenses\nMeals with clients are reimbursable up to $60 per person. Alcohol is not reimbursable. ' +
      'Submit receipts in the expense tool within 30 days of the purchase.\n## Travel\nFlights must be approved by your manager before booking. ' +
      'Book economy for flights under six hours. Hotels are covered up to $250 per night in most cities.';
    let size = 120, overlap = 20, mode = 'chars';
    const sIn = h('input', { type: 'range', min: 50, max: 300, step: 10, value: size, class: 'viz-range' });
    const oIn = h('input', { type: 'range', min: 0, max: 80, step: 5, value: overlap, class: 'viz-range' });
    const sLab = h('span', { class: 'viz-count' }), oLab = h('span', { class: 'viz-count' });
    const modeSel = h('select', {},
      h('option', { value: 'chars' }, 'Fixed characters'),
      h('option', { value: 'sentences' }, 'Pack whole sentences'),
      h('option', { value: 'headers' }, 'Split on headers, then sentences'));
    sIn.oninput = () => { size = +sIn.value; render(); };
    oIn.oninput = () => { overlap = +oIn.value; render(); };
    modeSel.onchange = () => { mode = modeSel.value; render(); };
    controls.append(h('span', { class: 'small' }, 'Strategy:'), modeSel, h('span', { class: 'small' }, 'size'), sIn, sLab,
      h('span', { class: 'small' }, 'overlap'), oIn, oLab);

    const sentencesOf = (t) => t.split(/(?<=[.!?])\s+|\n/).map((s) => s.trim()).filter(Boolean);
    function pack(sents, section) {
      const out = [];
      let cur = '';
      for (const s of sents) {
        if (cur && (cur + ' ' + s).length > size) { out.push({ text: cur, section }); cur = ''; }
        cur = cur ? cur + ' ' + s : s;
      }
      if (cur) out.push({ text: cur, section });
      return out;
    }
    function make() {
      if (mode === 'chars') {
        const flat = TEXT.replace(/\s+/g, ' ');
        const out = [];
        const step = Math.max(10, size - overlap);
        for (let i = 0; i < flat.length; i += step) out.push({ text: flat.slice(i, i + size), section: null });
        return out;
      }
      if (mode === 'sentences') return pack(sentencesOf(TEXT.replace(/^## .*$/gm, '')), null);
      const parts = TEXT.split(/^## /m).filter(Boolean);
      return parts.flatMap((p) => {
        const [head, ...rest] = p.split('\n');
        return pack(sentencesOf(rest.join(' ')), head.trim());
      });
    }
    const cutMid = (t) => !/[.!?]$/.test(t.trim());

    function render() {
      sLab.textContent = `${size} chars`;
      oLab.textContent = mode === 'chars' ? `${overlap} chars` : 'n/a';
      oIn.disabled = mode !== 'chars';
      const cs = make();
      const cuts = cs.filter((c) => cutMid(c.text)).length;
      stage.innerHTML = '';
      stage.append(h('div', { class: 'ml-chunks' }, cs.map((c, i) => h('div', { class: 'ml-chunkbox' + (cutMid(c.text) ? ' cut' : ''), style: { borderColor: `var(--v${(i % 3) + 1})` } },
        h('div', { class: 'ml-chunkhead' }, `chunk ${i}`, c.section ? h('span', { class: 'ml-sec' }, `section: ${c.section}`) : null, h('span', {}, `${c.text.length} chars`)),
        h('div', {}, c.text)))));
      caption.innerHTML = `<b>${cs.length} chunks</b>, <b>${cuts}</b> cut mid-sentence. ` + (mode === 'chars'
        ? 'Fixed-size chunks are simple but split sentences and lose the heading, so a chunk saying "up to $250 per night" no longer says it\'s about <i>hotels</i>. Overlap softens cuts at the cost of duplicate text.'
        : mode === 'sentences'
          ? 'Packing whole sentences avoids broken sentences, but chunks still don\'t know which section they came from.'
          : 'Header-aware chunks keep each section together <b>and store the section as metadata</b> you can show, filter on, or prepend to the chunk text. Usually the best default for documentation.');
    }
    render();
  });

  // ------------------------------------------------------------------ drift-psi
  register('drift-psi', (host) => {
    const { stage, caption, controls } = frame(host, 'Data drift: population stability index (PSI) for one feature',
      'shift the production distribution');
    const BINS = 10;
    const normal = (x, m, s) => Math.exp(-0.5 * ((x - m) / s) ** 2);
    function dist(mean, sd) {
      const raw = Array.from({ length: BINS }, (_, i) => normal(i + 0.5, mean, sd) + 0.004);
      const t = raw.reduce((a, b) => a + b, 0);
      return raw.map((v) => v / t);
    }
    let shift = 0, spread = 1;
    const shIn = h('input', { type: 'range', min: -3, max: 3, step: 0.25, value: 0, class: 'viz-range' });
    const spIn = h('input', { type: 'range', min: 0.5, max: 2, step: 0.1, value: 1, class: 'viz-range' });
    shIn.oninput = () => { shift = +shIn.value; render(); };
    spIn.oninput = () => { spread = +spIn.value; render(); };
    controls.append(h('span', { class: 'small' }, 'mean shift'), shIn, h('span', { class: 'small' }, 'spread'), spIn,
      btn('Reset', () => { shift = 0; spread = 1; shIn.value = 0; spIn.value = 1; render(); }));

    function render() {
      const base = dist(5, 1.8);
      const cur = dist(5 + shift, 1.8 * spread);
      const psi = base.reduce((s, e, i) => s + (cur[i] - e) * Math.log(cur[i] / e), 0);
      const band = psi < 0.1 ? ['ok', 'Stable (< 0.1)'] : psi < 0.25 ? ['mid', 'Moderate shift (0.1–0.25): investigate'] : ['bad', 'Significant drift (> 0.25): alert, check upstream, consider retraining'];
      const max = Math.max(...base, ...cur);
      stage.innerHTML = '';
      stage.append(h('div', { class: 'ml-psi' },
        h('div', { class: 'ml-bars' }, base.map((e, i) => h('div', { class: 'ml-bin' },
          h('div', { class: 'ml-bar base', style: { height: `${(e / max) * 100}%` }, title: `training: ${fmt(e * 100, 1)}%` }),
          h('div', { class: 'ml-bar cur', style: { height: `${(cur[i] / max) * 100}%` }, title: `production: ${fmt(cur[i] * 100, 1)}%` }),
          h('span', { class: 'ml-binlab' }, `b${i + 1}`)))),
        h('div', { class: 'ml-psival ' + band[0] }, h('b', {}, `PSI = ${fmt(psi, 3)}`), h('span', {}, band[1])),
        h('div', { class: 'small' }, h('span', { class: 'ml-key base' }), ' training (baseline)  ', h('span', { class: 'ml-key cur' }), ' production (last 7 days)')));
      caption.innerHTML = 'PSI = Σ (prod% − train%) × ln(prod% / train%) over bins. It grows when production data no longer looks like the training data. ' +
        'Drift isn\'t proof the model got worse (check accuracy once labels arrive), but it\'s an early warning, and often a sign of an <b>upstream data bug</b>.';
    }
    render();
  });

  // ------------------------------------------------------------------ avg-of-avg
  register('avg-of-avg', (host) => {
    const { stage, caption, controls } = frame(host, 'Why you never average a ratio: AOV over three days', 'try the scenarios');
    const SCEN = {
      even: [['Mon', 1000, 10], ['Tue', 1100, 11], ['Wed', 900, 9]],
      tiny: [['Mon', 1000, 10], ['Tue', 100, 1], ['Wed', 3000, 10]],
      promo: [['Fri', 2000, 40], ['Sat', 9000, 30], ['Sun', 400, 2]],
    };
    let sc = 'tiny';
    controls.append(
      btn('Similar days', () => { sc = 'even'; render(); }),
      btn('One tiny day', () => { sc = 'tiny'; render(); }, 'primary'),
      btn('Promo weekend', () => { sc = 'promo'; render(); }));
    function render() {
      const rows = SCEN[sc];
      const aovs = rows.map((r) => r[1] / r[2]);
      const avgAvg = aovs.reduce((a, b) => a + b, 0) / aovs.length;
      const rev = rows.reduce((s, r) => s + r[1], 0), n = rows.reduce((s, r) => s + r[2], 0);
      const truth = rev / n;
      const err = Math.abs(avgAvg - truth) / truth;
      stage.innerHTML = '';
      stage.append(
        h('table', { class: 'viz-table' },
          h('tr', {}, h('th', {}, 'day'), h('th', {}, 'net_revenue'), h('th', {}, 'net_orders'), h('th', {}, 'daily AOV')),
          rows.map((r, i) => h('tr', {}, h('td', {}, r[0]), h('td', {}, r[1].toLocaleString()), h('td', {}, r[2]), h('td', {}, fmt(aovs[i])))),
          h('tr', { class: 'old' }, h('td', {}, 'total'), h('td', {}, rev.toLocaleString()), h('td', {}, n), h('td', {}, ''))),
        h('div', { class: 'ml-compare' },
          h('div', { class: 'ml-cmp bad' }, h('span', {}, 'AVG(daily AOV)'), h('b', {}, fmt(avgAvg))),
          h('div', { class: 'ml-cmp ok' }, h('span', {}, 'SUM(revenue) / SUM(orders)'), h('b', {}, fmt(truth)))));
      caption.innerHTML = err < 0.01
        ? 'When days are similar the two numbers almost agree, which is why the bug survives testing.'
        : `Averaging the daily ratios is off by <b>${fmt(err * 100, 1)}%</b>: every day gets equal weight, however many orders it had. Store numerators and denominators; compute the ratio at query time (metric view measures do exactly this).`;
    }
    render();
  });
})();
