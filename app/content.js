// Loads the training material from ../content.
//
// content/phases.json lists phases in order, each with the Markdown files of its lessons.
// Each lesson file is:
//
//   ---
//   id: p1-delta-1            (stable id: progress is keyed on it)
//   title: Delta Lake I
//   week: 2
//   minutes: 60
//   type: lesson               lesson | project | interview | setup
//   track: de                  optional: de | analyst | ml (Phase 4 only)
//   workspace: Catalog=/explore/data; SQL editor=/sql/editor
//   ---
//   Markdown body…
//
//   ## Checklist
//   - [ ] A task you tick off
//
// The "## Checklist" section becomes the lesson's progress tasks.
'use strict';

(function () {
  const readText = window.studio && window.studio.readContent
    ? (rel) => window.studio.readContent(rel)
    : (rel) => fetch('../content/' + rel).then((r) => {
        if (!r.ok) throw new Error(`${rel}: HTTP ${r.status}`);
        return r.text();
      });

  function slug(s) {
    return String(s).toLowerCase().replace(/`/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48);
  }

  function parseFrontMatter(text) {
    const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
    if (!m) return { meta: {}, body: text };
    const meta = {};
    for (const line of m[1].split(/\r?\n/)) {
      const kv = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(line);
      if (kv) meta[kv[1]] = kv[2].replace(/\s+#.*$/, '').trim();
    }
    return { meta, body: text.slice(m[0].length) };
  }

  function parseWorkspaceLinks(value) {
    if (!value) return [];
    return value.split(';').map((pair) => {
      const i = pair.indexOf('=');
      if (i < 0) return null;
      return { label: pair.slice(0, i).trim(), path: pair.slice(i + 1).trim() };
    }).filter(Boolean);
  }

  // Splits the trailing "## Checklist" section off the body and turns it into tasks.
  function extractTasks(body) {
    const re = /^##\s+Checklist\s*$/im;
    const m = re.exec(body);
    if (!m) return { body, tasks: [] };
    const section = body.slice(m.index + m[0].length);
    const tasks = [];
    const seen = new Set();
    for (const line of section.split(/\r?\n/)) {
      const t = /^\s*[-*]\s+\[[ xX]\]\s+(.+?)\s*(?:\{#([\w-]+)\})?\s*$/.exec(line);
      if (!t) continue;
      let id = t[2] || slug(t[1]);
      while (seen.has(id)) id += '-x';
      seen.add(id);
      tasks.push({ id, text: t[1] });
    }
    return { body: body.slice(0, m.index).trimEnd(), tasks };
  }

  async function loadCurriculum() {
    const phases = JSON.parse(await readText('phases.json'));
    const out = [];
    for (const phase of phases) {
      const lessons = await Promise.all(phase.lessons.map(async (file) => {
        const raw = await readText(`${phase.dir}/${file}`);
        const { meta, body } = parseFrontMatter(raw);
        const { body: md, tasks } = extractTasks(body);
        return {
          id: meta.id || slug(file.replace(/\.md$/, '')),
          file: `${phase.dir}/${file}`,
          title: meta.title || file,
          week: meta.week !== undefined ? Number(meta.week) : null,
          minutes: meta.minutes ? Number(meta.minutes) : null,
          type: meta.type || 'lesson',
          track: meta.track || null,
          workspace: parseWorkspaceLinks(meta.workspace),
          body: md,
          tasks,
          phaseId: phase.id,
        };
      }));
      out.push({ id: phase.id, title: phase.title, weeks: phase.weeks, summary: phase.summary, lessons });
    }
    return out;
  }

  window.StudioContent = { loadCurriculum, parseFrontMatter, extractTasks };
})();
