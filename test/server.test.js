// Server reference tests against a real SQLite database (node:sqlite) and in-memory adapters.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as s from '../server/feedback-server.js';
import { sqliteDb, memoryFiles } from '../examples/sqlite-adapter.js';
import { postgresDb } from '../examples/postgres-adapter.js';

const ORIGIN = 'https://app.example.com';
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46]);
// TEST_DB=pglite runs the same tests on Postgres (PGlite, in-process). PGLITE_PATH can point at the package.
const PG = process.env.TEST_DB === 'pglite';
const schema = readFileSync(new URL(`../migrations/${PG ? 'postgres' : 'sqlite'}.sql`, import.meta.url), 'utf8');

async function freshDb() {
  if (!PG) { const db = sqliteDb(); db.raw.exec(schema); return db; }
  const { PGlite } = await import(process.env.PGLITE_PATH || '@electric-sql/pglite');
  const client = new PGlite();
  await client.exec(schema);
  return postgresDb(client);
}

let ctx, sent, pending;
const ana = { email: 'Ana@Example.com', userId: 'u1', side: 'app', orgId: 'org1', isAdmin: false };

beforeEach(async () => {
  const db = await freshDb();
  sent = []; pending = [];
  ctx = {
    db,
    background: p => { pending.push(p); },
    files: memoryFiles(),
    auth: { viewer: async req => req.who ?? null, firstNameFor: async () => 'Ana Lopez' },
    email: { send: async m => { sent.push(m); return !m.to.includes('bounce'); } },
    config: {
      FEEDBACK_ENABLED: 'true', FEEDBACK_FIXED_NOTICES_ENABLED: 'true', FEEDBACK_EMAIL_ENABLED: 'true', APP_NAME: 'Acme', APP_ORIGIN: ORIGIN,
      FEEDBACK_ALERT_EMAILS: 'admin@example.com', GUIDE_ORIGINS: 'https://docs.example.com', ISSUE_REPO: 'acme/app', FEEDBACK_ROUTINE_TOKEN: 'secret-token-123',
    },
  };
});

function sendReq(fields, { origin = ORIGIN, file } = {}) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  if (file) fd.set(file.name, new File([file.bytes], 'x', { type: file.type || 'image/jpeg' }));
  const req = new Request(`${ORIGIN}/feedback/send`, { method: 'POST', body: fd, headers: origin ? { origin } : {} });
  return req;
}
const v = async who => s.viewer(ctx, { who });

test('viewer: off, signed out, impersonating, audience modes', async () => {
  assert.equal((await v(ana)).email, 'ana@example.com');
  assert.equal(await v(null), null);
  assert.equal(await v({ ...ana, impersonating: true }), null);
  ctx.config.FEEDBACK_AUDIENCE = 'admins';
  assert.equal(await v(ana), null);
  ctx.config.FEEDBACK_AUDIENCE = 'allowlist'; ctx.config.FEEDBACK_DOMAINS = 'example.com';
  assert.ok(await v(ana));
  ctx.config.FEEDBACK_DOMAINS = 'other.com'; ctx.config.FEEDBACK_ORGS_ENABLED = 'true';
  assert.equal(await v(ana), null);
  await ctx.db.run('INSERT INTO feedback_orgs (org_id, added_at) VALUES (?, ?)', ['org1', '2026-01-01T00:00:00.000Z']);
  assert.ok(await v(ana));
  ctx.config.FEEDBACK_ENABLED = 'false';
  assert.equal(await v(ana), null);
});

test('send: stores the report and screenshot, alerts admins once', async () => {
  const who = await v(ana);
  const out = await s.takeReport(ctx, sendReq({ kind: 'idea', comment: ' Add export ', page: '/a/Zx81kd9fj2LkQmw8aP0s/?tab=x', viewport: '1440x900', errors: '["TypeError: x"]', agent: 'UA' }, { file: { name: 'shot', bytes: JPEG } }), who);
  assert.equal(out.status, 200);
  assert.equal(out.json.message, `Thanks. Your feedback is #${out.json.id}.`);
  const r = await ctx.db.first('SELECT * FROM feedback WHERE id = ?', [out.json.id]);
  assert.equal(r.email, 'ana@example.com');
  assert.equal(r.comment, 'Add export');
  assert.equal(r.page, '/a/:token/?tab=x');
  assert.equal(r.shot_key, `feedback/org1/${r.id}-shot.jpg`);
  assert.deepEqual(JSON.parse(r.errors), ['TypeError: x']);
  await Promise.all(pending); // the alert runs in the background
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'admin@example.com');
  assert.match(sent[0].subject, /^Feedback #1 \(idea\) on \/a\/:token\/\?tab=x$/);
  assert.equal(await s.alertAdmins(ctx, r.id), false, 'claimed once');
});

