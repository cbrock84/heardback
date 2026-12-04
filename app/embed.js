// One-line install: <script src="https://feedback.example.com/embed.js" async></script> on any site.
// The script adds the ? button inside a shadow root (the host page's styles cannot reach it), loads
// the widget code from this app, and sends reports here across origins. Only sites listed under
// Settings > Install (or EMBED_ORIGINS) may send.
//
// Who is reporting:
// - Signed: the host's server passes the person's email and an HMAC-SHA256 of it, keyed with the
//   identity key from Settings > Install: data-email + data-signature on the script tag, or
//   Heardback.identify(email, signature). Signed reporters see "your feedback is in" on the site.
// - Otherwise the form asks for an email, so the reporter still hears back by email.

const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
const enc = new TextEncoder();
export async function hmacHex(key, text) {
  const k = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', k, enc.encode(text)));
}

/** The identity key a host signs emails with. Derived from APP_SECRET, so there is nothing else to set. */
export const identityKey = secret => hmacHex(String(secret), 'heardback-embed-identity');

/** Allowed site origins from settings and EMBED_ORIGINS: exact scheme://host[:port], lowercased. */
export function originList(...sources) {
  const out = new Set();
  for (const s of sources) for (const raw of String(s || '').split(/[\s,]+/)) {
    if (!raw) continue;
    try { const u = new URL(raw.includes('://') ? raw : `https://${raw}`); if (/^https?:$/.test(u.protocol)) out.add(u.origin.toLowerCase()); } catch { /* skip */ }
  }
  return [...out];
}

/** CORS headers for an allowed origin; null when the origin is not on the list. */
export function cors(req, allowed) {
  const o = String(req.headers.get('origin') || '').toLowerCase();
  if (!o || !allowed.includes(o)) return null;
  return {
    'access-control-allow-origin': o, vary: 'Origin', 'access-control-allow-methods': 'GET, POST',
    'access-control-allow-headers': 'content-type, x-hb-user, x-hb-sig', 'access-control-max-age': '600',
  };
}

/** Styles inside the shadow root: the app's tokens and the few base rules the widget uses, then feedback.css. */
export function embedCss(feedbackCss, brand) {
  return `:host{all:initial}
.fb-widget,.fb-root{--font:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;--font-mono:ui-monospace,Menlo,Consolas,monospace;--text:#101828;--text-2:#344054;--muted:#667085;--surface:#fff;--surface-2:#f9fafb;--border:#e4e7ec;--border-strong:#d0d5dd;--primary:${brand.primary};--on-primary:${brand.on};--accent-ink:${brand.ink};--hover-line:${brand.tintLine};--tint:${brand.tint};--tint-line:${brand.tintLine};--tint-ink:${brand.ink};--ok:#087443;--ok-soft:#ecfdf3;--ok-line:#abefc6;--warn:#b54708;--r-sm:6px;--r-md:8px;--r-lg:12px;--r-full:999px;--shadow-lg:0 12px 24px rgb(16 24 40 / .16);font:15px/1.5 var(--font);color:var(--text)}
@media (prefers-color-scheme:dark){.fb-widget,.fb-root{--text:#f2f4f7;--text-2:#d0d5dd;--muted:#98a2b3;--surface:#161b26;--surface-2:#1f242f;--border:#2f3542;--border-strong:#414958;--accent-ink:${brand.darkInk};--tint:${brand.darkTint};--tint-ink:${brand.darkInk};--ok:#47cd89;--ok-soft:#0a2a1c;--ok-line:#135a3a}}
*,::before,::after{box-sizing:border-box}
[hidden]{display:none!important}
a{color:var(--accent-ink)}
.hint{color:var(--muted);font-size:.8125rem;margin:0}
.btn,.btn-small{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:36px;padding:0 14px;border:1px solid var(--primary);border-radius:var(--r-md);background:var(--primary);color:var(--on-primary);font:600 .875rem var(--font);cursor:pointer}
.btn-small{min-height:28px;padding:0 10px;font-size:.8125rem}
.btn.secondary,.btn-small.secondary{background:var(--surface);color:var(--text);border-color:var(--border-strong)}
input,textarea{font:inherit;color:inherit;background:var(--surface);border:1px solid var(--border-strong);border-radius:var(--r-sm);padding:6px 8px;max-width:100%}
input[type=radio],input[type=checkbox]{padding:0}
.fb-toast{position:fixed;left:50%;bottom:20px;transform:translateX(-50%);z-index:59;display:flex;align-items:center;gap:10px;max-width:min(560px,calc(100vw - 96px));padding:10px 14px;border-radius:var(--r-lg);background:var(--ok-soft);border:1px solid var(--ok-line);color:var(--text);box-shadow:var(--shadow-lg);font-size:.875rem}
.fb-toast button{border:0;background:none;color:inherit;font-size:1.125rem;cursor:pointer}
${feedbackCss}`;
}

