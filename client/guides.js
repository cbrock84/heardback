// Heardback page guides: help for the page in front of you, from the same ? button.
//
// On load the widget asks the app for this page's guide (GET <base>/guide?page=/path). With one, the
// ? opens a small menu: Help for this page, and Send feedback. Without one, the ? opens the feedback
// form as before. The guide panel shows numbered steps; Show me marks each step's part of the page
// (its CSS selector), scrolls to it, and moves on when that part is used. A guide opens by itself the
// first time someone visits its page, once per version. Opens, Show me, finished and Did this help are
// counted per guide per day, with no one's name on them.
//
// Steps are set with textContent, so a guide cannot put markup on the page; **words** show in bold.
// Imported by feedback.js. Works inside the embed's shadow root: the menu and panel live with the
// widget, and the mark goes on the host page's own element (the .fb-spot rule is in feedback.css and
// the embed's page styles).

const SEEN = 'hb-guide:';

/** Sets up the menu and the panel. Returns { fab(): true when it handled the ? press }. */
export function pageGuides({ root, credentials = 'same-origin', headers = () => ({}) }) {
  const none = { fab: () => false };
  const url = root?.dataset.fbGuide;
  const fab = root?.querySelector('[data-fb-fab]'), menu = root?.querySelector('[data-fb-menu]'), panel = root?.querySelector('[data-fb-guide-panel]');
  if (!url || !fab || !menu || !panel) return none;

  const $ = sel => panel.querySelector(sel);
  const title = $('[data-fb-guide-title]'), list = $('[data-fb-steps]'), count = $('[data-fb-step-count]'), missing = $('[data-fb-step-missing]');
  const showBtn = $('[data-fb-show]'), back = $('[data-fb-back]'), next = $('[data-fb-next]'), thanks = $('[data-fb-thanks]');
  const votes = [...panel.querySelectorAll('[data-fb-vote]')];
  const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  let guide = null, at = -1, spot = null, waiting = null, loadedFor = null, missed = new Set();

  const send = kind => {
    if (!guide) return;
    fetch(`${url}/event`, { method: 'POST', credentials, headers: { 'content-type': 'application/json', ...headers() }, body: JSON.stringify({ page: guide.page, kind }) }).catch(() => {});
  };

  // ---- The menu ----
  const items = () => [...menu.querySelectorAll('[role="menuitem"]')].filter(i => !i.hidden);
  const closeMenu = focus => { menu.hidden = true; fab.setAttribute('aria-expanded', 'false'); if (focus) fab.focus(); };
  const openMenu = () => { menu.hidden = false; fab.setAttribute('aria-expanded', 'true'); items()[0]?.focus(); };
  menu.addEventListener('keydown', e => {
    const all = items(), i = all.indexOf(e.target);
    if (e.key === 'Escape') { e.preventDefault(); closeMenu(true); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); all[(i + 1) % all.length]?.focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); all[(i - 1 + all.length) % all.length]?.focus(); }
    else if (e.key === 'Tab') closeMenu(false);
  });
  // Every item closes the menu; Send feedback is a [data-fb-open] button, which feedback.js opens.
  for (const item of items()) item.addEventListener('click', () => closeMenu(false));
  root.querySelector('[data-fb-help]')?.addEventListener('click', () => show('open'));
  document.addEventListener('click', e => { if (!menu.hidden && !e.composedPath().includes(root)) closeMenu(false); });

  // ---- The panel ----
  function rich(el, text) {
    el.textContent = '';
    String(text).split('**').forEach((part, i) => {
      if (!part) return;
      if (i % 2) { const b = document.createElement('strong'); b.textContent = part; el.append(b); } else el.append(part);
    });
  }
  function fill() {
    title.textContent = guide.title;
    list.textContent = '';
    for (const st of guide.steps) { const li = document.createElement('li'); rich(li, st.text); list.append(li); }
    showBtn.hidden = !guide.steps.some(st => st.target);
    for (const v of votes) v.disabled = false;
    thanks.hidden = true;
  }

  /** What a step points at, when it is on the page and on screen. A hidden field marks its form's button. */
  function target(st) {
    if (!st?.target) return null;
    let el = null;
    try { el = document.querySelector(st.target); } catch { return null; }
    if (el && el.type === 'hidden') el = el.form?.querySelector('button, [type="submit"]') || null;
    return el && el.getClientRects().length ? el : null;
  }
  function unmark() {
    spot?.classList.remove('fb-spot');
    if (spot && waiting) { spot.removeEventListener('click', waiting); spot.removeEventListener('change', waiting); }
    spot = null; waiting = null;
  }
  function step(n) {
    unmark();
    at = n;
    [...list.children].forEach((li, k) => { li.classList.toggle('fb-now', k === at); li.classList.toggle('fb-done', k < at); if (k === at) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current'); });
    count.hidden = false;
    count.textContent = `Step ${at + 1} of ${guide.steps.length}`;
    back.hidden = false; back.disabled = at === 0;
    next.hidden = false; next.textContent = at === guide.steps.length - 1 ? 'Done' : 'Next';
    showBtn.hidden = true;
    const st = guide.steps[at], el = target(st);
    missing.hidden = !!el || !st.target;
    // A step whose part of the page is not there: counted once per page load, so a broken guide shows on the Guides page.
    if (!el && st.target && !missed.has(at)) { missed.add(at); send(`miss${at + 1}`); }
    if (!el) return;
    spot = el;
    el.classList.add('fb-spot');
    el.scrollIntoView({ block: 'center', behavior: reduced() ? 'auto' : 'smooth' });
    // Using the marked part moves on (a link or a submit may leave the page first, which is fine).
    waiting = () => { if (at < guide.steps.length - 1) setTimeout(() => step(at + 1), 0); };
    el.addEventListener('click', waiting, { once: true });
    if (el.matches('input, select, textarea')) el.addEventListener('change', waiting, { once: true });
  }
  function reset() {
    unmark(); at = -1;
    for (const li of list.children) { li.classList.remove('fb-now', 'fb-done'); li.removeAttribute('aria-current'); }
    count.hidden = true; missing.hidden = true; back.hidden = true; next.hidden = true;
    showBtn.hidden = !guide?.steps.some(st => st.target);
  }
  function show(kind) {
    if (!guide) return;
    reset();
    panel.hidden = false;
    send(kind);
    title.focus({ preventScroll: true });
  }
  const hide = focus => { reset(); panel.hidden = true; if (focus) fab.focus(); };

  $('[data-fb-guide-close]').addEventListener('click', () => hide(true));
  panel.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); hide(true); } });
  showBtn.addEventListener('click', () => { send('show'); step(0); });
  back.addEventListener('click', () => { if (at > 0) step(at - 1); });
  next.addEventListener('click', () => { if (at >= guide.steps.length - 1) { send('done'); hide(true); } else step(at + 1); });
  for (const v of votes) v.addEventListener('click', () => {
    send(v.dataset.fbVote);
    for (const o of votes) o.disabled = true;
    thanks.hidden = false;
  });

  // ---- Which guide, on this page ----
  const seenKey = g => `${SEEN}${g.page}`;
  const seen = g => { try { return localStorage.getItem(seenKey(g)) === String(g.version); } catch { return true; } };
  const markSeen = g => { try { localStorage.setItem(seenKey(g), String(g.version)); } catch { /* private mode */ } };
  function labels() {
    fab.setAttribute('aria-haspopup', guide ? 'menu' : 'dialog');
    fab.setAttribute('aria-label', guide ? 'Help and feedback for this page' : 'Send feedback about this page');
    fab.title = guide ? 'Help and feedback' : 'Send feedback';
  }
  async function load() {
    const path = location.pathname;
    if (path === loadedFor) return;
    loadedFor = path;
    if (guide) hide(false);
    closeMenu(false);
    guide = null; missed = new Set(); labels();
    try {
      const res = await fetch(`${url}?page=${encodeURIComponent(path)}`, { credentials, headers: headers() });
      const out = res.ok ? await res.json() : null;
      if (loadedFor !== path || !out?.guide?.steps?.length) return;
      guide = out.guide;
    } catch { return; }
    labels(); fill();
    // First visit: open by itself once, unless the feedback form is open.
    if (guide.auto && !seen(guide) && !root.querySelector('dialog[open]')) { markSeen(guide); show('auto'); }
    else markSeen(guide);
  }
  // Apps that change pages without a reload: look again after each page change.
  for (const k of ['pushState', 'replaceState']) {
    const plain = history[k].bind(history);
    history[k] = (...a) => { const out = plain(...a); queueMicrotask(load); return out; };
  }
  addEventListener('popstate', load);
  load();

  return {
    fab() {
      if (!guide) return false;
      if (menu.hidden) openMenu(); else closeMenu(false);
      return true;
    },
  };
}
