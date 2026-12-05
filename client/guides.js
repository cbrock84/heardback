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

const SEEN = 'hb-guide:', RESUME = 'hb-guide-at';
const FIELD = 'input:not([type=button]):not([type=submit]):not([type=checkbox]):not([type=radio]), select, textarea';

/**
 * Sets up the menu and the panel. Returns { fab(): true when it handled the ? press }. `report(preset)`
 * opens the feedback form pinned to the guide: on a No answer, and on "This step is wrong".
 */
export function pageGuides({ root, credentials = 'same-origin', headers = () => ({}), report = null }) {
  const none = { fab: () => false };
  const url = root?.dataset.fbGuide;
  const fab = root?.querySelector('[data-fb-fab]'), menu = root?.querySelector('[data-fb-menu]'), panel = root?.querySelector('[data-fb-guide-panel]');
  if (!url || !fab || !menu || !panel) return none;

  const $ = sel => panel.querySelector(sel);
  const title = $('[data-fb-guide-title]'), list = $('[data-fb-steps]'), count = $('[data-fb-step-count]'), missing = $('[data-fb-step-missing]');
  const showBtn = $('[data-fb-show]'), back = $('[data-fb-back]'), next = $('[data-fb-next]'), thanks = $('[data-fb-thanks]');
  const votes = [...panel.querySelectorAll('[data-fb-vote]')], wrong = $('[data-fb-step-wrong]');
  const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  let guide = null, at = -1, spot = null, waiting = null, loadedFor = null, missed = new Set(), poll = null, voted = false, finished = false;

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
    // Each step keeps its own number when a phone shows only the current one.
    guide.steps.forEach((st, k) => { const li = document.createElement('li'); li.value = k + 1; rich(li, st.text); list.append(li); });
    showBtn.hidden = !guide.steps.some(st => st.target);
    voted = false;
    for (const v of votes) v.removeAttribute('aria-disabled');
    thanks.hidden = true;
  }

  /**
   * What a step points at: { el } when it is on screen, { hidden: true } when it is on the page but not
   * showing (a closed tab or section), or {} when nothing matches. A hidden field marks its form's button.
   */
  function target(st) {
    let el = null;
    try { el = document.querySelector(st.target); } catch { return {}; }
    if (el && el.type === 'hidden') el = el.form?.querySelector('button, [type="submit"]') || null;
    if (!el) return {};
    return el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden' ? { el } : { hidden: true };
  }
  function unmark() {
    clearInterval(poll); poll = null;
    spot?.classList.remove('fb-spot');
    if (spot && waiting) { spot.removeEventListener('click', waiting); spot.removeEventListener('change', waiting); }
    spot = null; waiting = null;
  }
  const narrow = () => matchMedia('(max-width: 640px)').matches;
  const save = () => { try { sessionStorage.setItem(RESUME, JSON.stringify({ page: guide.page, version: guide.version, at })); } catch { /* private mode */ } };
  const forget = () => { try { sessionStorage.removeItem(RESUME); } catch { /* private mode */ } };
  function mark(el) {
    missing.hidden = true;
    spot = el;
    el.classList.add('fb-spot');
    // On a phone the panel fills the lower half, so the marked part goes to the top.
    el.scrollIntoView({ block: narrow() ? 'start' : 'center', behavior: reduced() ? 'auto' : 'smooth' });
    // Using the marked part moves on. A field moves on once it is changed, not when it is clicked into.
    // A link or a submit may leave the page first: the walkthrough picks up again on the next page.
    waiting = () => {
      if (at < guide.steps.length - 1) { at += 1; save(); setTimeout(() => step(at), 0); }
      else { finish(); forget(); }
    };
    if (el.matches(FIELD)) el.addEventListener('change', waiting, { once: true });
    else el.addEventListener('click', waiting, { once: true });
  }
  function step(n) {
    unmark();
    at = n;
    [...list.children].forEach((li, k) => { li.classList.toggle('fb-now', k === at); li.classList.toggle('fb-done', k < at); if (k === at) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current'); });
    count.hidden = false;
    // The visible line is the step number; screen readers also hear the step itself.
    count.textContent = `Step ${at + 1} of ${guide.steps.length}`;
    const said = document.createElement('span');
    said.className = 'fb-sr';
    said.textContent = `: ${guide.steps[at].text.replace(/\*\*/g, '')}`;
    count.append(said);
    panel.classList.add('fb-walking');
    save();
    back.hidden = false; back.disabled = at === 0;
    next.hidden = false; next.textContent = at === guide.steps.length - 1 ? 'Done' : 'Next';
    showBtn.hidden = true;
    if (wrong) wrong.hidden = !report;
    const st = guide.steps[at], cur = at;
    missing.hidden = true;
    if (!st.target) return;
    const first = target(st);
    if (first.el) return mark(first.el);
    // Not showing yet: look again for a moment (pages that draw late), then keep watching while the hint asks
    // the person to open the right tab. Only a part that is not on the page at all counts as a broken step,
    // once per page load, so the Guides page and the team alert are not set off by a closed tab.
    let tries = 0;
    poll = setInterval(() => {
      if (at !== cur) return clearInterval(poll);
      const t = target(st);
      if (t.el) { clearInterval(poll); poll = null; return mark(t.el); }
      tries += 1;
      if (tries === 8) {
        missing.hidden = false;
        if (!t.hidden && !missed.has(cur)) { missed.add(cur); send(`miss${cur + 1}`); }
      }
      if (tries > 240) { clearInterval(poll); poll = null; }
    }, 250);
  }
  const finish = () => { if (!finished) { finished = true; send('done'); } };
  function reset() {
    unmark(); at = -1; finished = false; panel.classList.remove('fb-walking');
    for (const li of list.children) { li.classList.remove('fb-now', 'fb-done'); li.removeAttribute('aria-current'); }
    count.hidden = true; missing.hidden = true; back.hidden = true; next.hidden = true;
    if (wrong) wrong.hidden = true;
    showBtn.hidden = !guide?.steps.some(st => st.target);
  }
  function show(kind) {
    if (!guide) return;
    closeMenu(false);
    reset();
    panel.hidden = false;
    if (kind) send(kind);
    // Opening by itself leaves keyboard focus where the page put it.
    if (kind !== 'auto') title.focus({ preventScroll: true });
  }
  const hide = focus => { reset(); forget(); panel.hidden = true; if (focus) fab.focus(); };

  $('[data-fb-guide-close]').addEventListener('click', () => hide(true));
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !panel.hidden && !root.querySelector('dialog[open]')) { e.preventDefault(); hide(e.composedPath().includes(root)); } });
  showBtn.addEventListener('click', () => { send('show'); step(0); next.focus(); });
  back.addEventListener('click', () => { if (at > 0) step(at - 1); });
  next.addEventListener('click', () => { if (at >= guide.steps.length - 1) { finish(); hide(true); } else step(at + 1); });
  // The guide's own report: the form opens with the guide and step attached, so a fix to the guide can be
  // told to the person who asked (Tell them it's fixed on the Guides page).
  const pin = kind => {
    const n = at >= 0 ? at : -1, st = n >= 0 ? guide.steps[n] : null;
    const preset = { kind, guide: guide.page, step: n >= 0 ? n + 1 : null, selector: st?.target || '',
      text: `${guide.title}${n >= 0 ? `, step ${n + 1}` : ''}: ` };
    hide(false);
    report(preset);
  };
  wrong?.addEventListener('click', () => pin('problem'));
  for (const v of votes) v.addEventListener('click', () => {
    if (voted) return;
    voted = true;
    send(v.dataset.fbVote);
    for (const o of votes) o.setAttribute('aria-disabled', 'true');
    thanks.hidden = false;
    if (v.dataset.fbVote === 'no' && report) pin('question');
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
  const modal = () => { try { return !!document.querySelector('dialog:modal'); } catch { return !!document.querySelector('dialog[open]'); } };
  async function load() {
    const path = location.pathname;
    if (path === loadedFor) return;
    loadedFor = path;
    let resume = null;
    try { resume = JSON.parse(sessionStorage.getItem(RESUME) || 'null'); } catch { /* none */ }
    if (guide) { reset(); panel.hidden = true; }
    closeMenu(false);
    guide = null; missed = new Set(); labels();
    try {
      const res = await fetch(`${url}?page=${encodeURIComponent(path)}`, { credentials, headers: headers() });
      const out = res.ok ? await res.json() : null;
      if (loadedFor !== path || !out?.guide?.steps?.length) return;
      guide = out.guide;
    } catch { return; }
    labels(); fill();
    // A walkthrough that left the page (a marked link or a submit) carries on here when this page has the same guide.
    if (resume && resume.page === guide.page && resume.version === guide.version && resume.at < guide.steps.length) {
      markSeen(guide); show(null); step(resume.at); return;
    }
    forget();
    // First visit: open by itself once, unless the feedback form or one of the page's own dialogs is open.
    if (guide.auto && !seen(guide) && !root.querySelector('dialog[open]') && !modal()) { markSeen(guide); show('auto'); }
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
      // The menu goes in front: an open guide closes so the menu is never hidden behind it.
      if (menu.hidden) { if (!panel.hidden) hide(false); openMenu(); } else closeMenu(false);
      return true;
    },
  };
}