/** Light-DOM styles for the element picker's outline and hint, which sit over the host page, and the Show me mark on the page's own element. */
export const PICK_CSS = `.fb-spot{outline:3px solid #2453d6!important;outline-offset:3px!important;border-radius:4px;box-shadow:0 0 0 8px rgb(37 99 235 / .18)!important}
@media print{.fb-spot{outline:0!important;box-shadow:none!important}}
.fb-pick-box{position:fixed;z-index:2147483646;pointer-events:none;border:2px dashed #2453d6;border-radius:4px;background:rgb(37 99 235 / .08)}
.fb-pick-hint{position:fixed;z-index:2147483647;left:50%;bottom:20px;transform:translateX(-50%);padding:8px 14px;border-radius:999px;background:#101828;color:#fff;font:14px/1.4 system-ui,sans-serif;box-shadow:0 12px 24px rgb(16 24 40 / .16);pointer-events:none}`;

/** The widget markup for the shadow root: absolute URLs, an email field, no reporter-page links. */
export function embedWidget(template, origin) {
  const base = `${origin}/embed`;
  return template
    .replace(/<!--[\s\S]*?-->\s*/g, '').replace(/<script[^>]*><\/script>\s*/g, '')
    .replaceAll('{base}/', `${base}/`).replaceAll('{base}', base)
    .replace('data-fb-lib="/assets/html-to-image.js"', `data-fb-lib="${origin}/assets/html-to-image.js"`)
    .replace(/<p class="hint">We also send([\s\S]*?)<a href="\{known\}">[\s\S]*?<\/p>/, '<p class="hint">We also send$1</p>')
    .replace('<p class="fb-result"', '<label class="fb-field" data-fb-email-field>Your email, so we can tell you when it is fixed<input type="email" name="email" autocomplete="email" maxlength="320"></label>\n<p class="fb-result"');
}

/** /embed.js: plain script, no build step. */
export function embedScript(origin, widgetHtml) {
  return `/* Heardback embed. ${origin}/embed.js */
(() => {
  if (window.Heardback) return;
  const O = ${JSON.stringify(origin)};
  const me = document.currentScript || document.querySelector('script[src^="' + O + '/embed.js"]');
  const d = (me && me.dataset) || {};
  const state = { origin: O, email: d.email || '', sig: d.signature || '', root: null };
  window.Heardback = {
    identify(email, signature) { state.email = String(email || ''); state.sig = String(signature || ''); sync(); status(); },
    open() { state.root && state.root.querySelector('[data-fb-open]').click(); },
  };
  window.__heardback = state;
  const headers = () => (state.email && state.sig ? { 'x-hb-user': state.email, 'x-hb-sig': state.sig } : {});
  state.headers = headers;
  function sync() {
    const f = state.root && state.root.querySelector('[data-fb-email-field]');
    if (f) f.hidden = !!(state.email && state.sig);
  }
  async function status() {
    if (!state.root || !state.email || !state.sig) return;
    try {
      const r = await fetch(O + '/embed/status', { headers: headers(), credentials: 'omit' });
      const j = await r.json();
      const old = state.root.querySelector('.fb-toast'); if (old) old.remove();
      if (!j.fixed || !j.fixed.length) return;
      const t = document.createElement('div'); t.className = 'fb-toast'; t.setAttribute('role', 'status');
      const s = document.createElement('span'); s.textContent = 'Your feedback #' + j.fixed.map(x => x.id).join(', #') + ' is in. ' + (j.fixed[0].note || '');
      const x = document.createElement('button'); x.type = 'button'; x.setAttribute('aria-label', 'Dismiss'); x.textContent = '\\u00d7';
      x.onclick = () => { t.remove(); fetch(O + '/embed/seen', { method: 'POST', headers: headers(), credentials: 'omit' }).catch(() => {}); };
      t.append(s, x); state.root.querySelector('.fb-root').append(t);
    } catch (e) { /* offline or not allowed */ }
  }
  function mount() {
    const host = document.createElement('div');
    host.className = 'fb-widget'; host.setAttribute('data-fb-host', '');
    const sh = host.attachShadow({ mode: 'open' });
    sh.innerHTML = '<link rel="stylesheet" href="' + O + '/embed.css"><div class="fb-root">' + ${JSON.stringify(widgetHtml)} + '</div>';
    const pick = document.createElement('link'); pick.rel = 'stylesheet'; pick.crossOrigin = 'anonymous'; pick.href = O + '/embed-page.css';
    document.head.append(pick);
    document.body.append(host);
    state.root = sh.querySelector('[data-fb]');
    sync();
    import(O + '/assets/feedback.js').then(status).catch(e => console.warn('Heardback did not load', e));
  }
  if (document.body) mount(); else document.addEventListener('DOMContentLoaded', mount);
})();
`;
}
