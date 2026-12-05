// Standalone app tests: the router over in-memory SQLite and files, in normal and demo mode.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHandler } from '../app/handler.js';
import { wipeDemo, seedVisitor } from '../app/demo.js';
import { sqliteDb, memoryFiles } from '../examples/sqlite-adapter.js';

test('demo: the wipe clears a busy hour in batches with few queries', async () => {
  const a = app({ DEMO: 'true' });
  for (let i = 0; i < 200; i++) await seedVisitor(a.db, `b${i}`);
  await a.files.put('feedback/v-b7/1-shot.jpg', JPEG, 'image/jpeg');
  await a.db.run("UPDATE feedback SET shot_key = 'feedback/v-b7/1-shot.jpg' WHERE org_id = 'v-b7'", []);
  await a.db.run('UPDATE hb_visitors SET created_at = ?', ['2000-01-01T00:00:00.000Z']);
  let n = 0; const db = {}; for (const k of ['all', 'first', 'run', 'insert']) db[k] = (...x) => { n++; return a.db[k](...x); };
  assert.deepEqual(await wipeDemo(db, a.files), { wiped: 200 });
  assert.ok(n < 50, `queries: ${n}`);
  assert.equal((await a.db.first("SELECT COUNT(*) AS n FROM feedback WHERE org_id LIKE 'v-%'", [])).n, 0);
  assert.equal(a.files.map.size, 0);
});

const O = 'https://fb.example.com';
const read = f => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46]);

function app(extra = {}) {
  const db = sqliteDb(); db.raw.exec(read('migrations/sqlite.sql')); db.raw.exec(read('migrations/app.sql'));
  const files = memoryFiles(), sent = [];
  const handle = createHandler({
    config: { FEEDBACK_ENABLED: 'true', FEEDBACK_FIXED_NOTICES_ENABLED: 'true', FEEDBACK_EMAIL_ENABLED: 'true', APP_ORIGIN: O, APP_SECRET: 'test-secret-0123456789', ADMIN_PASSWORD: 'pw-admin', ...extra },
    db, files, email: { send: async m => { sent.push(m); return true; } }, background: p => p,
    asset: async n => (n === 'app.css' ? { body: 'x', type: 'text/css' } : null), widgetTemplate: read('client/widget.html').split('<!-- Strip:')[0],
  });
  const jar = new Map();
  const req = async (path, { method = 'GET', form, body: raw, headers = {}, cookies = jar } = {}) => {
    const h = new Headers({ origin: O, cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join('; '), ...headers });
    let body = raw;
    if (form) { body = new FormData(); for (const [k, v] of Object.entries(form)) for (const x of [].concat(v)) body.append(k, x); }
    const res = await handle(new Request(O + path, { method, headers: h, body }));
    for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); cookies.set(kv.slice(0, i), kv.slice(i + 1)); }
    return res;
  };
  return { db, files, sent, req, jar };
}

test('needs a long APP_SECRET', () => {
  assert.throws(() => createHandler({ config: { APP_SECRET: 'short' } }), /APP_SECRET/);
});

