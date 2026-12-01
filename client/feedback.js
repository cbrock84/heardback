// Heardback client: the feedback button. Opens the form, takes a screenshot of what is on screen,
// lets the person mark it up, and sends it with the page address, screen size, browser, and the
// page's script errors and failed requests. Also reports script errors as they happen (at most 3
// per page load). No framework; works under a strict CSP (script-src 'self'; connect-src 'self').
//
// Load as <script type="module" src="/assets/feedback.js"></script> right before </body>, after the
// widget markup (widget.html). Pages without the widget get only the error listeners.

// ---- Host settings ----
// Self-hosted font files to embed in screenshots: [family, weight or range, same-origin URL].
// Leave empty to let the library read the page's own @font-face rules (works when they are
// same-origin and the CSP allows it); if that fails too, text renders in a fallback face.
const FONTS = [
  // ['Inter', '100 900', '/fonts/Inter-var.woff2'],
];
// Class names of the host's popovers and tooltips to leave out of screenshots.
const SKIP_CLASSES = ['fb-widget'];
// Extra headers for every POST, e.g. a CSRF token read from a meta tag.
const extraHeaders = () => {
  const t = document.querySelector('meta[name="csrf-token"]')?.content;
  return t ? { 'x-csrf-token': t } : {};
};
// ----

const root = document.querySelector('[data-fb]');
const errors = [];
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
    method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', ...extraHeaders() },
    body: JSON.stringify({ message: text, source, line, page: location.pathname + location.search }),
  }).catch(() => {});
}
addEventListener('error', e => { if (e.message) noteError(e.message, e.filename, e.lineno); });
addEventListener('unhandledrejection', e => noteError(e.reason?.message || e.reason, '', 0));

// Failed requests the page made, for the next report only (never sent on their own). Path only:
// no query, no body. Hook the host's own HTTP client too if it does not use fetch.
if (root && window.fetch) {
  const plain = window.fetch.bind(window);
  const own = String(root.dataset.fbBase || '/feedback/');
  window.fetch = async (input, init) => {
    const res = await plain(input, init);
    if (res.status >= 400) {
      const method = String(init?.method || input?.method || 'GET').toUpperCase();
      let path = String(input?.url || input);
      try { path = new URL(path, location.href).pathname; } catch { /* keep as given */ }
      if (!path.startsWith(own) && errors.length < 20) errors.push(`HTTP ${res.status} ${method} ${path}`);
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
  let shot = null, base = null, tool = 'pen';
  const strokes = [];

  // The screenshot with every mark drawn on it. Hidden areas are filled solid black and the image
  // is re-encoded from the canvas, so nothing under them leaves the browser.
  function redraw() {
    if (!base) return;
    pen.drawImage(base, 0, 0);
    const w = Math.max(3, canvas.width / 300);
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

  async function capture() {
    shot = null; base = null; strokes.length = 0; mark.hidden = true; keep.checked = true; keep.disabled = true;
    status.textContent = 'Taking a screenshot of the page…';
    try {
      const lib = await loadLib();
      const css = await fonts(lib);
      const url = await lib.toJpeg(document.documentElement, {
        ...(css ? { fontEmbedCSS: css } : { skipFonts: true }),
        quality: 0.82, pixelRatio: isIOS ? 1 : Math.min(devicePixelRatio || 1, 2), cacheBust: false,
        width: innerWidth, height: innerHeight, backgroundColor: getComputedStyle(document.body).backgroundColor || '#fff',
        style: { transform: `translate(${-scrollX}px, ${-scrollY}px)`, transformOrigin: '0 0' },
        filter: onScreen,
      });
      shot = toBlob(url);
      base = await new Promise((ok, fail) => { const i = new Image(); i.onload = () => ok(i); i.onerror = fail; i.src = url; });
      canvas.width = base.naturalWidth; canvas.height = base.naturalHeight;
      redraw();
      mark.hidden = false; keep.disabled = false;
      status.textContent = 'This screenshot goes with your feedback. Draw on it to point things out, or hide anything private.';
    } catch {
      status.textContent = 'The screenshot didn’t work on this page. You can attach your own image instead.';
    }
  }

  const open = () => {
    result.textContent = ''; result.className = 'fb-result';
    capture(); // runs before the dialog opens; the filter leaves the widget out either way
    dialog.showModal();
    form.querySelector('textarea').focus();
  };
  for (const b of document.querySelectorAll('[data-fb-open]')) b.addEventListener('click', e => { e.preventDefault(); open(); });

  // Posts to a fixed URL. Do not route this through a framework "server action" whose id changes
  // on every deploy: a report written across a deploy then fails and is lost.
  submit.addEventListener('click', async () => {
    const comment = form.querySelector('textarea');
    if (!comment.value.trim()) { comment.reportValidity(); return; }
    const data = new FormData(form);
    data.set('page', location.pathname + location.search);
    data.set('viewport', `${innerWidth}x${innerHeight}`);
    data.set('agent', ua.slice(0, 300));
    data.set('errors', JSON.stringify(errors.slice(0, 10)));
    const own = form.querySelector('input[type=file]').files[0];
    if (!own) data.delete('image');
    data.delete('shot');
    if (!own && shot && keep.checked) data.set('shot', strokes.length ? await marked() : shot, 'screenshot.jpg');
    submit.disabled = true; result.textContent = 'Sending…'; result.className = 'fb-result';
    try {
      const res = await fetch(root.dataset.fbSend, { method: 'POST', credentials: 'same-origin', headers: extraHeaders(), body: data });
      const out = await res.json().catch(() => ({}));
      if (!res.ok || !out.ok) throw new Error(out.error || 'That didn’t send. Try again in a minute.');
      result.textContent = out.message; result.className = 'fb-result ok';
      form.reset();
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