test('send: refuses cross-site, empty, SVG, oversize', async () => {
  const who = await v(ana);
  assert.equal((await s.takeReport(ctx, sendReq({ comment: 'x' }, { origin: 'https://evil.example' }), who)).status, 403);
  assert.equal((await s.takeReport(ctx, sendReq({ comment: 'x' }, { origin: null }), who)).status, 403);
  assert.equal((await s.takeReport(ctx, sendReq({ comment: '   ' }), who)).status, 422);
  assert.equal((await s.takeReport(ctx, sendReq({ comment: 'x' }, { file: { name: 'image', bytes: new TextEncoder().encode('<svg/>'), type: 'image/png' } }), who)).status, 422);
  assert.equal((await s.takeReport(ctx, sendReq({ comment: 'x' }, { file: { name: 'image', bytes: new Uint8Array(6 * 1024 * 1024) } }), who)).status, 422);
  assert.equal((await ctx.db.first('SELECT COUNT(*) AS n FROM feedback')).n, 0);
});

test('send: own image wins over screenshot', async () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const fd = new FormData();
  fd.set('comment', 'x'); fd.set('shot', new File([JPEG], 's.jpg')); fd.set('image', new File([png], 'o.png'));
  const out = await s.takeReport(ctx, new Request(`${ORIGIN}/feedback/send`, { method: 'POST', body: fd, headers: { origin: ORIGIN } }), await v(ana));
  assert.match((await ctx.db.first('SELECT shot_key FROM feedback WHERE id = ?', [out.json.id])).shot_key, /\.png$/);
});

async function newReport(comment = 'Due date empty', who = ana) {
  const id = (await s.takeReport(ctx, sendReq({ comment, page: '/projects/12' }), await v(who))).json.id;
  await Promise.all(pending);
  return id;
}

test('notice: fixed with a note emails once, rich fields included', async () => {
  const id = await newReport();
  sent.length = 0;
  const patch = await s.routinePatch(ctx, id, { status: 'fixed', change_note: 'The Due date column fills in.', change_link: '/projects/12', change_kind: 'feature', change_steps: ['Open Projects', 'Pick one'], guide_url: 'https://docs.example.com/projects', guide_title: 'Projects guide' });
  assert.deepEqual(patch.json, { ok: true, notice: 'emailed' });
  const mail = sent.find(m => m.to === 'ana@example.com');
  assert.equal(mail.subject, `Your suggestion is live in Acme (feedback #${id})`);
  assert.match(mail.text, /^Hello Ana,/);
  assert.match(mail.text, /How to use it:\n1\. Open Projects\n2\. Pick one/);
  assert.match(mail.text, /Guide: Projects guide: https:\/\/docs\.example\.com\/projects/);
  assert.match(mail.text, new RegExp(`Your report: ${ORIGIN}/feedback/mine/${id}/`));
  assert.match(mail.html, /Open Projects/);
  // again: nothing more
  assert.equal((await s.routinePatch(ctx, id, { status: 'fixed', title: 't' })).json.notice, 'nothing due');
  assert.equal((await s.sweep(ctx)).notices, 0);
  assert.equal(sent.filter(m => m.to === 'ana@example.com').length, 1);
});

test('notice: fix wording, escaping, no note means no notice', async () => {
  const id = await newReport('<b>x</b>');
  sent.length = 0;
  assert.equal((await s.routinePatch(ctx, id, { status: 'fixed' })).json.notice, 'nothing due');
  assert.equal(sent.length, 0);
  await s.routinePatch(ctx, id, { change_note: 'Fixed <it>' });
  const m = sent[0];
  assert.equal(m.subject, `Fixed: your feedback #${id} is live in Acme`);
  assert.match(m.html, /&lt;b&gt;x&lt;\/b&gt;/);
  assert.match(m.html, /Fixed &lt;it&gt;/);
  assert.doesNotMatch(m.html, /<it>/);
});