test('sign in, send feedback, admin needs the password', async () => {
  const a = app();
  assert.equal((await a.req('/feedback/mine/')).status, 303);
  assert.equal((await a.req('/signin', { method: 'POST', form: { email: 'Ana@Example.com' } })).status, 303);
  const sent = await a.req('/feedback/send', { method: 'POST', form: { kind: 'idea', comment: 'Add export', page: '/x', shot: new File([JPEG], 's', { type: 'image/jpeg' }) } });
  assert.equal(sent.status, 200);
  assert.match((await sent.json()).message, /#1/);
  assert.equal((await a.req('/admin/feedback/')).status, 403);
  assert.equal((await a.req('/signin', { method: 'POST', form: { email: 'ana@example.com', password: 'wrong' } })).status, 401);
  assert.equal((await a.req('/signin', { method: 'POST', form: { email: 'ana@example.com', password: 'pw-admin' } })).status, 303);
  assert.equal((await a.req('/admin/feedback/board/')).status, 200);
  const shot = await a.req('/admin/feedback/1/shot');
  assert.equal(shot.headers.get('content-type'), 'image/jpeg');
  assert.match(shot.headers.get('content-security-policy'), /sandbox/);
});

test('forged cookies, cross-site posts and trusted headers', async () => {
  const a = app({ TRUSTED_EMAIL_HEADER: 'x-auth-email', ADMIN_EMAILS: 'boss@example.com' });
  const forged = new Map([['hb_who', 'boss%40example.com.deadbeef']]);
  assert.equal((await a.req('/admin/feedback/', { cookies: forged })).status, 303);
  assert.equal((await a.req('/feedback/send', { method: 'POST', form: { comment: 'x' }, headers: { origin: 'https://evil.example' } })).status, 403);
  assert.equal((await a.req('/admin/feedback/', { headers: { 'x-auth-email': 'boss@example.com' } })).status, 200);
});

test('page responses carry a strict CSP', async () => {
  const res = await app().req('/');
  assert.match(res.headers.get('content-security-policy'), /script-src 'self'/);
});

test('demo: each visitor gets a private sandbox, email lands in the outbox', async () => {
  const a = app({ DEMO: 'true' });
  assert.equal((await a.req('/')).status, 200);
  const mine = await a.db.all('SELECT id, org_id FROM feedback', []);
  assert.equal(mine.length, 6);
  const res = await a.req('/feedback/send', { method: 'POST', form: { kind: 'problem', comment: 'Broken button', page: '/' } });
  const { id } = await res.json();
  assert.equal((await a.req(`/admin/feedback/${id}/`, { method: 'POST', form: { status: 'fixed', change_note: 'Fixed the button.' } })).status, 303);
  const out = await a.db.all('SELECT subject FROM hb_outbox', []);
  assert.ok(out.some(m => /Fixed/.test(m.subject)));
  assert.equal(a.sent.length, 0); // nothing really sent

  const other = new Map();
  await a.req('/', { cookies: other });
  assert.equal((await a.req(`/admin/feedback/${id}/`, { cookies: other })).status, 404);
  assert.equal((await a.req(`/admin/feedback/${mine[0].id}/`, { method: 'POST', form: { action: 'merge', into: String(id + 1) }, cookies: other })).status, 404);
  assert.equal((await a.req('/admin/feedback/feedback.csv')).status, 403);
  assert.equal((await a.req('/admin/roadmap/', { method: 'POST', form: { action: 'add', title: 'Spam spam' } })).status, 200);
  assert.equal((await a.db.first("SELECT COUNT(*) AS n FROM roadmap_items WHERE title = 'Spam spam'", [])).n, 0);
});

test('demo: rate limits and the hourly wipe', async () => {
  const a = app({ DEMO: 'true' });
  await a.req('/');
  let last;
  for (let i = 0; i < 11; i++) last = await a.req('/feedback/send', { method: 'POST', form: { comment: `n${i}`, page: '/' } });
  assert.equal(last.status, 429);
  await a.files.put('feedback/v-x/1-shot.jpg', JPEG, 'image/jpeg');
  await a.db.run("UPDATE feedback SET shot_key = 'feedback/v-x/1-shot.jpg' WHERE id = 1", []);
  await a.db.run('UPDATE hb_visitors SET created_at = ?', ['2000-01-01T00:00:00.000Z']);
  assert.deepEqual(await wipeDemo(a.db, a.files), { wiped: 1 });
  assert.equal((await a.db.first('SELECT COUNT(*) AS n FROM feedback', [])).n, 0);
  assert.equal(a.files.map.size, 0);
  assert.ok((await a.db.first('SELECT COUNT(*) AS n FROM roadmap_items', [])).n > 0);
});

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
async function signedInAdmin(extra) {
  const a = app(extra);
  await a.req('/signin', { method: 'POST', form: { email: 'ana@example.com', password: 'pw-admin' } });
  return a;
}

test('admin pages render in the dashboard shell, with help in "i" hovers', async () => {
  const a = await signedInAdmin();
  for (const p of ['/admin/', '/admin/feedback/', '/admin/feedback/board/', '/admin/roadmap/', '/admin/settings/']) {
    const res = await a.req(p);
    assert.equal(res.status, 200, p);
    const body = await res.text();
    assert.match(body, /class="shell"/, p);
    assert.match(body, /aria-current="page"/, p);
  }
  const s = await (await a.req('/admin/settings/')).text();
  assert.match(s, /class="i" tabindex="0" role="img" aria-label="Buttons, links/);
  assert.doesNotMatch(s, /class="hint"/);
});

test('branding: saved settings drive the admin colors, the logo and every email', async () => {
  const a = await signedInAdmin();
  const saved = await a.req('/admin/settings/', { method: 'POST', form: { action: 'save', brand_name: 'Acme', brand_color: '#FFCC00', email_from: 'Acme Support', email_sign: 'The Acme crew',
    support_email: 'help@acme.test', email_footer: 'Acme Inc, 1 Main St', webhook_url: 'http://not-https.test', logo: new File([PNG], 'l.png', { type: 'image/png' }) } });
  assert.equal(saved.status, 303);
  const css = await (await a.req('/brand.css')).text();
  assert.match(css, /--primary:#ffcc00;--on-primary:#111827/);
  const logo = await a.req('/brand/logo', { cookies: new Map() });
  assert.equal(logo.headers.get('content-type'), 'image/png');
  assert.match(await (await a.req('/admin/')).text(), /<title>Overview · Acme<\/title>/);
  const preview = await a.req('/admin/settings/preview');
  assert.match(preview.headers.get('content-security-policy'), /default-src 'none'/);
  const html = await preview.text();
  assert.match(html, /The Acme crew/); assert.match(html, /Acme Inc, 1 Main St/); assert.match(html, /\/brand\/logo\?v=/); assert.match(html, /help@acme\.test/);
  assert.equal((await a.req('/admin/settings/', { method: 'POST', form: { action: 'test' } })).headers.get('location'), '/admin/settings/?test=sent');
  assert.equal(a.sent.at(-1).to, 'ana@example.com');
  assert.equal(a.sent.at(-1).fromName, 'Acme Support');
  assert.equal((await a.db.first("SELECT v FROM hb_settings WHERE scope = 'global' AND k = 'webhook_url'", [])).v, '');
  const bad = await a.req('/admin/settings/', { method: 'POST', form: { action: 'save', logo: new File([new Uint8Array([1, 2, 3])], 'x.png', { type: 'image/png' }) } });
  assert.equal(bad.headers.get('location'), '/admin/settings/?e=logo');
});

test('bulk edits change selected reports and skip Fixed without a note', async () => {
  const a = await signedInAdmin();
  for (const c of ['one', 'two', 'three']) await a.req('/feedback/send', { method: 'POST', form: { comment: c, page: '/' } });
  await a.db.run("UPDATE feedback SET change_note = 'Done.' WHERE id = 1", []);
  const res = await a.req('/admin/feedback/bulk', { method: 'POST', form: { ids: ['1', '2'], status: 'fixed', priority: 'p2', assignee: 'me', tag: 'Billing', back: '/admin/feedback/?status=new' } });
  assert.equal(res.headers.get('location'), '/admin/feedback/?status=new&bulk=1&skipped=1');
  const rows = await a.db.all('SELECT id, status, priority, assignee, tags, notified_at FROM feedback ORDER BY id', []);
  assert.deepEqual([rows[0].status, rows[0].priority, rows[0].assignee, rows[0].tags], ['fixed', 'p2', 'ana@example.com', 'billing']);
  assert.ok(rows[0].notified_at);
  assert.equal(rows[1].status, 'new');
  assert.equal(rows[2].priority, null);
  await a.req('/admin/feedback/bulk', { method: 'POST', form: { ids: ['2', '3'], priority: 'none', assignee: 'none', status: 'known' } });
  assert.deepEqual((await a.db.all('SELECT status FROM feedback WHERE id IN (2, 3)', [])).map(r => r.status), ['known', 'known']);
  assert.match(await (await a.req('/admin/feedback/?bulk=2')).text(), /Updated 2 reports/);
});

test('overview numbers and the new report webhook', async () => {
  const hooks = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (u, init) => { hooks.push({ u: String(u), body: JSON.parse(init.body) }); return new Response('ok'); };
  try {
    const a = await signedInAdmin();
    await a.req('/admin/settings/', { method: 'POST', form: { action: 'save', webhook_url: 'https://hooks.example.com/x' } });
    await a.req('/feedback/send', { method: 'POST', form: { kind: 'idea', comment: 'Dark mode please', page: '/settings' } });
    assert.equal(hooks.length, 1);
    assert.equal(hooks[0].u, 'https://hooks.example.com/x');
    assert.match(hooks[0].body.text, /New feedback #1 \(Idea\) on \/settings: Dark mode please/);
    assert.equal(hooks[0].body.url, `${O}/admin/feedback/1/`);
    const body = await (await a.req('/admin/')).text();
    assert.match(body, /New this week.*?<p class="kpi-v">1<\/p>/s);
    assert.equal((body.match(/class="bar-c"/g) || []).length, 30);
  } finally { globalThis.fetch = realFetch; }
});

test('demo: branding and settings stay in the visitor sandbox, no webhook', async () => {
  const a = app({ DEMO: 'true' });
  await a.req('/');
  await a.req('/admin/settings/', { method: 'POST', form: { action: 'save', brand_name: 'Mine', webhook_url: 'https://hooks.example.com/x' } });
  assert.equal((await a.db.first("SELECT COUNT(*) AS n FROM hb_settings WHERE k = 'webhook_url'", [])).n, 0);
  assert.match(await (await a.req('/admin/')).text(), /· Mine</);
  const other = new Map();
  await a.req('/', { cookies: other });
  assert.match(await (await a.req('/admin/', { cookies: other })).text(), /· Heardback</);
  assert.equal((await a.req('/admin/settings/', { method: 'POST', form: { action: 'test' } })).headers.get('location'), '/admin/settings/?test=outbox');
  assert.ok((await a.db.all('SELECT subject, body FROM hb_outbox', [])).some(m => /Mine/.test(m.subject) && /The Mine team/.test(m.body)));
  await a.db.run('UPDATE hb_visitors SET created_at = ?', ['2000-01-01T00:00:00.000Z']);
  await wipeDemo(a.db, a.files);
  assert.equal((await a.db.first('SELECT COUNT(*) AS n FROM hb_settings', [])).n, 0);
});

test('keyboard and view helpers: shortcuts sheet, list/board toggle keeps filters, people list, triage anchor', async () => {
  const a = await signedInAdmin({ ADMIN_EMAILS: 'boss@example.com' });
  await a.req('/feedback/send', { method: 'POST', form: { comment: 'Broken export', page: '/' } });
  await a.req('/admin/feedback/bulk', { method: 'POST', form: { ids: ['1'], assignee: 'dev@example.com' } });
  const list = await (await a.req('/admin/feedback/?status=new&tag=billing&q=export')).text();
  assert.match(list, /<dialog class="keys"/);
  assert.match(list, /href="\/admin\/feedback\/board\/\?q=export&amp;tag=billing"/);
  assert.match(list, /<option value="boss@example.com">/);
  assert.match(list, /<option value="dev@example.com">/);
  const board = await (await a.req('/admin/feedback/board/')).text();
  assert.match(board, /data-status="new"/);
  assert.match(board, /<article class="tile" draggable="true" data-id="1">/);
  assert.match(await (await a.req('/admin/feedback/1/')).text(), /id="triage"/);
});

test('first run: no APP_SECRET or ADMIN_PASSWORD, the first visitor sets the admin password once', async () => {
  const a = app({ APP_SECRET: '', ADMIN_PASSWORD: '' });
  assert.match(await (await a.req('/')).text(), /Finish setup/);
  assert.equal((await a.req('/admin/')).headers.get('location'), `${O}/setup`);
  assert.equal((await a.req('/setup', { method: 'POST', form: { email: 'me@example.com', password: 'short' } })).status, 422);
  const ok = await a.req('/setup', { method: 'POST', form: { email: 'me@example.com', password: 'a-long-password' } });
  assert.equal(ok.status, 303);
  assert.equal((await a.req('/admin/settings/')).status, 200);
  const other = new Map();
  assert.equal((await a.req('/setup', { method: 'POST', form: { email: 'x@example.com', password: 'another-password' }, cookies: other })).headers.get('location'), `${O}/signin`);
  assert.equal((await a.req('/signin', { method: 'POST', form: { email: 'x@example.com', password: 'wrong-password' }, cookies: other })).status, 401);
  assert.equal((await a.req('/signin', { method: 'POST', form: { email: 'x@example.com', password: 'a-long-password' }, cookies: other })).status, 303);
  assert.equal((await a.req('/admin/', { cookies: other })).status, 200);
  assert.ok((await a.db.first("SELECT v FROM hb_settings WHERE scope = 'system' AND k = 'app_secret'", [])).v.length >= 32);
});

test('embed: script, allowlist, unsigned email, signed identity and the fixed notice', async () => {
  const a = app();
  const site = 'https://shop.example.org';
  const js = await (await a.req('/embed.js')).text();
  assert.match(js, /attachShadow/);
  assert.match(js, /https:\/\/fb\.example\.com\/embed\/send/);
  assert.doesNotMatch(js, /\{known\}/);
  const css = await a.req('/embed.css');
  assert.equal(css.headers.get('access-control-allow-origin'), '*');
  const send = (form, headers = {}) => a.req('/embed/send', { method: 'POST', form, headers: { origin: site, ...headers }, cookies: new Map() });
  assert.equal((await send({ comment: 'Cart is empty', page: '/cart', email: 'buyer@example.org' })).status, 403); // not allowed yet
  await a.db.run("INSERT INTO hb_settings (scope, k, v) VALUES ('global', 'embed_origins', ?)", [site]);
  const pre = await a.req('/embed/send', { method: 'OPTIONS', headers: { origin: site } });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('access-control-allow-origin'), site);
  assert.equal((await send({ comment: 'Cart is empty', page: '/cart' })).status, 422); // needs an email
  const r1 = await send({ comment: 'Cart is empty', page: '/cart?token=abcdef0123456789xyz', email: 'Buyer@Example.org' });
  assert.equal(r1.status, 200);
  assert.equal(r1.headers.get('access-control-allow-origin'), site);
  const row = await a.db.first('SELECT email, page FROM feedback WHERE id = 1', []);
  assert.deepEqual({ ...row }, { email: 'buyer@example.org', page: `${site}/cart` });

  // Signed: the identity key comes from Settings > Install.
  const { identityKey, hmacHex } = await import('../app/embed.js');
  const key = await identityKey('test-secret-0123456789');
  assert.match(await (await a.req('/signin', { method: 'POST', form: { email: 'boss@example.com', password: 'pw-admin' } })) && await (await a.req('/admin/settings/')).text(), new RegExp(key));
  const who = { 'x-hb-user': 'ana@example.org', 'x-hb-sig': await hmacHex(key, 'ana@example.org') };
  assert.equal((await send({ comment: 'Signed report', page: '/x' }, who)).status, 200);
  assert.equal((await send({ comment: 'Forged', page: '/x' }, { ...who, 'x-hb-sig': 'bad' })).status, 422);
  await a.db.run("UPDATE feedback SET status = 'fixed', change_note = 'Works now', notified_at = '2026-01-01' WHERE email = 'ana@example.org'", []);
  const st = await (await a.req('/embed/status', { headers: { origin: site, ...who }, cookies: new Map() })).json();
  assert.equal(st.fixed[0].note, 'Works now');
  assert.deepEqual((await (await a.req('/embed/status', { headers: { origin: site, 'x-hb-user': 'ana@example.org' }, cookies: new Map() })).json()).fixed, []);
  await a.req('/embed/seen', { method: 'POST', headers: { origin: site, ...who }, cookies: new Map() });
  assert.deepEqual((await (await a.req('/embed/status', { headers: { origin: site, ...who }, cookies: new Map() })).json()).fixed, []);
});

test('embed: off in the demo', async () => {
  assert.equal((await app({ DEMO: 'true' }).req('/embed.js')).status, 404);
});

test('page guides: admin writes one, the widget gets it on its page, the embed too', async () => {
  const a = app();
  await a.req('/signin', { method: 'POST', form: { email: 'boss@example.com', password: 'pw-admin' } });
  assert.match(await (await a.req('/admin/guides/')).text(), /No guides yet/);
  const saved = await a.req('/admin/guides/', { method: 'POST', form: { action: 'save', page: '/', title: 'Find your way', steps: 'Open a project. | [data-testid="projects"]\nPress **?**.', auto_open: '1' } });
  assert.equal(saved.headers.get('location'), '/admin/guides/?saved=1&page=%2F');
  const page = await (await a.req('/admin/guides/?page=%2F')).text();
  assert.match(page, /Edit guide/);
  assert.match(page, /Open a project\. \| \[data-testid=&quot;projects&quot;\]/);

  const got = await (await a.req('/feedback/guide?page=%2F')).json();
  assert.equal(got.guide.title, 'Find your way');
  assert.equal((await a.req('/feedback/guide/event', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ page: '/', kind: 'show' }) })).status, 200);
  assert.equal((await a.db.first("SELECT n FROM feedback_guide_events WHERE page = '/' AND kind = 'show'", [])).n, 1);
  assert.equal((await a.req('/feedback/guide?page=%2F', { cookies: new Map() })).status, 303);
  assert.match(await (await a.req('/')).text(), /data-fb-guide="\/feedback\/guide"/);

  // Embed: allowed sites only, no cookies.
  const site = 'https://shop.example.org';
  assert.equal((await a.req('/embed/guide?page=%2F', { headers: { origin: site }, cookies: new Map() })).status, 403);
  await a.db.run("INSERT INTO hb_settings (scope, k, v) VALUES ('global', 'embed_origins', ?)", [site]);
  const e = await a.req('/embed/guide?page=%2F', { headers: { origin: site }, cookies: new Map() });
  assert.equal(e.headers.get('access-control-allow-origin'), site);
  assert.equal((await e.json()).guide.steps.length, 2);
  assert.equal((await a.req('/embed/guide/event', { method: 'POST', headers: { origin: site, 'content-type': 'application/json' }, body: JSON.stringify({ page: '/', kind: 'yes' }), cookies: new Map() })).status, 200);
  assert.match(await (await a.req('/embed.js')).text(), /data-fb-guide=\\"https:\/\/fb\.example\.com\/embed\/guide\\"/);
});

