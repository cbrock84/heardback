// The standalone app's router: Web-standard Request in, Response out, so the same code runs under
// Node (app/node.js) and Cloudflare Workers (app/worker.js).
//
// Identity: a signed cookie holds the reporter's email (sign in with an email; for real use, put the
// app behind your own sign-in and set TRUSTED_EMAIL_HEADER). ADMIN_PASSWORD unlocks the admin screens.
// Demo mode (DEMO=true): every visitor gets a private sandbox (their own sample reports), is an
// admin of it, and sees email in /outbox/ instead of receiving it.
import * as s from '../server/feedback-server.js';
import * as P from './pages.js';
import { seedVisitor, outboxFor, limited } from './demo.js';

const enc = new TextEncoder();
const on = v => v === true || v === 'true' || v === '1';
const html = (body, status = 200, headers = {}) => new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8', ...headers } });
const SECURITY = {
  'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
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
 * config adds: APP_SECRET (required), ADMIN_PASSWORD, ADMIN_EMAILS, DEMO, TRUSTED_EMAIL_HEADER.
 */
export function createHandler(env) {
  const cfg = env.config, demo = on(cfg.DEMO);
  if (!cfg.APP_SECRET || String(cfg.APP_SECRET).length < 16) throw new Error('Set APP_SECRET to a random string of 16 or more characters.');
  const admins = String(cfg.ADMIN_EMAILS || '').toLowerCase().split(',').map(x => x.trim()).filter(Boolean);

  return async function handle(req) {
    const url = new URL(req.url), path = url.pathname, method = req.method;
    const secure = url.protocol === 'https:';
    const ip = req.headers.get('cf-connecting-ip') || req.headers.get('x-real-ip') || 'local';

    // Static files first: no identity needed.
    if (path.startsWith('/assets/') && method === 'GET') {
      const a = await env.asset(path.slice(8));
      return a ? new Response(a.body, { headers: { 'content-type': a.type, 'cache-control': 'public, max-age=3600', 'x-content-type-options': 'nosniff' } }) : new Response('Not found', { status: 404 });
    }
    if (path === '/healthz') return new Response('ok');
    if (path === '/robots.txt') return new Response(demo ? 'User-agent: *\nDisallow: /\n' : 'User-agent: *\nDisallow: /admin/\nDisallow: /feedback/\n', { headers: { 'content-type': 'text/plain' } });

    // Who is this?
    const set = [];
    let who = null, isAdmin = false;
    if (demo) {
      let id = await readSigned(cfg.APP_SECRET, req, 'hb_visitor');
      if (!id) {
        if (await limited(env.db, `visitor:${ip}`, 20, 3600)) return html(P.layout({ title: 'Slow down', body: '<h1>Too many new sessions</h1><p>Try again in an hour.</p>' }), 429, SECURITY);
        id = crypto.randomUUID().slice(0, 12);
        set.push(await signedCookie(cfg.APP_SECRET, 'hb_visitor', id, secure, 3600));
        await seedVisitor(env.db, id);
      }
      who = { email: `visitor-${id}@demo.invalid`, userId: id, orgId: `v-${id}`, side: 'app', isAdmin: true };
      isAdmin = true;
    } else {
      const hdr = cfg.TRUSTED_EMAIL_HEADER && req.headers.get(cfg.TRUSTED_EMAIL_HEADER);
      const email = (hdr && EMAIL.test(hdr) ? hdr : await readSigned(cfg.APP_SECRET, req, 'hb_who'))?.toLowerCase() || null;
      isAdmin = !!email && (admins.includes(email) || (await readSigned(cfg.APP_SECRET, req, 'hb_admin')) === email);
      if (email) who = { email, userId: email, orgId: null, side: 'app', isAdmin };
    }

    // Per-request context: the demo scopes admin screens and alerts to the visitor's own sandbox.
    const ctx = {
      db: env.db, files: env.files, background: env.background,
      auth: { viewer: async () => who, firstNameFor: async () => '' },
      email: demo ? { send: async m => { await env.db.run('INSERT INTO hb_outbox (org_id, to_addr, subject, body, created_at) VALUES (?, ?, ?, ?, ?)', [who.orgId, m.to, m.subject, m.text || '', new Date().toISOString()]); return true; } } : env.email,
      config: demo ? { ...cfg, FEEDBACK_ALERT_EMAILS: who.email, FEEDBACK_ROUTINE_TOKEN: '' } : cfg,
      scope: demo ? { orgId: who.orgId } : null,
    };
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

    // ---- Sign in (not in the demo) ----
    if (!demo && path === '/signin') {
      if (method === 'GET') return page('Sign in', P.signinPage({ adminLogin: !!cfg.ADMIN_PASSWORD, note: 'For trying Heardback out. In production, put it behind your own sign-in and set TRUSTED_EMAIL_HEADER.' }));
      const f = await req.formData(), email = String(f.get('email') || '').trim().toLowerCase(), pw = String(f.get('password') || '');
      if (!EMAIL.test(email)) return page('Sign in', P.signinPage({ adminLogin: !!cfg.ADMIN_PASSWORD, error: 'Enter a valid email.' }), 422);
      if (pw && !(cfg.ADMIN_PASSWORD && timingEq(pw, cfg.ADMIN_PASSWORD))) return page('Sign in', P.signinPage({ adminLogin: true, error: 'That admin password is wrong.' }), 401);
      const h = new Headers({ location: '/' });
      h.append('set-cookie', await signedCookie(cfg.APP_SECRET, 'hb_who', email, secure));
      if (pw) h.append('set-cookie', await signedCookie(cfg.APP_SECRET, 'hb_admin', email, secure, 7 * 86400));
      return new Response(null, { status: 303, headers: h });
    }
    if (!demo && path === '/signout' && method === 'POST') {
      const h = new Headers({ location: '/' });
      for (const n of ['hb_who', 'hb_admin']) h.append('set-cookie', `${n}=; Path=/; Max-Age=0`);
      return new Response(null, { status: 303, headers: h });
    }

    if (path === '/' && method === 'GET') return page('Sample page', who ? P.samplePage({ demo }) : '<h1>Heardback</h1><p class="lede">In-app feedback that tells people when their report ships.</p><p><a class="btn" href="/signin">Sign in to try it</a></p>');
    if (demo && path === '/outbox/') return page('Outbox', P.outboxPage(await outboxFor(env.db, who.orgId)));

    // ---- Review API (bearer token) ----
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
      if (path === '/feedback/send' && method === 'POST') return out(await s.takeReport(ctx, req, v));
      if (path === '/feedback/error' && method === 'POST') return out(await s.takeError(ctx, req, v));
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
    if (path.startsWith('/admin/')) {
      if (!who) return Response.redirect(new URL('/signin', url), 303);
      if (!isAdmin) return page('Admins only', '<h1>Admins only</h1><p>Sign in again with the admin password.</p>', 403);
      const admin = who.email, f = Object.fromEntries(url.searchParams);
      const own = async id => { const r = await env.db.first('SELECT org_id FROM feedback WHERE id = ?', [Number(id)]); return r && (!demo || r.org_id === who.orgId); };
      if (path === '/admin/feedback/') return page('All reports', P.adminListPage(await s.adminList(ctx, f, admin)));
      if (path === '/admin/feedback/board/') return page('Board', P.boardPage(await s.adminBoard(ctx, f, admin), path + url.search));
      if (path === '/admin/feedback/feedback.csv') return out(demo ? { status: 403, body: 'Turned off in the demo.' } : await s.csv(ctx));
      if (path === '/admin/roadmap/') {
        if (method === 'POST' && !demo) {
          const b = await req.formData();
          if (b.get('action') === 'ship') await s.shipRoadmapItem(ctx, Number(b.get('item')), { note: b.get('note') }, admin);
          if (b.get('action') === 'add' && String(b.get('title') || '').trim().length >= 4) {
            const bucket = ['progress', 'next', 'later', 'considering'].includes(b.get('bucket')) ? b.get('bucket') : 'next';
            await env.db.insert('INSERT INTO roadmap_items (title, description, bucket, audience, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)',
              [String(b.get('title')).trim().slice(0, 140), String(b.get('description') || '').slice(0, 600) || null, bucket, 'all', admin, new Date().toISOString()]);
          }
          return out({ status: 303, redirect: '/admin/roadmap/' });
        }
        return page('Admin roadmap', P.adminRoadmapPage(await env.db.all('SELECT * FROM roadmap_items ORDER BY bucket, sort, id DESC LIMIT 200', []), { roadmapWrites: !demo }));
      }
      const m = path.match(/^\/admin\/feedback\/(\d+)\/(move|shot)?$/);
      if (m) {
        if (!await own(m[1])) return page('Not found', P.notFound(), 404);
        if (m[2] === 'shot') { const r = await env.db.first('SELECT shot_key FROM feedback WHERE id = ?', [Number(m[1])]); return out(await s.image(ctx, r?.shot_key)); }
        if (m[2] === 'move' && method === 'POST') return out(await s.adminMove(ctx, req, admin, m[1]));
        if (method === 'POST') {
          const body = await req.clone().formData();
          if (demo && body.get('action') === 'roadmap') return out({ status: 303, redirect: `/admin/feedback/${m[1]}/` });
          if (body.get('action') === 'merge' && !await own(body.get('into'))) return out({ status: 303, redirect: `/admin/feedback/${m[1]}/?e=merge` });
          return out(await s.adminSave(ctx, req, admin, m[1]));
        }
        const d = await s.adminDetail(ctx, m[1]);
        return page(`Feedback #${m[1]}`, P.detailPage(d, { query: url.searchParams, roadmapWrites: !demo }));
      }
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
