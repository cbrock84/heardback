// Standalone app tests: the router over in-memory SQLite and files, in normal and demo mode.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHandler } from '../app/handler.js';
import { wipeDemo } from '../app/demo.js';
import { sqliteDb, memoryFiles } from '../examples/sqlite-adapter.js';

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
  const req = async (path, { method = 'GET', form, headers = {}, cookies = jar } = {}) => {
    const h = new Headers({ origin: O, cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join('; '), ...headers });
    let body;
    if (form) { body = new FormData(); for (const [k, v] of Object.entries(form)) body.set(k, v); }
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
