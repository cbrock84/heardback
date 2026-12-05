// Heardback client: the feedback button. Opens the form, takes a screenshot of what is on screen,
// lets the person mark it up or pick the exact element they mean, and sends it with the page
// address, screen size, browser, the last clicks and page changes, and the page's script errors
// and failed requests. Also reports script errors as they happen (at most 3
// per page load). No framework; works under a strict CSP (script-src 'self'; connect-src 'self').
//
// Load as <script type="module" src="/assets/feedback.js"></script> right before </body>, after the
// widget markup (widget.html). Pages without the widget get only the error listeners.
// On another site, /embed.js loads this file into a shadow root and sets window.__heardback; reports
// then go to the Heardback app across origins, with no cookies.
// Page guides (the ? menu, Help for this page, Show me) are in guides.js, next to this file.

import { pageGuides } from './guides.js';
import { guideRecorder } from './recorder.js';

// ---- Host settings ----
// Self-hosted font files to embed in screenshots: [family, weight or range, same-origin URL].
// Leave empty to let the library read the page's own @font-face rules (works when they are
// same-origin and the CSP allows it); if that fails too, text renders in a fallback face.
const FONTS = [
  // ['Inter', '100 900', '/fonts/Inter-var.woff2'],
];
// Class names of the host's popovers and tooltips to leave out of screenshots.
const SKIP_CLASSES = ['fb-widget'];
// Fields always blacked out in screenshots, and never named in the trail or element text. Add
// data-fb-ignore to any element of the host's own to treat it the same way.
const SENSITIVE = 'input[type=password], input[autocomplete^="cc-"], input[autocomplete="one-time-code"], input[name*=card i], input[name*=cvc i], input[name*=cvv i], [data-fb-ignore]';
// Extra headers for every POST, e.g. a CSRF token read from a meta tag.
const extraHeaders = () => {
  if (embed) return embed.headers();
  const t = document.querySelector('meta[name="csrf-token"]')?.content;
  return t ? { 'x-csrf-token': t } : {};
};
// ----

const embed = window.__heardback || null;
const root = embed ? embed.root : document.querySelector('[data-fb]');
const credentials = embed ? 'omit' : 'same-origin';
// The widget's own nodes: inside the root, or (embedded) the shadow host, which carries .fb-widget.
const ours = t => root.contains(t) || !!t.closest?.('.fb-widget');
const errors = [];

// ---- Stable selectors and the trail ----