test('notice: concurrent triggers send one email', async () => {
  const id = await newReport();
  await ctx.db.run("UPDATE feedback SET status = 'fixed', change_note = 'Done' WHERE id = ?", [id]);
  sent.length = 0;
  await Promise.all([s.notifyFixed(ctx, id), s.notifyFixed(ctx, id), s.sweep(ctx)]);
  assert.equal(sent.filter(m => m.to === 'ana@example.com').length, 1);
});

test('notice: failed email retried by the sweep', async () => {
  const id = await newReport('x', { ...ana, email: 'bounce@example.com' });
  assert.equal((await s.routinePatch(ctx, id, { status: 'fixed', change_note: 'Done' })).json.notice, 'email failed');
  ctx.email.send = async () => true;
  assert.equal((await s.sweep(ctx)).retried, 1);
  assert.equal((await ctx.db.first('SELECT notice_result FROM feedback WHERE id = ?', [id])).notice_result, 'emailed');
});

test('reporter pages: owner only, seen on open, strip line', async () => {
  const id = await newReport();
  await s.routinePatch(ctx, id, { status: 'fixed', change_note: 'Done' });
  const who = await v(ana);
  assert.deepEqual((await s.stripData(ctx, who, `${ORIGIN}/x`)).fixedIds, [id]);
  assert.equal(await s.mineOne(ctx, await v({ ...ana, email: 'bob@example.com' }), id), null);
  assert.equal(await s.mineOne(ctx, await v({ ...ana, email: 'bob@example.com' }), id, 'shot'), null);
  const page = await s.mineOne(ctx, who, id);
  assert.match(page.thanks, /make Acme better/);
  assert.deepEqual((await s.stripData(ctx, who, `${ORIGIN}/x`)).fixedIds, []);
});

test('hide: strip 30 days, open-redirect guard', async () => {
  const who = await v(ana);
  const mk = back => { const fd = new FormData(); fd.set('what', 'strip'); fd.set('back', back); return new Request(`${ORIGIN}/feedback/hide`, { method: 'POST', body: fd, headers: { origin: ORIGIN } }); };
  assert.equal((await s.hideStrip(ctx, mk('//evil.example'), who)).redirect, '/');
  assert.equal((await s.hideStrip(ctx, mk('/risks'), who)).redirect, '/risks');
  assert.equal((await s.stripData(ctx, who, `${ORIGIN}/x`)).showStrip, false);
});

test('known issues and roadmap ship', async () => {
  const a = await newReport('Wants export'), b = await newReport('Also export', { ...ana, email: 'bob@example.com' }), c = await newReport('Closed one');
  await s.routinePatch(ctx, a, { status: 'known', title: 'Export to CSV' });
  assert.equal((await s.knownData(ctx)).known[0].text, 'Export to CSV');
  const fd = new FormData(); fd.set('action', 'roadmap'); fd.set('road_title', 'CSV export'); fd.set('road_bucket', 'next');
  const res = await s.adminSave(ctx, new Request(`${ORIGIN}/admin/feedback/${a}/`, { method: 'POST', body: fd }), 'admin@example.com', a);
  assert.match(res.redirect, /linked=1/);
  const item = (await ctx.db.first('SELECT roadmap_item_id AS i, status FROM feedback WHERE id = ?', [a]));
  assert.equal(item.status, 'planned');
  await ctx.db.run('UPDATE feedback SET roadmap_item_id = ? WHERE id IN (?, ?)', [item.i, b, c]);
  await ctx.db.run("UPDATE feedback SET status = 'closed' WHERE id = ?", [c]);
  assert.equal((await s.roadmapData(ctx, null)).next[0].title, 'CSV export');
  sent.length = 0;
  assert.deepEqual(await s.shipRoadmapItem(ctx, item.i, {}, 'admin@example.com'), { linked: 2 });
  assert.deepEqual(sent.map(m => m.to).sort(), ['ana@example.com', 'bob@example.com']);
  assert.match(sent[0].text, /What changed: CSV export: this is now live\./);
  assert.equal((await ctx.db.first('SELECT status FROM feedback WHERE id = ?', [c])).status, 'closed');
});