test('page guides: each demo sandbox has its own, seeded with the sample page guide', async () => {
  const a = app({ DEMO: 'true' }), b = new Map();
  assert.equal((await (await a.req('/feedback/guide?page=%2F')).json()).guide.page, '/');
  await a.req('/admin/guides/', { method: 'POST', form: { action: 'save', page: '/x/', title: 'Mine', steps: 'One step.' } });
  assert.equal((await (await a.req('/feedback/guide?page=%2Fx%2F')).json()).guide.title, 'Mine');
  await a.req('/', { cookies: b });
  assert.equal((await (await a.req('/feedback/guide?page=%2Fx%2F', { cookies: b })).json()).guide, null);
});

test('guides file: settings address, sync now, push by API, docs embed, alert on a broken step', async () => {
  const hook = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (u, init) => {
    if (String(u).startsWith('https://docs.example.com/')) return new Response('## /p/ | P\n1. Press **Go**. | #go\n2. Then this. | #then');
    if (String(u).startsWith('https://hooks.example.com/')) { hook.push(JSON.parse(init.body)); return new Response('ok'); }
    return real(u, init);
  };
  try {
    const a = app({ FEEDBACK_ROUTINE_TOKEN: 'routine-token-123' });
    await a.req('/signin', { method: 'POST', form: { email: 'boss@example.com', password: 'pw-admin' } });
    assert.match((await a.req('/admin/guides/', { method: 'POST', form: { action: 'source', guides_url: 'http://docs.example.com/g.md' } })).headers.get('location'), /e=url/);
    for (const u of ['https://localhost/g.md', 'https://169.254.169.254/x', 'https://intranet/g.md']) {
      await a.req('/admin/guides/', { method: 'POST', form: { action: 'source', guides_url: u } });
      assert.match(await (await a.req('/admin/guides/')).text(), /public site name/);
    }
    await a.req('/admin/guides/', { method: 'POST', form: { action: 'source', guides_url: 'https://docs.example.com/g.md' } });
    const page = await (await a.req('/admin/guides/')).text();
    assert.match(page, /From file/);
    assert.match(page, /1 added/);
    assert.match(page, /guide-embed\.js/);
    assert.equal((await (await a.req('/feedback/guide?page=%2Fp%2F')).json()).guide.steps.length, 2);

    // CI push with the review token.
    assert.equal((await a.req('/api/feedback/guides', { method: 'PUT', body: '## /q/ | Q\n1. Hi.', cookies: new Map() })).status, 401);
    const put = await a.req('/api/feedback/guides', { method: 'PUT', body: '## /q/ | Q\n1. Hi. | #hi\n2. Read on.', headers: { authorization: 'Bearer routine-token-123' }, cookies: new Map() });
    assert.deepEqual(await put.json(), { ok: true, added: 1, updated: 0, removed: 1, kept: 0, skipped: 0 });
    const listed = await (await a.req('/api/feedback/guides', { headers: { authorization: 'Bearer routine-token-123' }, cookies: new Map() })).json();
    assert.deepEqual(listed.guides.map(g => g.page), ['/q/']);

    // Docs embed: the script, and the exact guide for an allowed docs site.
    const js = await (await a.req('/guide-embed.js')).text();
    assert.match(js, /data-heardback-guide/);
    const site = 'https://docs.example.org';
    await a.db.run("INSERT INTO hb_settings (scope, k, v) VALUES ('global', 'embed_origins', ?)", [site]);
    assert.equal((await (await a.req('/embed/guide?exact=1&page=%2Fq%2F', { headers: { origin: site }, cookies: new Map() })).json()).guide.title, 'Q');

    // Three misses of one step in a day post once to the webhook.
    await a.db.run("INSERT INTO hb_settings (scope, k, v) VALUES ('global', 'webhook_url', 'https://hooks.example.com/x')", []);
    for (let i = 0; i < 4; i++) await a.req('/feedback/guide/event', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ page: '/q/', kind: 'miss1' }) });
    assert.equal(hook.length, 1);
    assert.match(hook[0].text, /Guide \/q\/: step 1/);
    assert.match(await (await a.req('/admin/guides/')).text(), /Step 1 \(4\)/);
    // A step with no selector, or one that does not exist, is refused; text after the path never reaches the webhook.
    const ev = body => a.req('/feedback/guide/event', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal((await ev({ page: '/q/', kind: 'miss2' })).status, 422);
    assert.equal((await ev({ page: '/q/', kind: 'miss12' })).status, 422);
    for (let i = 0; i < 3; i++) await ev({ page: '/q/?\n<!channel> reset your password', kind: 'miss1' });
    assert.ok(hook.every(h => !/channel|password/.test(h.text)));

    // A file that answers with no guides (a sign-in page) keeps the guides; an explicit empty JSON list clears them.
    const push = body => a.req('/api/feedback/guides', { method: 'PUT', body, headers: { authorization: 'Bearer routine-token-123' }, cookies: new Map() });
    const bad = await push('<!doctype html><title>Sign in</title>');
    assert.equal(bad.status, 422);
    assert.match((await bad.json()).error, /Kept the 1/);
    assert.equal((await (await push('{"guides":[]}')).json()).removed, 1);
  } finally { globalThis.fetch = real; }
});