// data-guide first: an attribute put there for guides (a step's "| @key") outlives any redesign.
const TEST_ATTRS = ['data-guide', 'data-testid', 'data-test', 'data-cy', 'data-qa'];
// Inside quotes only " and \ need escaping, so selectors stay readable: [aria-label="Open Billing export"].
const attr = v => String(v).replace(/["\\]/g, '\\$&').replace(/\n/g, '\\a ');
const unique = sel => { try { return document.querySelectorAll(sel).length === 1; } catch { return false; } };
// Generated ids (long hex, many digits) change between builds, so they are not used.
const stableId = id => id && id.length <= 60 && !/\d{4,}|^[a-f0-9-]{16,}$|^:r/i.test(id);
function anchorOf(el) {
  for (const a of TEST_ATTRS) { const v = el.getAttribute(a); if (v) return `[${a}="${attr(v)}"]`; }
  return stableId(el.id) ? `#${CSS.escape(el.id)}` : null;
}
/** The most stable unique selector: test id, then id, then a labelled attribute, then a short path from the nearest anchor. */
function stableSelector(el) {
  const own = anchorOf(el);
  if (own && unique(own)) return own;
  const tag = el.tagName.toLowerCase();
  for (const a of ['aria-label', 'name', 'title', 'alt', 'placeholder']) {
    const v = el.getAttribute(a);
    if (v && v.length <= 80) { const sel = `${tag}[${a}="${attr(v)}"]`; if (unique(sel)) return sel; }
  }
  const parts = [];
  for (let n = el; n && n.nodeType === 1 && n !== document.documentElement && parts.length < 6; n = n.parentElement) {
    const a = n !== el && anchorOf(n);
    if (a && unique(a)) { parts.unshift(a); break; }
    let p = n.tagName.toLowerCase();
    const same = n.parentElement ? [...n.parentElement.children].filter(c => c.tagName === n.tagName) : [];
    if (same.length > 1) p += `:nth-of-type(${same.indexOf(n) + 1})`;
    parts.unshift(p);
  }
  return parts.join(' > ');
}
const isPrivate = el => !!el.closest?.(SENSITIVE) || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable;
/** Visible text of an element, one line, at most 80; nothing for fields or anything private. */
const textOf = el => (isPrivate(el) ? '' : String(el.innerText || el.getAttribute('aria-label') || el.value || '').replace(/\s+/g, ' ').trim().slice(0, 80));

// The last 20 clicks and page changes, sent with the next report only. Paths only, never a query;
// the server removes anything that looks like a token.
const trail = [];
const crumb = text => { trail.push({ at: Date.now(), text }); if (trail.length > 20) trail.shift(); };
const trailForSend = () => { const now = Date.now(); return trail.map(t => `${Math.round((t.at - now) / 1000)}s ${t.text}`); };
if (root) {
  // Hash routers keep the route after "#/"; any other fragment is left out.
  const here = () => location.pathname + (location.hash.startsWith('#/') ? location.hash.split('?')[0] : '');
  let last = here();
  crumb(`page ${last}`);
  const moved = () => { const p = here(); if (p !== last) { last = p; crumb(`page ${p}`); } };
  for (const k of ['pushState', 'replaceState']) {
    const plain = history[k].bind(history);
    history[k] = (...a) => { const out = plain(...a); moved(); return out; };
  }
  addEventListener('popstate', moved);
  addEventListener('hashchange', moved);
  document.addEventListener('click', e => {
    const t = e.target instanceof Element ? e.target : null;
    if (!t || ours(t)) return;
    const el = t.closest('a, button, summary, label, select, input, textarea, [role=button], [role=link], [role=tab], [role=menuitem], [role=checkbox], [role=option]') || t;
    const text = textOf(el);
    crumb(`click ${stableSelector(el)}${text ? ` "${text.slice(0, 40)}"` : ''}`);
  }, true);
}
const seen = new Set();
let reported = 0;

function noteError(message, source, line) {
  const text = String(message || '').slice(0, 300);
  if (!text || seen.has(text)) return;
  seen.add(text);
  const where = source ? ` (${String(source).replace(/^https?:\/\/[^/]+/, '').split('?')[0]}${line ? ':' + line : ''})` : '';
  if (errors.length < 20) errors.push(text + where);
  if (!root || ++reported > 3) return;
  fetch(root.dataset.fbError, {
    method: 'POST', credentials, headers: { 'content-type': 'application/json', ...extraHeaders() },
    body: JSON.stringify({ message: text, source, line, page: location.pathname + location.search }),
  }).catch(() => {});
}
addEventListener('error', e => { if (e.message) noteError(e.message, e.filename, e.lineno); });
addEventListener('unhandledrejection', e => noteError(e.reason?.message || e.reason, '', 0));

// Failed requests the page made, for the next report only (never sent on their own). Path only:
// no query, no body. Hook the host's own HTTP client too if it does not use fetch.
if (root && window.fetch) {
  const plain = window.fetch.bind(window);
  const own = new URL(String(root.dataset.fbBase || '/feedback/'), location.href).href;
  window.fetch = async (input, init) => {
    const res = await plain(input, init);
    if (res.status >= 400) {
      const method = String(init?.method || input?.method || 'GET').toUpperCase();
      let path = String(input?.url || input), full = path;
      try { full = new URL(path, location.href).href; path = new URL(full).pathname; } catch { /* keep as given */ }
      if (!full.startsWith(own) && errors.length < 20) errors.push(`HTTP ${res.status} ${method} ${path}`);
    }
    return res;
  };
}

if (root) {
  const dialog = root.querySelector('dialog');
  const form = root.querySelector('[data-fb-form]');
  const mark = root.querySelector('[data-fb-mark]');
  const canvas = root.querySelector('[data-fb-canvas]');
  const pen = canvas.getContext('2d');
  const status = root.querySelector('[data-fb-shot-status]');
  const keep = root.querySelector('[data-fb-shot-keep]');
  const result = root.querySelector('[data-fb-result]');
  const submit = root.querySelector('[data-fb-submit]');
  const pickBtn = root.querySelector('[data-fb-pick]');
  const picked = root.querySelector('[data-fb-picked]');
  const pickedLabel = root.querySelector('[data-fb-picked-label]');
  let shot = null, base = null, tool = 'pen', scale = 1;
  let element = null; // { selector, tag, text, rect } in page pixels while the dialog is open
  let masks = [];     // rects of private fields on screen at capture time
  const strokes = [];

  // The screenshot with every mark drawn on it. Hidden areas are filled solid black and the image
  // is re-encoded from the canvas, so nothing under them leaves the browser.
  const box = r => ({ x: Math.round(r.left * scale), y: Math.round(r.top * scale), w: Math.round(r.width * scale), h: Math.round(r.height * scale) });
  function redraw() {
    if (!base) return;
    pen.drawImage(base, 0, 0);
    const w = Math.max(3, canvas.width / 300);
    pen.fillStyle = '#000';
    for (const m of masks) { const b = box(m); pen.fillRect(b.x, b.y, b.w, b.h); }
    if (element?.rect) {
      const b = box(element.rect);
      pen.strokeStyle = '#2563eb'; pen.lineWidth = w * 1.5; pen.setLineDash([w * 3, w * 2]);
      pen.strokeRect(b.x - w, b.y - w, b.w + 2 * w, b.h + 2 * w); pen.setLineDash([]);
    }
    for (const s of strokes) {
      if (s.tool === 'hide') { pen.fillStyle = '#000'; pen.fillRect(s.x, s.y, s.w, s.h); continue; }
      pen.strokeStyle = '#e11d48'; pen.lineWidth = w; pen.lineJoin = pen.lineCap = 'round';
      if (s.tool === 'box') { pen.strokeRect(s.x, s.y, s.w, s.h); continue; }
      pen.beginPath(); s.points.forEach(([x, y], i) => (i ? pen.lineTo(x, y) : pen.moveTo(x, y))); pen.stroke();
    }
  }
  const at = e => { const r = canvas.getBoundingClientRect(); return [(e.clientX - r.left) * canvas.width / r.width, (e.clientY - r.top) * canvas.height / r.height]; };
  let drawing = null;
  canvas.addEventListener('pointerdown', e => {
    if (!base) return;
    canvas.setPointerCapture(e.pointerId);
    const [x, y] = at(e);
    drawing = tool === 'pen' ? { tool, points: [[x, y]] } : { tool, x0: x, y0: y, x, y, w: 0, h: 0 };
    strokes.push(drawing);
  });
  canvas.addEventListener('pointermove', e => {
    if (!drawing) return;
    const [x, y] = at(e);
    if (drawing.tool === 'pen') drawing.points.push([x, y]);
    else Object.assign(drawing, { x: Math.min(x, drawing.x0), y: Math.min(y, drawing.y0), w: Math.abs(x - drawing.x0), h: Math.abs(y - drawing.y0) });
    redraw();
  });
  const stop = () => { drawing = null; };
  canvas.addEventListener('pointerup', stop);
  canvas.addEventListener('pointercancel', stop);
  for (const b of root.querySelectorAll('[data-fb-tool]')) b.addEventListener('click', () => {
    tool = b.dataset.fbTool;
    for (const o of root.querySelectorAll('[data-fb-tool]')) o.setAttribute('aria-pressed', String(o === b));
  });
  root.querySelector('[data-fb-undo]').addEventListener('click', () => { strokes.pop(); redraw(); });
  const marked = () => new Promise(ok => canvas.toBlob(b => ok(b || shot), 'image/jpeg', 0.85));

  // html-to-image, loaded on first use from this site (works under script-src 'self').
  const loadLib = () => (window.htmlToImage ? Promise.resolve(window.htmlToImage) : new Promise((ok, fail) => {
    const s = document.createElement('script');
    s.src = root.dataset.fbLib || '/assets/html-to-image.js';
    s.onload = () => ok(window.htmlToImage);
    s.onerror = fail;
    document.head.appendChild(s);
  }));
  // A data: URL to a Blob by hand: a strict connect-src refuses fetch(dataUrl).
  const toBlob = url => {
    const [head, b64] = url.split(','), bin = atob(b64), buf = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
    return new Blob([buf], { type: head.slice(5).split(';')[0] });
  };

  // Fonts, inlined once per page load. Without them the capture draws text in a fallback face
  // whose wider glyphs wrap titles mid-word, so the screenshot shows a layout bug that is not on
  // screen. Order: FONTS above; else the library's own reader; else skipFonts.
  let fontCss;
  const asDataUrl = blob => new Promise(ok => { const r = new FileReader(); r.onload = () => ok(r.result); r.readAsDataURL(blob); });
  const fonts = lib => (fontCss ??= (async () => {
    if (FONTS.length) {
      const rules = await Promise.all(FONTS.map(async ([family, weight, url]) => {
        try { return `@font-face{font-family:'${family}';font-weight:${weight};src:url(${await asDataUrl(await (await fetch(url)).blob())}) format('woff2')}`; } catch { return ''; }
      }));
      return rules.join('') || null;
    }
    try { return lib.getFontEmbedCSS ? await lib.getFontEmbedCSS(document.documentElement) : null; } catch { return null; }
  })());

  // Only what can be on screen is copied. html-to-image clones every node with its computed style
  // into one SVG; on a long list that runs to hundreds of MB and iOS browsers kill the tab. Hidden
  // nodes and anything below the window are left out (neither moves what is on screen); fixed and
  // sticky elements and everything above stay, or the picture would shift.
  const SKIP = /^(HEAD|SCRIPT|STYLE|LINK|META|NOSCRIPT|TEMPLATE|DIALOG)$/;
  function onScreen(n) {
    if (n.nodeType !== 1) return true;
    if (n.hidden || (SKIP.test(n.tagName) && !n.open)) return false;
    if (SKIP_CLASSES.some(c => n.classList.contains(c))) return false;
    const css = getComputedStyle(n);
    if (css.display === 'none') return false;
    if (css.position === 'fixed' || css.position === 'sticky') return true;
    return n.getBoundingClientRect().top <= innerHeight;
  }
  const ua = navigator.userAgent;
  const isIOS = /iP(hone|ad|od)|CriOS|FxiOS|EdgiOS/.test(ua) || (/AppleWebKit/.test(ua) && !/Chrome\/|Chromium\//.test(ua) && navigator.maxTouchPoints > 1);

  // A transparent page background would turn black in a JPEG.
  const opaque = c => (!c || c === 'transparent' || /^rgba\(.*,\s*0\)$/.test(c) ? '' : c);
  async function capture() {
    shot = null; base = null; strokes.length = 0; mark.hidden = true; keep.checked = true; keep.disabled = true;
    status.textContent = 'Taking a screenshot of the page…';
    masks = [...document.querySelectorAll(SENSITIVE)].filter(n => !ours(n)).map(n => n.getBoundingClientRect())
      .filter(r => r.width && r.height && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth);
    if (element?.node) element.rect = element.node.getBoundingClientRect();
    try {
      const lib = await loadLib();
      const css = await fonts(lib);
      const url = await lib.toJpeg(document.documentElement, {
        ...(css ? { fontEmbedCSS: css } : { skipFonts: true }),
        quality: 0.82, pixelRatio: isIOS ? 1 : Math.min(devicePixelRatio || 1, 2), cacheBust: false,
        width: innerWidth, height: innerHeight, backgroundColor: opaque(getComputedStyle(document.body).backgroundColor) || opaque(getComputedStyle(document.documentElement).backgroundColor) || '#fff',
        style: { transform: `translate(${-scrollX}px, ${-scrollY}px)`, transformOrigin: '0 0' },
        filter: onScreen,
      });
      shot = toBlob(url);
      base = await new Promise((ok, fail) => { const i = new Image(); i.onload = () => ok(i); i.onerror = fail; i.src = url; });
      canvas.width = base.naturalWidth; canvas.height = base.naturalHeight;
      scale = canvas.width / innerWidth;
      redraw();
      mark.hidden = false; keep.disabled = false;
      status.textContent = 'This screenshot goes with your feedback. Draw on it to point things out, or hide anything private.';
    } catch {
      status.textContent = 'The screenshot didn’t work on this page. You can attach your own image instead.';
    }
  }

  const showPicked = () => {
    picked.hidden = !element;
    pickedLabel.textContent = element ? `${element.selector}${element.text ? ` (“${element.text}”)` : ''}` : '';
  };
  let pinned = null; // { guide, step } when the form was opened from a page guide
  const open = preset => {
    result.textContent = ''; result.className = 'fb-result';
    element = null; pinned = null;
    const box = form.querySelector('textarea');
    if (preset?.guide) {
      pinned = { guide: preset.guide, step: preset.step };
      const radio = form.querySelector(`input[name=kind][value="${preset.kind}"]`);
      if (radio) radio.checked = true;
      if (!box.value.trim()) box.value = preset.text || '';
      if (preset.selector) {
        let node = null;
        try { node = document.querySelector(preset.selector); } catch { /* not a valid selector */ }
        element = { node, selector: preset.selector, tag: node ? node.tagName.toLowerCase() : '', text: node ? textOf(node) : '' };
      }
    }
    showPicked();
    capture(); // runs before the dialog opens; the filter leaves the widget out either way
    dialog.showModal();
    box.focus();
    box.setSelectionRange?.(box.value.length, box.value.length);
  };

  // Element picker: the dialog steps aside, the element under the pointer is outlined, and a click
  // picks it without triggering it. Esc cancels. The screenshot is retaken with the pick outlined.
  function pick() {
    dialog.close();
    const outline = document.createElement('div'), hint = document.createElement('div');
    outline.className = 'fb-widget fb-pick-box';
    hint.className = 'fb-widget fb-pick-hint'; hint.setAttribute('role', 'status');
    hint.textContent = 'Click the part of the page you mean. Press Esc to cancel.';
    document.body.append(outline, hint);
    let over = null;
    const under = e => { const t = document.elementFromPoint(e.clientX, e.clientY); return t && !ours(t) ? t : null; };
    const move = e => {
      over = under(e);
      outline.hidden = !over;
      if (!over) return;
      const r = over.getBoundingClientRect();
      Object.assign(outline.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
    };
    const block = e => { if (under(e)) { e.preventDefault(); e.stopPropagation(); } };
    const done = node => {
      removeEventListener('pointermove', move, true); removeEventListener('keydown', key, true);
      for (const t of ['pointerdown', 'mousedown', 'mouseup', 'pointerup', 'touchstart']) removeEventListener(t, block, true);
      removeEventListener('click', choose, true);
      outline.remove(); hint.remove();
      if (node) element = { node, selector: stableSelector(node), tag: node.tagName.toLowerCase(), text: textOf(node) };
      showPicked();
      dialog.showModal();
      capture();
    };
    const choose = e => { const t = under(e); if (!t) return; e.preventDefault(); e.stopPropagation(); done(t); };
    const key = e => { if (e.key === 'Escape') { e.preventDefault(); done(null); } };
    addEventListener('pointermove', move, true); addEventListener('keydown', key, true);
    for (const t of ['pointerdown', 'mousedown', 'mouseup', 'pointerup', 'touchstart']) addEventListener(t, block, { capture: true, passive: false });
    addEventListener('click', choose, true);
  }
  pickBtn?.addEventListener('click', pick);
  root.querySelector('[data-fb-unpick]')?.addEventListener('click', () => { element = null; showPicked(); redraw(); });
  for (const b of new Set([...document.querySelectorAll('[data-fb-open]'), ...root.querySelectorAll('[data-fb-open]')])) b.addEventListener('click', e => { e.preventDefault(); open(); });
  // The ? itself: the help menu on a page with a guide, the form everywhere else.
  const guides = pageGuides({ root, credentials, headers: extraHeaders, report: preset => open(preset) });
  // #hb-record on the address: an admin writes a guide by doing the task (client/recorder.js).
  guideRecorder({ root, selectorOf: stableSelector, textOf, ours });
  root.querySelector('[data-fb-fab]')?.addEventListener('click', e => { e.preventDefault(); if (!guides.fab()) open(); });

  // Posts to a fixed URL. Do not route this through a framework "server action" whose id changes
  // on every deploy: a report written across a deploy then fails and is lost.
  submit.addEventListener('click', async () => {
    const comment = form.querySelector('textarea');
    if (!comment.value.trim()) { comment.reportValidity(); return; }
    const data = new FormData(form);
    data.set('page', location.pathname + location.search);
    const mail = form.querySelector('input[name=email]');
    if (mail && !mail.closest('[hidden]') && !mail.value.trim()) { mail.required = true; mail.reportValidity(); return; }
    data.set('viewport', `${innerWidth}x${innerHeight}`);
    data.set('agent', ua.slice(0, 300));
    data.set('errors', JSON.stringify(errors.slice(0, 10)));
    data.set('trail', JSON.stringify(trailForSend()));
    if (element) {
      const b = element.rect && base ? box(element.rect) : null;
      data.set('element', JSON.stringify({ selector: element.selector, tag: element.tag, text: element.text, box: b, shot_w: b ? canvas.width : 0, shot_h: b ? canvas.height : 0 }));
    } else data.delete('element');
    if (pinned) { data.set('guide', pinned.guide); if (pinned.step) data.set('guide_step', String(pinned.step)); }
    const own = form.querySelector('input[type=file]').files[0];
    if (!own) data.delete('image');
    data.delete('shot');
    // Re-encoded from the canvas whenever anything is drawn on it, so masks always apply.
    if (!own && shot && keep.checked) data.set('shot', strokes.length || masks.length || element?.rect ? await marked() : shot, 'screenshot.jpg');
    submit.disabled = true; result.textContent = 'Sending…'; result.className = 'fb-result';
    try {
      const res = await fetch(root.dataset.fbSend, { method: 'POST', credentials, headers: extraHeaders(), body: data });
      const out = await res.json().catch(() => ({}));
      if (!res.ok || !out.ok) throw new Error(out.error || 'That didn’t send. Try again in a minute.');
      result.textContent = out.message; result.className = 'fb-result ok';
      const mailed = mail?.value || '';
      form.reset(); element = null; pinned = null; showPicked(); trail.length = 0;
      if (mail) mail.value = mailed; // the next report goes to the same address
      setTimeout(() => dialog.close(), 1800);
    } catch (e) {
      result.textContent = e instanceof TypeError ? 'That didn’t send. Check your connection and try again.' : e.message;
      result.className = 'fb-result warn';
    } finally { submit.disabled = false; }
  });
}

// "Copy" buttons: copy the text box they name (data-copy="<id>"). Drop if the host has its own.
for (const b of document.querySelectorAll('[data-copy]')) b.addEventListener('click', async () => {
  const box = document.getElementById(b.dataset.copy);
  if (!box) return;
  const label = b.textContent;
  try { await navigator.clipboard.writeText(box.value ?? box.textContent); b.textContent = 'Copied'; } catch { box.select?.(); b.textContent = 'Press Ctrl+C'; }
  setTimeout(() => { b.textContent = label; }, 1800);
});

// Admin board: a select marked data-fb-autosubmit submits its form when changed (the form still
// has a button for people without scripts).
for (const sel of document.querySelectorAll('[data-fb-autosubmit]')) sel.addEventListener('change', () => sel.form?.requestSubmit());
