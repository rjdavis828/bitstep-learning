// Interactive, animated teaching widgets.
//
// In a lesson, write:
//
//   ```viz
//   delta-log
//   ```
//
// and the widget registered under that name is mounted in its place.
'use strict';

(function () {
  const registry = {};

  // Small DOM builder: h('div', { class: 'x', onclick: fn }, child, 'text', [more])
  function h(tag, props, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v === false || v == null) continue;
      if (k === 'class') el.className = v;
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k === 'html') el.innerHTML = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat(Infinity)) {
      if (kid == null || kid === false) continue;
      el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    }
    return el;
  }

  const reducedMotion = () =>
    document.documentElement.dataset.motion === 'off' || matchMedia('(prefers-reduced-motion: reduce)').matches;

  const sleep = (ms) => new Promise((r) => setTimeout(r, reducedMotion() ? Math.min(ms, 60) : ms));

  // FLIP animation: elements with the same data-k glide from their old position to
  // their new one after `mutate()` re-renders. New elements fade in; an element with
  // data-from="<key>" starts from that key's old position (used for copies).
  function flip(root, mutate, duration = 650) {
    const before = new Map();
    root.querySelectorAll('[data-k]').forEach((el) => before.set(el.dataset.k, el.getBoundingClientRect()));
    mutate();
    if (reducedMotion()) return;
    root.querySelectorAll('[data-k]').forEach((el) => {
      const b = before.get(el.dataset.k) || (el.dataset.from && before.get(el.dataset.from));
      if (!b) {
        el.animate([{ opacity: 0, transform: 'scale(0.6)' }, { opacity: 1, transform: 'none' }],
          { duration: 380, easing: 'ease-out' });
        return;
      }
      const a = el.getBoundingClientRect();
      const dx = b.left - a.left, dy = b.top - a.top;
      if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
        el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }],
          { duration, easing: 'cubic-bezier(.2,.8,.2,1)' });
      }
    });
  }

  function pulse(el, cls = 'flash') {
    if (!el) return;
    el.classList.remove(cls);
    void el.offsetWidth; // restart the CSS animation
    el.classList.add(cls);
  }

  // Standard widget frame: title, stage, caption, controls.
  function frame(host, title, hint) {
    host.classList.add('viz-frame');
    const stage = h('div', { class: 'viz-stage' });
    const caption = h('div', { class: 'viz-caption', 'aria-live': 'polite' });
    const controls = h('div', { class: 'viz-controls' });
    host.append(
      h('div', { class: 'viz-title' }, h('span', { class: 'viz-badge' }, 'Interactive'), title,
        hint ? h('span', { class: 'viz-hint' }, hint) : null),
      stage, caption, controls,
    );
    return { stage, caption, controls };
  }

  const btn = (label, onclick, cls = '') => h('button', { class: 'viz-btn ' + cls, type: 'button', onclick }, label);

  // Step-through controller for narrated animations.
  function stepper({ controls, caption, steps, render }) {
    let i = 0, playing = false, timer = null;
    const prev = btn('← Back', () => go(i - 1));
    const next = btn('Next →', () => go(i + 1), 'primary');
    const play = btn('▶ Play', () => toggle());
    const reset = btn('Reset', () => { stop(); go(0); });
    const counter = h('span', { class: 'viz-count' });
    controls.append(prev, next, play, reset, counter);

    function go(n) {
      n = Math.max(0, Math.min(steps.length - 1, n));
      i = n;
      render(i);
      caption.innerHTML = steps[i];
      prev.disabled = i === 0;
      next.disabled = i === steps.length - 1;
      counter.textContent = `Step ${i + 1} of ${steps.length}`;
      if (i === steps.length - 1) stop();
    }
    function stop() { playing = false; clearInterval(timer); play.textContent = '▶ Play'; }
    function toggle() {
      if (playing) return stop();
      if (i === steps.length - 1) go(0);
      playing = true;
      play.textContent = '❚❚ Pause';
      timer = setInterval(() => go(i + 1), reducedMotion() ? 900 : 2200);
    }
    go(0);
    return { go };
  }

  function register(name, fn) { registry[name] = fn; }

  function mount(el) {
    const name = el.dataset.viz;
    const fn = registry[name];
    el.innerHTML = '';
    if (!fn) {
      el.className = 'viz-missing';
      el.textContent = `Unknown visual: ${name}`;
      return false;
    }
    try { fn(el); return true; } catch (e) {
      console.error('viz', name, e);
      el.className = 'viz-missing';
      el.textContent = `Couldn’t draw “${name}”: ${e.message}`;
      return false;
    }
  }

  function mountAll(root) {
    let ok = 0, failed = [];
    root.querySelectorAll('[data-viz]').forEach((el) => (mount(el) ? ok++ : failed.push(el.dataset.viz)));
    return { ok, failed };
  }

  window.Viz = { h, flip, pulse, frame, btn, stepper, sleep, register, mount, mountAll, reducedMotion, registry };
})();