test('guide recorder: Record opens the page, recorded steps come back into the editor', async () => {
  const a = app();
  await a.req('/signin', { method: 'POST', form: { email: 'boss@example.com', password: 'pw-admin' } });
  assert.equal((await a.req('/admin/guides/record?path=%2Fprojects%2F')).headers.get('location'), '/projects/#hb-record');
  assert.match((await a.req('/admin/guides/record?path=%2F%2Fevil.example')).headers.get('location'), /e=page/);
  const page = await (await a.req('/admin/guides/?new=%2Fp%2F&steps=' + encodeURIComponent('Press **Go**. | #go\nFill in **Name**. | input[name="n"]'))).text();
  assert.match(page, /Press \*\*Go\*\*\. \| #go\nFill in \*\*Name\*\*\. \| input\[name=&quot;n&quot;\]<\/textarea>/);
  assert.match(page, /Recorded steps added/);
  assert.match(page, /Record a guide/);
  await a.req('/admin/guides/', { method: 'POST', form: { action: 'save', page: '/p/', title: 'P', steps: 'One | #one' } });
  assert.match((await a.req('/admin/guides/', { method: 'POST', form: { action: 'save', page: '/p/', title: 'Again', steps: 'Two' } })).headers.get('location'), /e=taken/);
  const edit = await (await a.req('/admin/guides/?page=%2Fp%2F&add=' + encodeURIComponent('Press **Two**. | #two'))).text();
  assert.match(edit, /One \| #one\nPress \*\*Two\*\*\. \| #two<\/textarea>/);
  assert.match(edit, /href="\/p\/#hb-point=%2Fp%2F"/);
});