test('admin: list, detail handoff and issue link, CSV, screenshot headers', async () => {
  const id = (await s.takeReport(ctx, sendReq({ comment: '=cmd\nline 2', page: '/p' }, { file: { name: 'shot', bytes: JPEG } }), await v(ana))).json.id;
  const l = await s.adminList(ctx, { status: 'new' });
  assert.equal(l.rows.length, 1); assert.equal(l.counts.new, 1);
  const d = await s.adminDetail(ctx, id);
  assert.match(d.handoff, /> =cmd\n> line 2/);
  assert.match(d.issueUrl, /^https:\/\/github\.com\/acme\/app\/issues\/new\?title=Feedback\+%231%3A\+%3Dcmd/);
  const c = await s.csv(ctx);
  assert.match(c.body, /"'=cmd\r?\nline 2"/);
  const img = await s.image(ctx, d.report.shot_key);
  assert.equal(img.headers['content-type'], 'image/jpeg');
  assert.match(img.headers['content-security-policy'], /sandbox/);
  assert.match(img.headers['cache-control'], /no-store/);
});

test('review API: auth, list, create on behalf, validation', async () => {
  const req = auth => new Request(`${ORIGIN}/api/feedback/reports`, { headers: auth ? { authorization: auth } : {} });
  assert.equal(s.routineAuth(ctx, req('Bearer secret-token-123')), null);
  assert.equal(s.routineAuth(ctx, req('Bearer nope')).status, 401);
  assert.equal(s.routineAuth({ config: {} }, req('Bearer x')).status, 404);
  const made = await s.routineCreate(ctx, { email: 'Cal@Example.com', comment: 'Asked by phone for SSO', kind: 'idea' });
  assert.equal(made.status, 201);
  const list = (await s.routineList(ctx, 'new')).json;
  assert.equal(list[0].email, 'cal@example.com');
  assert.equal(list[0].agent, 'logged by staff');
  assert.equal(list[0].admin_url, `${ORIGIN}/admin/feedback/${made.json.id}/`);
  assert.equal((await s.routineList(ctx, 'bogus')).status, 422);
  assert.equal((await s.routinePatch(ctx, made.json.id, { status: 'done' })).status, 422);
  assert.equal((await s.routinePatch(ctx, made.json.id, { change_kind: 'big' })).status, 422);
  assert.equal((await s.routinePatch(ctx, made.json.id, { guide_url: 'https://evil.example/x' })).status, 422);
  assert.equal((await s.routinePatch(ctx, made.json.id, {})).status, 422);
  assert.equal((await s.routinePatch(ctx, 999, { status: 'known' })).status, 404);
  assert.equal((await s.routineCreate(ctx, { email: 'nope', comment: 'x' })).status, 422);
});

test('errors: logged by page shape, tracker never gets identity', async () => {
  const tracked = [];
  ctx.config.ERROR_TRACKER_ENABLED = 'true';
  ctx.errors = { track: async e => tracked.push(e) };
  const mk = () => new Request(`${ORIGIN}/feedback/error`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify({ message: 'TypeError: a is null', source: `${ORIGIN}/assets/app.js?v=1`, line: 12, page: '/projects/12/' }) });
  assert.equal((await s.takeError(ctx, mk(), await v(ana))).status, 200);
  await s.takeError(ctx, mk(), await v(ana));
  const row = await ctx.db.first('SELECT * FROM feedback_errors');
  assert.match(row.ref, /^\/projects\/:id\/ TypeError/);
  assert.equal(row.count, 2);
  assert.match(row.message, /seen by ana@example\.com/);
  assert.ok(tracked.every(t => !JSON.stringify(t).includes('ana@')));
});

test('usage counts and retention', async () => {
  const who = await v(ana);
  await s.countView(ctx, who, '/projects/12/');
  await s.countView(ctx, who, '/projects/13/');
  assert.equal((await ctx.db.first("SELECT n FROM feedback_views WHERE path = '/projects/:id/'")).n, 2);
  await ctx.db.run("INSERT INTO feedback_views (day, email, side, path, n) VALUES ('2020-01-01', 'x', 'app', '/', 1)");
  const id = (await s.takeReport(ctx, sendReq({ comment: 'x' }, { file: { name: 'shot', bytes: JPEG } }), who)).json.id;
  await ctx.db.run("UPDATE feedback SET status = 'closed', updated_at = '2020-01-01T00:00:00.000Z' WHERE id = ?", [id]);
  const out = await s.purgeRetention(ctx);
  assert.deepEqual(out, { views: 1, shots: 1 });
  assert.equal(ctx.files.map.size, 0);
  assert.ok((await ctx.db.first('SELECT shots_purged_at FROM feedback WHERE id = ?', [id])).shots_purged_at);
  ctx.config.FEEDBACK_SHOT_RETENTION_DAYS = '0';
  assert.equal((await s.purgeRetention(ctx)).shots, 0);
});
