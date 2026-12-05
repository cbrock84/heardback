// The standalone app's router: Web-standard Request in, Response out, so the same code runs under
// Node (app/node.js) and Cloudflare Workers (app/worker.js).
//
// Identity: a signed cookie holds the reporter's email (sign in with an email; for real use, put the
// app behind your own sign-in and set TRUSTED_EMAIL_HEADER). ADMIN_PASSWORD unlocks the admin screens.
// Demo mode (DEMO=true): every visitor gets a private sandbox (their own sample reports), is an
// admin of it, and sees email in /outbox/ instead of receiving it.
import * as s from '../server/feedback-server.js';
import * as P from './pages.js';
import * as A from './admin.js';
import { seedVisitor, outboxFor, limited } from './demo.js';
import { loadSettings, saveSettings, setSetting, palette, branded, LOGO_BYTES } from './settings.js';
import { embedScript, embedCss, embedWidget, PICK_CSS, identityKey, originList, cors, hmacHex } from './embed.js';
import { appSecret, adminSetup, claimAdmin, checkPassword } from './setup.js';
import { guideSource, syncGuideSource, pushGuideFile } from './guides-sync.js';
import { sniffImage, EXT, isStatus, isPriority, cleanTags, safeBack, snippet, KIND_SHORT, cleanChangeLink } from '../server/feedback-core.js';

const enc = new TextEncoder();
const on = v => v === true || v === 'true' || v === '1';
const html = (body, status = 200, headers = {}) => new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8', ...headers } });
const SECURITY = {
  'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self'; frame-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'x-content-type-options': 'nosniff', 'referrer-policy': 'same-origin', 'permissions-policy': 'camera=(), microphone=(), geolocation=()',
};
const NOINDEX = { 'x-robots-tag': 'noindex, nofollow' };

/** Turn a kit result ({status, json | redirect | body, headers}) into a Response. */
function respond(r) {
  if (!r) return null;
  const headers = new Headers(r.headers || {});
  if (r.redirect) { headers.set('location', r.redirect); return new Response(null, { status: r.status || 303, headers }); }
  if (r.json !== undefined) { headers.set('content-type', 'application/json'); headers.set('cache-control', 'no-store'); return new Response(JSON.stringify(r.json), { status: r.status, headers }); }
  return new Response(r.body ?? null, { status: r.status, headers });
}

