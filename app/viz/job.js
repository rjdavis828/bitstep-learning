// On-the-job visuals: an interactive debugging triage tree.
'use strict';

(function () {
  const { h, frame, btn, register } = window.Viz;

  const TREE = {
    start: { q: 'What are you seeing?', opts: [
      ['A job or pipeline failed', 'failed'], ['It succeeded, but the numbers look wrong', 'wrong'],
      ['It\'s much slower than usual', 'slow'], ['The data is stale', 'stale']] },

    failed: { q: 'Open the failed run and read the first real error (scroll past the stack trace). What kind is it?', opts: [
      ['TABLE_OR_VIEW_NOT_FOUND / UNRESOLVED_COLUMN', 'f_missing'], ['PERMISSION_DENIED / INSUFFICIENT_PERMISSIONS', 'f_perm'],
      ['CAST_INVALID_INPUT / DIVIDE_BY_ZERO', 'f_ansi'], ['DELTA_MULTIPLE_SOURCE_ROW_MATCHING… (MERGE)', 'f_merge'],
      ['Schema mismatch / UnknownFieldException', 'f_schema'], ['Concurrent… exception', 'f_conc'],
      ['Out of memory / driver crashed', 'f_oom'], ['Expectation violation (pipeline FAIL UPDATE)', 'f_expect']] },
    f_missing: { fix: '<b>Name or location changed.</b> Check: (1) the fully qualified name <code>catalog.schema.table</code>, especially dev vs. prod prefixes from bundles; (2) whether an upstream team renamed or dropped the column (check <b>lineage</b> and <code>DESCRIBE HISTORY</code>); (3) case and typos (the error suggests similar names). Fix the reference or coordinate with the producer. A column rename is a breaking change they should have announced.' },
    f_perm: { fix: '<b>The identity running the job lacks a privilege.</b> Jobs run as their <i>owner or run-as identity</i> (often a service principal), not as you. Check <code>SHOW GRANTS</code> on the catalog, schema and table: it needs <code>USE CATALOG</code> + <code>USE SCHEMA</code> + <code>SELECT</code>/<code>MODIFY</code>. Ask the owner to grant to the <b>group or service principal</b>, never ALL PRIVILEGES "just to unblock".' },
    f_ansi: { fix: '<b>ANSI mode caught bad data</b> (good: it didn\'t silently become NULL). Find the bad rows: <code>SELECT * FROM src WHERE try_cast(col AS INT) IS NULL AND col IS NOT NULL</code>. Decide on purpose: quarantine them (expectations), use <code>try_cast</code>/<code>try_divide</code> where NULL is the right answer, and tell the producer if the source broke its contract.' },
    f_merge: { fix: '<b>The MERGE source has duplicate keys</b>: two source rows match one target row. Dedupe the source first with <code>QUALIFY ROW_NUMBER() OVER (PARTITION BY key ORDER BY updated_ts DESC) = 1</code>. Then ask <i>why</i> duplicates appeared (re-sent files? a join fan-out upstream?) and add a test or expectation for it.' },
    f_schema: { fix: '<b>The source schema changed.</b> Auto Loader in <code>addNewColumns</code> mode stops the stream once on new columns by design, and a <b>retry</b> picks them up (that\'s why jobs have retries). For writes, a mismatch means the DataFrame no longer matches the table: decide whether to evolve deliberately (<code>mergeSchema</code>) or fix the code. Check <code>_rescued_data</code> for values that didn\'t fit.' },
    f_conc: { fix: '<b>Two writers touched the same files at once</b> (e.g. a backfill and the daily job, or two MERGE jobs). Options: don\'t run them concurrently (<code>max_concurrent_runs: 1</code>, task dependencies), make them write disjoint data (clustering keys / <code>replaceWhere</code> on different dates), on recent runtimes, tables with deletion vectors or liquid clustering get row-level concurrency, which avoids many of these conflicts; and add retries. Then repair the run.' },
    f_oom: { fix: '<b>Usually a driver-side collect.</b> Look for <code>.collect()</code>, <code>.toPandas()</code>, or a huge broadcast on large data. Keep work distributed (aggregate first, write to a table, use <code>limit</code> when exploring). If it\'s executor-side: skew or a fan-out join multiplied rows. Check row counts after each join. Bigger compute is the last resort, not the first.' },
    f_expect: { fix: '<b>A data-quality rule you set to FAIL tripped. It did its job.</b> Query the event log or the quarantine for the violating rows, find the source (a new file? a producer bug?), and decide: fix the data upstream, quarantine instead of fail, or update the rule if the business rule changed (with a PR and a note).' },

    wrong: { q: 'Compare counts layer by layer (source files → bronze → silver → gold). Where do they first diverge?', opts: [
      ['Gold has MORE rows/revenue than silver supports', 'w_more'], ['Rows are missing between layers', 'w_less'],
      ['Counts match, but the metric differs from another report', 'w_def'], ['Only recent days look wrong', 'w_recent']] },
    w_more: { fix: '<b>Classic fan-out or duplicates.</b> Check grain: <code>SELECT key, COUNT(*) FROM gold GROUP BY key HAVING COUNT(*) > 1</code>. Usual causes: a join to a dimension with several rows per key (SCD2 without a point-in-time condition, missing <code>is_current</code>), duplicate source files, or an append that should have been a MERGE. Fix the join or dedupe, then add a grain test to the quality gate.' },
    w_less: { fix: '<b>Something is filtering or dropping rows.</b> Check: (1) the quarantine table and expectation metrics; (2) INNER joins that should be LEFT (unknown dimension members); (3) filters on NULLs (<code>col != \'x\'</code> also drops NULLs); (4) time-zone boundaries on date filters; (5) watermark-dropped late data in streams.' },
    w_def: { fix: '<b>Probably a definition difference, not a bug.</b> Compare the two queries side by side: gross vs. net, order date vs. ship date, UTC vs. local time, included statuses, currency, test accounts. Write the agreed definition down (and in a metric view) so it can\'t drift again.' },
    w_recent: { fix: '<b>Late or incomplete data.</b> Recent periods often aren\'t complete yet (late files, statuses still changing). Check freshness and late-arrival patterns, show "data complete through" on dashboards, and design reprocessing windows (e.g. recompute the last 3 days every run).' },

    slow: { q: 'Compare this run with a normal one (run history, query profile). What changed?', opts: [
      ['Much more data than usual', 's_volume'], ['Same data, but one task/stage takes forever', 's_skew'],
      ['Reads far more bytes than the query needs', 's_scan'], ['Lots of tiny files / long listing', 's_small']] },
    s_volume: { fix: '<b>Volume growth or reprocessing.</b> Did someone trigger a full refresh, a backfill, or did an incremental step start reprocessing everything (lost checkpoint, changed MV definition)? Check the input row counts. Make sure only new data is processed.' },
    s_skew: { fix: '<b>Skew.</b> In the profile, one task processes far more rows than the rest, often a NULL or "unknown" key or one giant customer. AQE skew handling helps; also filter or handle the hot key separately, or salt it. See the skew widget in "How Spark runs your code".' },
    s_scan: { fix: '<b>No data skipping.</b> The filter columns aren\'t clustered, or the filter wraps the column in a function (<code>WHERE date(ts) = …</code>). Use liquid clustering on common filter columns, filter on raw columns, and select only the columns you need.' },
    s_small: { fix: '<b>Small-files problem.</b> Frequent small appends or streams create many tiny files. Run <code>OPTIMIZE</code> (or rely on predictive optimization and auto compaction), and check whether micro-batches could be less frequent.' },

    stale: { q: 'Is the job running and succeeding?', opts: [
      ['It isn\'t running (paused, schedule, dependency)', 'st_notrun'], ['It succeeds but processes 0 new rows', 'st_zero'], ['It fails or retries every time', 'failed']] },
    st_notrun: { fix: '<b>Scheduling issue.</b> Check: schedule paused (dev-mode bundles pause schedules!), a file-arrival trigger waiting on a path that changed, an upstream job it depends on not finishing, or <code>max_concurrent_runs</code> blocking because a previous run hangs. Add a freshness alert so you hear about this before stakeholders do.' },
    st_zero: { fix: '<b>The source stopped delivering, or you\'re reading the wrong place.</b> Check the landing path for new files, the producer\'s status, and whether the path or credentials changed. For streams, check the checkpoint\'s committed offsets. A successful run that processes 0 rows is the most dangerous kind of failure, so alert on it.' },
  };

  register('debug-triage', (host) => {
    const { stage, caption, controls } = frame(host, 'Debugging triage: from symptom to likely cause', 'click through a real scenario');
    let path = ['start'];
    function render() {
      const node = TREE[path[path.length - 1]];
      stage.innerHTML = '';
      stage.append(
        h('div', { class: 'dt-crumbs' }, path.map((id, i) => h('button', {
          class: 'dt-crumb', type: 'button', onclick: () => { path = path.slice(0, i + 1); render(); },
        }, i === 0 ? 'Start' : (TREE[path[i - 1]].opts.find((o) => o[1] === id) || ['…'])[0]))),
        node.q
          ? h('div', { class: 'dt-node' }, h('div', { class: 'dt-q' }, node.q),
            h('div', { class: 'dt-opts' }, node.opts.map(([label, next]) => h('button', {
              class: 'dt-opt', type: 'button', onclick: () => { path.push(next); render(); },
            }, label))))
          : h('div', { class: 'dt-fix', html: node.fix }));
      caption.innerHTML = node.q
        ? 'Debugging is a search: narrow the problem with cheap checks before changing anything.'
        : 'After fixing: <b>add a test, expectation or alert</b> so this failure is caught automatically next time, and write it in the runbook.';
    }
    controls.append(btn('Start over', () => { path = ['start']; render(); }));
    render();
  });
})();