async function hmac(secret, text) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return [...new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(text)))].map(b => b.toString(16).padStart(2, '0')).join('');
}
const cookie = (req, name) => {
  for (const part of String(req.headers.get('cookie') || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return '';
};
async function readSigned(secret, req, name) {
  const v = cookie(req, name), i = v.lastIndexOf('.');
  if (i < 1) return null;
  const body = v.slice(0, i);
  return timingEq(await hmac(secret, body), v.slice(i + 1)) ? body : null;
}
async function signedCookie(secret, name, body, secure, maxAge = 30 * 86400) {
  return `${name}=${encodeURIComponent(`${body}.${await hmac(secret, body)}`)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}
const timingEq = (a, b) => { a = String(a); b = String(b); let d = a.length ^ b.length; for (let i = 0; i < Math.max(a.length, b.length); i++) d |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0); return d === 0; };
const EMAIL = /^[^\s@<>"]{1,64}@[^\s@<>"]{1,250}\.[a-z]{2,}$/i;

/**
 * env: { config, db, files, email, background, asset(path) -> {body, type} | null, widgetTemplate }
 * config adds: APP_SECRET, ADMIN_PASSWORD, ADMIN_EMAILS, DEMO, TRUSTED_EMAIL_HEADER, EMBED_ORIGINS.
 * Without APP_SECRET, one is generated and kept in the database. Without ADMIN_PASSWORD or
 * ADMIN_EMAILS, the first person to open /setup sets the admin password.
 */
export function createHandler(env) {
  const cfg = env.config, demo = on(cfg.DEMO);
  if (cfg.APP_SECRET && String(cfg.APP_SECRET).length < 16) throw new Error('Set APP_SECRET to a random string of 16 or more characters, or leave it empty to have one generated.');
  const admins = String(cfg.ADMIN_EMAILS || '').toLowerCase().split(',').map(x => x.trim()).filter(Boolean);

  /** /embed.js, its styles, and the reporter endpoints other sites call (CORS, no cookies). */
  async function embedRoute(req, path, method, secret, url) {
    const brand = await loadSettings(env.db, 'global', cfg);
    const origin = cfg.APP_ORIGIN || url.origin;
    const allowed = originList(brand.embed_origins, cfg.EMBED_ORIGINS);
    const text = (body, type, extra = {}) => new Response(body, { headers: { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'public, max-age=300', 'x-content-type-options': 'nosniff', 'access-control-allow-origin': '*', 'cross-origin-resource-policy': 'cross-origin', ...extra } });
    if (path === '/embed.js') return text(embedScript(origin, embedWidget(env.widgetTemplate, origin)), 'text/javascript');
    if (path === '/embed.css') return text(embedCss(String(new TextDecoder().decode((await env.asset('feedback.css'))?.body || new Uint8Array())), palette(brand.brand_color)), 'text/css');
    if (path === '/embed-page.css') return text(PICK_CSS, 'text/css');
    if (path === '/guide-embed.js') return text(guideEmbedScript(origin), 'text/javascript');

    const h = cors(req, allowed);
    const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...(h || { vary: 'Origin' }) } });
    if (!h) return json(403, { ok: false, error: allowed.length ? 'This site is not on the Heardback allowed list.' : 'Add this site under Settings > Install in Heardback.' });
    if (method === 'OPTIONS') return new Response(null, { status: 204, headers: h });
    const site = String(req.headers.get('origin')).toLowerCase();
    const ip = req.headers.get('cf-connecting-ip') || req.headers.get('x-real-ip') || 'local';

    // Signed reporter: x-hb-user + x-hb-sig (HMAC-SHA256 of the email with the identity key).
    const user = String(req.headers.get('x-hb-user') || '').trim(), sig = String(req.headers.get('x-hb-sig') || '').trim().toLowerCase();
    const signed = EMAIL.test(user) && sig && timingEq(sig, await hmacHex(await identityKey(secret), user)) ? user.toLowerCase() : null;
    const kitCtx = async () => branded({ db: env.db, files: env.files, background: env.background, auth: { viewer: async () => null, firstNameFor: async () => '' }, email: env.email, config: cfg, scope: null }, brand, origin);

    if (path === '/embed/guide' && method === 'GET') {
      if (await limited(env.db, `guide:${ip}`, 1200, 600)) return json(429, { ok: false, error: 'Too many requests. Try again in a few minutes.' });
      const p = new URL(req.url).searchParams; return json(200, (await s.guideFor(await kitCtx(), p.get('page'), { exact: p.get('exact') === '1' })).json);
    }
    if (path === '/embed/status' && method === 'GET') {
      if (!signed) return json(200, { ok: true, fixed: [] });
      const rows = await env.db.all("SELECT id, change_note FROM feedback WHERE email = ? AND status = 'fixed' AND notified_at IS NOT NULL AND seen_at IS NULL ORDER BY id LIMIT 5", [signed]);
      return json(200, { ok: true, fixed: rows.map(r => ({ id: r.id, note: String(r.change_note || '').slice(0, 200) })) });
    }
    if (method !== 'POST') return json(404, { ok: false });
    if (await limited(env.db, `${path === '/embed/send' ? 'send' : 'post'}:${ip}`, path === '/embed/send' ? 30 : 600, 600)) return json(429, { ok: false, error: 'Too many requests. Try again in a few minutes.' });
    if (path === '/embed/seen') {
      if (signed) await env.db.run("UPDATE feedback SET seen_at = ? WHERE email = ? AND status = 'fixed' AND notified_at IS NOT NULL AND seen_at IS NULL", [new Date().toISOString(), signed]);
      return json(200, { ok: true });
    }
    if (path === '/embed/send') {
      let email = signed;
      if (!email) {
        const typed = String((await req.clone().formData().catch(() => null))?.get('email') || '').trim().toLowerCase();
        if (!EMAIL.test(typed)) return json(422, { ok: false, error: 'Add your email so we can tell you when it is fixed.' });
        email = typed;
      }
      const ctx = await kitCtx(), v = { email, userId: email, orgId: null, side: 'app', isAdmin: false };
      const r = await s.takeReport(ctx, req, v, { crossOrigin: true, site });
      if (r.status === 200 && brand.webhook_url) env.background(postWebhook(env.db, brand.webhook_url, r.json.id, origin).catch(() => {}));
      return json(r.status, r.json);
    }
    if (path === '/embed/guide/event') {
      const b = await req.json().catch(() => null), r = await s.guideEvent(await kitCtx(), b);
      if (r.count === 3 && /^miss/.test(b.kind) && brand.webhook_url) env.background(postGuideAlert(brand.webhook_url, r.page, b.kind, origin).catch(() => {}));
      return json(r.status, r.json);
    }
    if (path === '/embed/error') {
      const v = { email: signed || `visitor@${new URL(site).hostname}`, userId: null, orgId: null, side: 'app', isAdmin: false };
      const r = await s.takeError(await kitCtx(), req, v, { crossOrigin: true });
      return json(r.status, r.json);
    }
    return json(404, { ok: false });
  }

  return async function handle(req) {
    const url = new URL(req.url), path = url.pathname, method = req.method;
    const secure = url.protocol === 'https:';
    const ip = req.headers.get('cf-connecting-ip') || req.headers.get('x-real-ip') || 'local';

    // Static files first: no identity needed.
    if (path.startsWith('/assets/') && method === 'GET') {
      const a = await env.asset(path.slice(8));
      // Readable from other sites: the embed imports feedback.js as a module, which needs CORS.
      return a ? new Response(a.body, { headers: { 'content-type': a.type, 'cache-control': 'public, max-age=3600', 'x-content-type-options': 'nosniff', 'access-control-allow-origin': '*', 'cross-origin-resource-policy': 'cross-origin' } }) : new Response('Not found', { status: 404 });
    }
    if (path === '/healthz') return new Response('ok');
    const secret = cfg.APP_SECRET || await appSecret(env.db);

    // ---- Embed on other sites: /embed.js, its styles, and the cross-origin reporter endpoints ----
    if (!demo && (path === '/embed.js' || path === '/embed.css' || path === '/embed-page.css' || path === '/guide-embed.js' || path.startsWith('/embed/'))) {
      return embedRoute(req, path, method, secret, url);
    }
    if (path === '/robots.txt') return new Response(demo ? 'User-agent: *\nDisallow: /\n' : 'User-agent: *\nDisallow: /admin/\nDisallow: /feedback/\n', { headers: { 'content-type': 'text/plain' } });

    // Who is this?
    const set = [];
    let who = null, isAdmin = false;
    if (demo) {
      let id = await readSigned(secret, req, 'hb_visitor');
      if (!id) {
        if (await limited(env.db, `visitor:${ip}`, 20, 3600)) return html(P.layout({ title: 'Slow down', body: '<h1>Too many new sessions</h1><p>Try again in an hour.</p>' }), 429, SECURITY);
        id = crypto.randomUUID().slice(0, 12);
        set.push(await signedCookie(secret, 'hb_visitor', id, secure, 3600));
        await seedVisitor(env.db, id);
      }
      who = { email: `visitor-${id}@demo.invalid`, userId: id, orgId: `v-${id}`, side: 'app', isAdmin: true };
      isAdmin = true;
    } else {
      const hdr = cfg.TRUSTED_EMAIL_HEADER && req.headers.get(cfg.TRUSTED_EMAIL_HEADER);
      const email = (hdr && EMAIL.test(hdr) ? hdr : await readSigned(secret, req, 'hb_who'))?.toLowerCase() || null;
      isAdmin = !!email && (admins.includes(email) || (await readSigned(secret, req, 'hb_admin')) === email);
      if (email) who = { email, userId: email, orgId: null, side: 'app', isAdmin };
    }

    // Per-request context: the demo scopes admin screens and alerts to the visitor's own sandbox.
    // Saved branding (hb_settings) applies to the admin and to every email; each demo visitor has their own.
    const scopeKey = demo ? who.orgId : 'global';
    const brand = await loadSettings(env.db, scopeKey, cfg);
    const origin = cfg.APP_ORIGIN || url.origin;
    const ctx = branded({
      db: env.db, files: env.files, background: env.background,
      auth: { viewer: async () => who, firstNameFor: async () => '' },
      email: demo ? { send: async m => { await env.db.run('INSERT INTO hb_outbox (org_id, to_addr, subject, body, created_at) VALUES (?, ?, ?, ?, ?)', [who.orgId, m.to, m.subject, m.text || '', new Date().toISOString()]); return true; } } : env.email,
      config: demo ? { ...cfg, FEEDBACK_ALERT_EMAILS: who.email, FEEDBACK_ROUTINE_TOKEN: '' } : cfg,
      scope: demo ? { orgId: who.orgId } : null,
    }, brand, origin);
    const v = who ? await s.viewer(ctx, req) : null;
    const app = cfg.APP_NAME || 'Heardback';
    const nav = P.navFor({ isAdmin, demo, signedIn: !!who });
    const page = async (title, body, status = 200) => {
      let widget = '', strips = '';
      if (v) { const w = P.widget({ app, template: env.widgetTemplate, strip: await s.stripData(ctx, v, req.url) }); widget = w.html; strips = w.strips; }
      return html(P.layout({ title, body: strips + body, nav, widget, app }), status, { ...SECURITY, ...(demo ? NOINDEX : {}), ...(set.length ? { 'set-cookie': set[0] } : {}) });
    };
    const out = r => { const res = respond(r); if (res && set.length) res.headers.append('set-cookie', set[0]); return res; };

    // Rate limits on every write.
    if (method === 'POST') {
      if (!s.sameOrigin(req) && !path.startsWith('/api/')) return new Response('Cross-site request refused.', { status: 403 });
      const cap = path === '/feedback/send' ? (demo ? 10 : 30) : (demo ? 120 : 600);
      if (await limited(env.db, `${path === '/feedback/send' ? 'send' : 'post'}:${ip}`, cap, 600)) return out({ status: 429, json: { ok: false, error: 'Too many requests. Try again in a few minutes.' } });
    }

    // ---- First run: choose the admin password (only while none is set) ----
    const needsSetup = !demo && !cfg.ADMIN_PASSWORD && !admins.length && !cfg.TRUSTED_EMAIL_HEADER && !await adminSetup(env.db);
    if (!demo && path === '/setup') {
      if (!needsSetup) return Response.redirect(new URL('/signin', url), 303);
      if (method === 'GET') return page('Set up Heardback', P.setupPage({}));
      const f = await req.formData(), email = String(f.get('email') || '').trim().toLowerCase(), pw = String(f.get('password') || '');
      if (!EMAIL.test(email)) return page('Set up Heardback', P.setupPage({ email, error: 'Enter a valid email.' }), 422);
      if (pw.length < 10) return page('Set up Heardback', P.setupPage({ email, error: 'Use a password of 10 or more characters.' }), 422);
      if (!await claimAdmin(env.db, email, pw)) return Response.redirect(new URL('/signin', url), 303);
      const h = new Headers({ location: '/admin/settings/#install' });
      h.append('set-cookie', await signedCookie(secret, 'hb_who', email, secure));
      h.append('set-cookie', await signedCookie(secret, 'hb_admin', email, secure, 7 * 86400));
      return new Response(null, { status: 303, headers: h });
    }

    // ---- Sign in (not in the demo) ----
    if (!demo && path === '/signin') {
      if (method === 'GET') return page('Sign in', P.signinPage({ adminLogin: !!cfg.ADMIN_PASSWORD || !!await adminSetup(env.db), note: 'For trying Heardback out. In production, put it behind your own sign-in and set TRUSTED_EMAIL_HEADER.' }));
      const f = await req.formData(), email = String(f.get('email') || '').trim().toLowerCase(), pw = String(f.get('password') || '');
      if (!EMAIL.test(email)) return page('Sign in', P.signinPage({ adminLogin: !!cfg.ADMIN_PASSWORD || !!await adminSetup(env.db), error: 'Enter a valid email.' }), 422);
      if (pw && !(cfg.ADMIN_PASSWORD ? timingEq(pw, cfg.ADMIN_PASSWORD) : await checkPassword(pw, await adminSetup(env.db)))) return page('Sign in', P.signinPage({ adminLogin: true, error: 'That admin password is wrong.' }), 401);
      const h = new Headers({ location: '/' });
      h.append('set-cookie', await signedCookie(secret, 'hb_who', email, secure));
      if (pw) h.append('set-cookie', await signedCookie(secret, 'hb_admin', email, secure, 7 * 86400));
      return new Response(null, { status: 303, headers: h });
    }
    if (!demo && path === '/signout' && method === 'POST') {
      const h = new Headers({ location: '/' });
      for (const n of ['hb_who', 'hb_admin']) h.append('set-cookie', `${n}=; Path=/; Max-Age=0`);
      return new Response(null, { status: 303, headers: h });
    }

    // ---- Branding: colors as CSS variables, and the logo (public, so email clients can load it) ----
    if (path === '/brand.css' && method === 'GET') {
      return new Response(brandCss(brand.brand_color), { headers: { 'content-type': 'text/css; charset=utf-8', 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff' } });
    }
    if (path === '/brand/logo' && method === 'GET') {
      const r = respond(await s.image(ctx, brand.logo_key));
      if (r.ok) r.headers.set('cache-control', 'public, max-age=86400');
      return r;
    }

    if (path === '/' && method === 'GET' && needsSetup) return page('Set up Heardback', '<h1>Heardback is running</h1><p class="lede">One step left: choose the admin password.</p><p><a class="btn" href="/setup">Finish setup</a></p>');
    if (path === '/' && method === 'GET') return page('Sample page', who ? P.samplePage({ demo }) : '<h1>Heardback</h1><p class="lede">In-app feedback that tells people when their report ships.</p><p><a class="btn" href="/signin">Sign in to try it</a></p>');
    if (demo && path === '/outbox/') return page('Outbox', P.outboxPage(await outboxFor(env.db, who.orgId)));

    // ---- Review API (bearer token) ----
    if (path === '/api/feedback/guides') {
      const denied = s.routineAuth(ctx, req);
      if (denied) return respond(denied);
      if (demo) return respond({ status: 403, json: { ok: false, error: 'Turned off in the demo.' } });
      if (method === 'GET') return respond({ status: 200, json: { ok: true, guides: (await s.adminGuides(ctx)).guides.map(({ page, title, steps, auto, version, source, broken }) => ({ page, title, steps, auto, version, source, broken })) } });
      if (method !== 'PUT' && method !== 'POST') return respond({ status: 405, json: { ok: false } });
      if (Number(req.headers.get('content-length') || 0) > 256 * 1024) return respond({ status: 413, json: { ok: false, error: 'The guides file is larger than 256 KB.' } });
      const body = await req.text();
      if (body.length > 256 * 1024) return respond({ status: 413, json: { ok: false, error: 'The guides file is larger than 256 KB.' } });
      const r = await pushGuideFile(ctx, env.db, body);
      return respond({ status: r.ok ? 200 : 422, json: r });
    }
    if (path.startsWith('/api/feedback/reports')) {
      const denied = s.routineAuth(ctx, req);
      if (denied) return respond(denied);
      const m = path.match(/^\/api\/feedback\/reports(?:\/(\d+))?(\/shot)?$/);
      if (!m) return respond({ status: 404, json: { ok: false } });
      if (!m[1] && method === 'GET') return respond(await s.routineList(ctx, url.searchParams.get('status') || 'new'));
      if (!m[1] && method === 'POST') return respond(await s.routineCreate(ctx, await req.json().catch(() => null)));
      if (m[2]) { const r = await env.db.first('SELECT shot_key FROM feedback WHERE id = ?', [Number(m[1])]); return respond(await s.image(ctx, r?.shot_key)); }
      if (method === 'PATCH') return respond(await s.routinePatch(ctx, m[1], await req.json().catch(() => null)));
      return respond(await s.routineGet(ctx, m[1]));
    }

    // ---- Reporter ----
    if (path.startsWith('/feedback/')) {
      if (path === '/feedback/review') return out(await s.startReview(ctx, req));
      if (!v) return method === 'GET' ? Response.redirect(new URL('/signin', url), 303) : out({ status: 401, json: { ok: false, error: 'Sign in first.' } });
      if (path === '/feedback/send' && method === 'POST') {
        const r = await s.takeReport(ctx, req, v);
        if (r.status === 200 && brand.webhook_url && !demo) env.background(postWebhook(env.db, brand.webhook_url, r.json.id, origin).catch(() => {}));
        return out(r);
      }
      if (path === '/feedback/error' && method === 'POST') return out(await s.takeError(ctx, req, v));
      if (path === '/feedback/guide' && method === 'GET') return out(await s.guideFor(ctx, url.searchParams.get('page'), { exact: url.searchParams.get('exact') === '1' }));
      if (path === '/feedback/guide/event' && method === 'POST') {
        const b = await req.json().catch(() => null), r = await s.guideEvent(ctx, b);
        if (r.count === 3 && /^miss/.test(b.kind) && brand.webhook_url && !demo) env.background(postGuideAlert(brand.webhook_url, r.page, b.kind, origin).catch(() => {}));
        return out(r);
      }
      if (path === '/feedback/hide' && method === 'POST') return out(await s.hideStrip(ctx, req, v));
      if (path === '/feedback/view' && method === 'POST') { const b = await req.json().catch(() => ({})); await s.countView(ctx, v, String(b.path || '/')); return new Response(null, { status: 204 }); }
      if (path === '/feedback/known/') return page('Known issues', P.knownPage(await scopedKnown(ctx, demo, who)));
      if (path === '/feedback/roadmap/') return page('Roadmap', P.roadmapPage(await s.roadmapData(ctx, v)));
      if (path === '/feedback/mine/') return page('Your feedback', P.minePage(await s.mineList(ctx, v)));
      const m = path.match(/^\/feedback\/mine\/(\d+)\/(shot|after)?$/);
      if (m) {
        const d = await s.mineOne(ctx, v, m[1], m[2] || '');
        if (!d) return page('Not found', P.notFound(), 404);
        return m[2] ? out(d) : page(`Feedback #${m[1]}`, P.mineOnePage(d));
      }
    }

    // ---- Admin ----
    if (path === '/admin' || path.startsWith('/admin/')) {
      if (!who) return Response.redirect(new URL(needsSetup ? '/setup' : '/signin', url), 303);
      if (!isAdmin) return page('Admins only', '<h1>Admins only</h1><p>Sign in again with the admin password.</p>', 403);
      const admin = who.email, f = Object.fromEntries(url.searchParams), q = url.searchParams;
      const scope = demo ? ' AND org_id = ?' : '', sa = demo ? [who.orgId] : [];
      const own = async id => { const r = await env.db.first('SELECT org_id FROM feedback WHERE id = ?', [Number(id)]); return r && (!demo || r.org_id === who.orgId); };
      const newCount = Number((await env.db.first(`SELECT COUNT(*) AS n FROM feedback WHERE status = 'new' AND duplicate_of IS NULL${scope}`, sa))?.n || 0);
      const people = [...new Set([...admins, ...(await env.db.all(`SELECT DISTINCT assignee FROM feedback WHERE assignee IS NOT NULL${scope} ORDER BY assignee LIMIT 50`, sa)).map(r => r.assignee)])].filter(p => p !== 'me');
      const view = (o, status = 200) => html(A.shell({ brand, people, brandVersion: brand.brand_color.slice(1) + (brand.logo_v || ''), demo, email: admin, newCount, q: f.q || '', flash: flashFor(q), ...o }),
        status, { ...SECURITY, ...(demo ? NOINDEX : {}), 'cache-control': 'no-store', ...(set.length ? { 'set-cookie': set[0] } : {}) });
      const missing = () => view({ title: 'Not found', active: '', body: '<div class="empty"><p>That report is not here.</p><p><a class="btn" href="/admin/feedback/">Back to reports</a></p></div>' }, 404);

      if (path === '/admin' || path === '/admin/') return view({ title: 'Overview', active: 'overview', body: A.overviewPage(await overviewData(env.db, scope, sa)) });
      if (path === '/admin/feedback/') {
        const d = await s.adminList(ctx, f, admin);
        return view({ title: 'Reports', active: 'list', viewQs: viewQs(url), crumb: d.status ? esc(s.STATES[d.status]) : '', body: A.listPage({ ...d, back: path + url.search, csv: !demo }) });
      }
      if (path === '/admin/feedback/board/') return view({ title: 'Board', active: 'board', viewQs: viewQs(url), body: A.boardPage(await s.adminBoard(ctx, f, admin), path + url.search) });
      if (path === '/admin/feedback/feedback.csv') return out(demo ? { status: 403, body: 'Turned off in the demo.' } : await s.csv(ctx));
      if (path === '/admin/feedback/bulk' && method === 'POST') return out(await bulkEdit(ctx, await req.formData(), admin, own));
      if (path === '/admin/roadmap/') {
        if (method === 'POST' && !demo) {
          const b = await req.formData();
          if (b.get('action') === 'ship') await s.shipRoadmapItem(ctx, Number(b.get('item')), { note: b.get('note') }, admin);
          if (b.get('action') === 'add' && String(b.get('title') || '').trim().length >= 4) {
            const bucket = ['progress', 'next', 'later', 'considering'].includes(b.get('bucket')) ? b.get('bucket') : 'next';
            await env.db.insert('INSERT INTO roadmap_items (title, description, bucket, audience, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)',
              [String(b.get('title')).trim().slice(0, 140), String(b.get('description') || '').slice(0, 600) || null, bucket, 'all', admin, new Date().toISOString()]);
          }
          return out({ status: 303, redirect: '/admin/roadmap/?saved=1' });
        }
        return view({ title: 'Roadmap', active: 'roadmap', body: A.roadmapAdminPage(await env.db.all('SELECT * FROM roadmap_items ORDER BY bucket, sort, id DESC LIMIT 200', []), { roadmapWrites: !demo }) });
      }
      if (path === '/admin/guides/record') {
        // Same-site paths only: the recorder runs where the widget is, and this is never an open redirect.
        const to = cleanChangeLink(String(url.searchParams.get('path') || '').trim().split('#')[0]);
        return out({ status: 303, redirect: to ? `${to}#hb-record` : '/admin/guides/?e=page#guide' });
      }
      if (path === '/admin/guides/') {
        if (method === 'POST') {
          const b = await req.formData();
          if (b.get('action') === 'source' && !demo) {
            const raw = String(b.get('guides_url') || '').trim();
            let ok = !raw;
            try { ok = ok || (new URL(raw).protocol === 'https:' && raw.length <= 500); } catch { /* not a URL */ }
            if (!ok) return out({ status: 303, redirect: '/admin/guides/?e=url#source' });
            await setSetting(env.db, 'global', 'guides_url', raw);
            const r = raw ? await syncGuideSource(ctx, env.db, cfg, admin) : null;
            return out({ status: 303, redirect: `/admin/guides/?synced=${!r || r.ok ? 1 : 0}#source` });
          }
          if (b.get('action') === 'sync' && !demo) { const r = await syncGuideSource(ctx, env.db, cfg, admin); return out({ status: 303, redirect: `/admin/guides/?synced=${!r || r.ok ? 1 : 0}#source` }); }
          return out(await s.saveGuide(ctx, b, admin));
        }
        return view({ title: 'Guides', active: 'guides', body: A.guidesPage(await s.adminGuides(ctx, q.get('page') || ''), { query: q, on: s.guidesOn(ctx), source: demo ? null : await guideSource(env.db, cfg), origin }) });
      }
      if (path === '/admin/settings/preview') {
        const m = await s.fixedEmail(ctx, sampleReport(admin));
        return new Response(`<!doctype html><html><head><meta charset="utf-8"><base target="_blank"></head><body style="margin:16px;background:#fff">${m.html}</body></html>`, {
          headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
            'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' https: data:; frame-ancestors 'self'; base-uri 'none'" } });
      }
      if (path === '/admin/settings/') {
        if (method === 'POST') {
          const b = await req.formData();
          if (b.get('action') === 'test') {
            const ok = await ctx.email.send(await s.fixedEmail(ctx, sampleReport(admin))).catch(() => false);
            return out({ status: 303, redirect: `/admin/settings/?test=${ok ? (demo ? 'outbox' : 'sent') : 'failed'}` });
          }
          if (demo) b.delete('webhook_url');
          await saveSettings(env.db, scopeKey, b);
          const logo = b.get('logo');
          if (b.get('logo_remove') && brand.logo_key) { await env.files.delete(brand.logo_key).catch(() => {}); await setSetting(env.db, scopeKey, 'logo_key', ''); }
          else if (logo && typeof logo === 'object' && logo.size > 0) {
            const bytes = logo.size <= LOGO_BYTES ? new Uint8Array(await logo.arrayBuffer()) : null, type = bytes && sniffImage(bytes);
            if (!type) return out({ status: 303, redirect: '/admin/settings/?e=logo' });
            const key = `brand/${scopeKey}/logo.${EXT[type]}`;
            if (brand.logo_key && brand.logo_key !== key) await env.files.delete(brand.logo_key).catch(() => {});
            await env.files.put(key, bytes, type);
            await setSetting(env.db, scopeKey, 'logo_key', key);
            await setSetting(env.db, scopeKey, 'logo_v', Date.now().toString(36));
          }
          return out({ status: 303, redirect: '/admin/settings/?saved=1' });
        }
        return view({ title: 'Settings', active: 'settings', body: A.settingsPage(brand, { demo, install: demo ? null : { origin, key: await identityKey(secret), envOrigins: originList(cfg.EMBED_ORIGINS) } }) });
      }
      const m = path.match(/^\/admin\/feedback\/(\d+)\/(move|shot)?$/);
      if (m) {
        if (!await own(m[1])) return missing();
        if (m[2] === 'shot') { const r = await env.db.first('SELECT shot_key FROM feedback WHERE id = ?', [Number(m[1])]); return out(await s.image(ctx, r?.shot_key)); }
        if (m[2] === 'move' && method === 'POST') return out(await s.adminMove(ctx, req, admin, m[1]));
        if (method === 'POST') {
          const body = await req.clone().formData();
          if (demo && body.get('action') === 'roadmap') return out({ status: 303, redirect: `/admin/feedback/${m[1]}/` });
          if (body.get('action') === 'merge' && !await own(body.get('into'))) return out({ status: 303, redirect: `/admin/feedback/${m[1]}/?e=merge` });
          return out(await s.adminSave(ctx, req, admin, m[1]));
        }
        const d = await s.adminDetail(ctx, m[1]);
        return view({ title: `Report #${m[1]}`, active: 'list', crumb: '<a href="/admin/feedback/">Reports</a>', body: A.detailPage(d, { query: q, roadmapWrites: !demo }) });
      }
      if (path.startsWith('/admin/')) return missing();
    }
    return page('Not found', P.notFound(), 404);
  };
}

/** Known issues: in the demo, only the visitor's own sandbox. */
async function scopedKnown(ctx, demo, who) {
  if (!demo) return s.knownData(ctx);
  const since = new Date(Date.now() - 14 * 864e5).toISOString();
  const rows = await ctx.db.all(`SELECT id, status, title, comment, page FROM feedback WHERE org_id = ?
    AND (status IN ('known', 'planned') OR (status = 'fixed' AND updated_at > ?)) ORDER BY id DESC LIMIT 200`, [who.orgId, since]);
  const line = r => ({ id: r.id, text: r.title || String(r.comment).slice(0, 140), page: String(r.page || '').split('?')[0] });
  return { known: rows.filter(r => r.status !== 'fixed').map(line), fixed: rows.filter(r => r.status === 'fixed').map(line) };
}

const esc = P.esc;

/** The list and board share filters, apart from the state (the board shows every state). */
function viewQs(url) {
  const q = new URLSearchParams();
  for (const k of ['q', 'kind', 'priority', 'tag', 'assignee']) if (url.searchParams.get(k)) q.set(k, url.searchParams.get(k));
  const s = q.toString();
  return s ? `?${s}` : '';
}

/** Admin flash line from the redirect's query string. */
function flashFor(q) {
  if (q.get('e')) return null; // pages show their own error
  if (q.get('bulk') != null) {
    const n = Number(q.get('bulk')) || 0, k = Number(q.get('skipped')) || 0;
    return { kind: 'ok', text: `Updated ${n} report${n === 1 ? '' : 's'}.${k ? ` Skipped ${k} without a What changed note: open each one to write it, then mark it Fixed.` : ''}` };
  }
  const test = q.get('test');
  if (test) return test === 'failed' ? { kind: 'warn', text: 'The test email was not accepted. Check EMAIL_WEBHOOK_URL.' } : { kind: 'ok', text: test === 'outbox' ? 'Test email sent. See it in the Outbox.' : 'Test email sent to you.' };
  if (q.get('merged')) return { kind: 'ok', text: `Merged #${Number(q.get('merged'))} into this report.` };
  if (q.get('unmerged')) return { kind: 'ok', text: 'Unmerged.' };
  if (q.get('linked')) return { kind: 'ok', text: 'Added to the roadmap.' };
  if (q.get('deleted')) return { kind: 'ok', text: 'Guide deleted.' };
  if (q.get('told') != null) return { kind: 'ok', text: Number(q.get('told')) ? `Marked ${Number(q.get('told'))} report(s) fixed. Each person gets the usual fixed notice.` : 'No open reports to tell.' };
  if (q.get('synced') === '0') return { kind: 'warn', text: 'The guides file could not be loaded. See why under Guides file.' };
  if (q.get('synced')) return { kind: 'ok', text: 'Guides file loaded. See the result under Guides file.' };
  if (q.get('saved')) {
    const n = q.get('notice');
    return { kind: 'ok', text: `Saved.${n === 'emailed' ? ' The reporter was emailed.' : n === 'email failed' ? ' The email to the reporter failed; it will be retried.' : n === s.SHOWN ? ' The reporter will see it in the app.' : ''}` };
  }
  return null;
}

/** :root color variables from the brand color, for the admin. */
function brandCss(hex) {
  const p = palette(hex);
  const vars = (x, ink, tint) => `--primary:${x.primary};--on-primary:${x.on};--tint:${tint};--tint-line:${x.tintLine};--accent-ink:${ink};`;
  return `:root{${vars(p, p.ink, p.tint)}}\n@media (prefers-color-scheme: dark){:root{${vars(p, p.darkInk, p.darkTint)}--tint-line:${p.darkTint};}}\n`;
}

/** Numbers for the overview, scoped to the demo sandbox when there is one. */
async function overviewData(db, scope, sa) {
  const iso = d => new Date(Date.now() - d * 864e5).toISOString();
  const one = async (sql, args) => Number((await db.first(sql, [...args, ...sa]))?.n || 0);
  const [newWeek, newPrev, open, told, fixed, counts, perDay, latest] = await Promise.all([
    one(`SELECT COUNT(*) AS n FROM feedback WHERE created_at >= ?${scope}`, [iso(7)]),
    one(`SELECT COUNT(*) AS n FROM feedback WHERE created_at >= ? AND created_at < ?${scope}`, [iso(14), iso(7)]),
    one(`SELECT COUNT(*) AS n FROM feedback WHERE status IN ('new', 'known', 'planned') AND duplicate_of IS NULL${scope}`, []),
    one(`SELECT COUNT(*) AS n FROM feedback WHERE notified_at >= ?${scope}`, [iso(30)]),
    db.all(`SELECT created_at, COALESCE(notified_at, updated_at) AS done FROM feedback WHERE status = 'fixed' AND COALESCE(notified_at, updated_at) >= ?${scope} LIMIT 2000`, [iso(90), ...sa]),
    db.all(`SELECT status, COUNT(*) AS n FROM feedback WHERE duplicate_of IS NULL${scope} GROUP BY status`, sa),
    db.all(`SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS n FROM feedback WHERE created_at >= ?${scope} GROUP BY day`, [iso(30), ...sa]),
    db.all(`SELECT id, created_at, email, kind, status, page, comment, title, shot_key FROM feedback WHERE duplicate_of IS NULL${scope} ORDER BY id DESC LIMIT 6`, sa),
  ]);
  const days = fixed.map(r => (Date.parse(r.done) - Date.parse(r.created_at)) / 864e5).filter(x => x >= 0).sort((a, b) => a - b);
  const mid = days.length ? (days.length % 2 ? days[(days.length - 1) / 2] : (days[days.length / 2 - 1] + days[days.length / 2]) / 2) : null;
  const byDay = Object.fromEntries(perDay.map(r => [r.day, Number(r.n)]));
  const trend = Array.from({ length: 30 }, (_, i) => { const day = iso(29 - i).slice(0, 10); return { day, n: byDay[day] || 0 }; });
  return { newWeek, newPrev, open, told, medianDays: mid == null ? null : mid < 1 ? '<1' : Math.round(mid * 10) / 10, trend,
    counts: Object.fromEntries(counts.map(c => [c.status, Number(c.n)])), latest: latest.map(r => ({ ...r, dupes: 0, tags: [] })) };
}

/** The reports list's bulk bar: state, priority, assignee and a tag for every selected report in scope. */
async function bulkEdit(ctx, f, admin, own) {
  const back = safeBack(f.get('back'), '/admin/feedback/');
  const ids = [...new Set(f.getAll('ids').map(Number).filter(n => n > 0))].slice(0, 300);
  const status = isStatus(f.get('status')) ? f.get('status') : null;
  const prio = f.get('priority') === 'none' ? 'none' : isPriority(f.get('priority')) ? f.get('priority') : null;
  const a = String(f.get('assignee') || '').trim().toLowerCase();
  const who = a === 'me' ? admin : a === 'none' ? 'none' : a.slice(0, 320) || null;
  const tag = cleanTags(f.get('tag'))[0] || null;
  let n = 0, skipped = 0;
  for (const id of ids) {
    if (!await own(id)) continue;
    const r = await ctx.db.first('SELECT status, priority, assignee, tags, change_note FROM feedback WHERE id = ?', [id]);
    if (status === 'fixed' && r.status !== 'fixed' && !r.change_note) { skipped++; continue; }
    const tags = tag ? cleanTags([...cleanTags(r.tags), tag].join(',')).join(',') : r.tags;
    await ctx.db.run('UPDATE feedback SET status = ?, priority = ?, assignee = ?, tags = ?, updated_by = ?, updated_at = ? WHERE id = ?', [
      status || r.status, prio === 'none' ? null : prio || r.priority, who === 'none' ? null : who || r.assignee, tags || null, admin, new Date().toISOString(), id]);
    if (status === 'fixed') await s.notifyFixed(ctx, id);
    n++;
  }
  const u = new URL(back, 'http://x');
  u.searchParams.set('bulk', String(n));
  if (skipped) u.searchParams.set('skipped', String(skipped));
  return { status: 303, redirect: u.pathname + u.search };
}

/** A made-up report for the email preview and the test email. */
const sampleReport = email => ({
  id: 42, email, side: 'app', kind: 'problem', page: '/projects', comment: 'The export button does nothing when I click it in Safari.',
  change_note: 'Export now works in every browser, and big projects download in a few seconds.', change_kind: 'fix', change_link: null, change_steps: null,
});

/** A guide step that Show me could not find 3 times today: one webhook post, so a redesign that broke a guide gets noticed. */
async function postGuideAlert(hookUrl, page, kind, origin) {
  // `page` is the cleaned, stored guide page (never the raw request), so nothing a visitor sends reaches the team chat.
  const step = Number(String(kind).slice(4)), link = `${origin}/admin/guides/?page=${encodeURIComponent(page)}#guide`;
  await fetch(hookUrl, {
    method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(5000), redirect: 'manual',
    body: JSON.stringify({ text: `Guide ${page}: step ${step} could not find its part of the page 3 times today. Check its selector.\n${link}`, guide: page, step, url: link }),
  });
}

/** /guide-embed.js for a docs page: <div data-heardback-guide="/projects/"></div> shows that guide's steps as a list. */
function guideEmbedScript(origin) {
  return `/* Heardback guide embed. ${origin}/guide-embed.js */
(() => {
  const O = ${JSON.stringify(origin)};
  const rich = (el, text) => String(text).split('**').forEach((part, i) => { if (!part) return; if (i % 2) { const b = document.createElement('strong'); b.textContent = part; el.append(b); } else el.append(part); });
  async function fill(box) {
    if (box.dataset.heardbackDone) return;
    box.dataset.heardbackDone = '1';
    try {
      const r = await fetch(O + '/embed/guide?exact=1&page=' + encodeURIComponent(box.dataset.heardbackGuide || ''), { credentials: 'omit' });
      const g = (await r.json()).guide;
      if (!g) return;
      box.textContent = '';
      box.classList.add('heardback-guide');
      if (box.dataset.heardbackTitle !== 'off') { const h = document.createElement('p'); h.className = 'heardback-guide-title'; const b = document.createElement('strong'); b.textContent = g.title; h.append(b); box.append(h); }
      const ol = document.createElement('ol');
      for (const s of g.steps) { const li = document.createElement('li'); rich(li, s.text); ol.append(li); }
      box.append(ol);
    } catch (e) { /* not on the allowed list, or offline: the page keeps its own text */ }
  }
  const run = () => document.querySelectorAll('[data-heardback-guide]').forEach(fill);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run); else run();
})();
`;
}

/** New report webhook: JSON with a "text" line, which Slack and Teams incoming webhooks post as is. */
async function postWebhook(db, hookUrl, id, origin) {
  const r = await db.first('SELECT id, email, kind, page, comment, shot_key FROM feedback WHERE id = ?', [id]);
  if (!r) return;
  const link = `${origin}/admin/feedback/${r.id}/`, kind = KIND_SHORT[r.kind] || r.kind;
  await fetch(hookUrl, {
    method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(5000), redirect: 'manual',
    body: JSON.stringify({ text: `New feedback #${r.id} (${kind}) on ${r.page}: ${snippet(r.comment, 200)}\n${link}`, id: r.id, kind: r.kind, page: r.page,
      comment: r.comment, email: r.email, screenshot: !!r.shot_key, url: link }),
  });
}
