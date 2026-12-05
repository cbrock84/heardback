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

test('send: stores the picked element and the trail', async () => {
  const el = { selector: '[data-testid="pay"]', tag: 'button', text: 'Pay', box: { x: 5, y: 6, w: 70, h: 30 }, shot_w: 1440, shot_h: 900 };
  const out = await s.takeReport(ctx, sendReq({ comment: 'Pay does nothing', element: JSON.stringify(el), trail: JSON.stringify(['-4s page /cart', '-1s click [data-testid="pay"] "Pay"']) }), await v(ana));
  const d = await s.adminDetail(ctx, out.json.id);
  assert.deepEqual(d.element, el);
  assert.deepEqual(d.trail, ['-4s page /cart', '-1s click [data-testid="pay"] "Pay"']);
  assert.match(d.handoff, /Element they picked: `\[data-testid="pay"\]`/);
  const api = (await s.routineGet(ctx, out.json.id)).json;
  assert.equal(api.element.selector, '[data-testid="pay"]');
  assert.equal(api.trail.length, 2);
});

const post = (path, fields) => { const fd = new FormData(); for (const [k, val] of Object.entries(fields)) fd.set(k, val); return new Request(`${ORIGIN}${path}`, { method: 'POST', body: fd }); };

test('board: columns, priority order, filters and search', async () => {
  const a = await newReport('Export is slow'), b = await newReport('Login loops', { ...ana, email: 'bob@example.com' }), c = await newReport('Dark mode please');
  await s.adminSave(ctx, post(`/admin/feedback/${b}/`, { status: 'known', priority: 'p1', tags: 'Auth, login', assignee: 'Admin@Example.com' }), 'admin@example.com', b);
  await s.adminMove(ctx, post(`/admin/feedback/${c}/move`, { status: 'new', priority: 'p2' }), 'admin@example.com', c);
  const board = await s.adminBoard(ctx);
  assert.deepEqual(board.columns.map(col => col.status), ['new', 'known', 'planned', 'fixed', 'closed']);
  assert.deepEqual(board.columns[0].cards.map(x => x.id), [c, a], 'p2 before no priority');
  assert.deepEqual(board.columns[1].cards[0].tags, ['auth', 'login']);
  assert.equal(board.columns[1].cards[0].assignee, 'admin@example.com');
  assert.deepEqual(board.tags, ['auth', 'login']);
  assert.deepEqual((await s.adminBoard(ctx, { tag: 'auth' })).columns.flatMap(col => col.cards).map(x => x.id), [b]);
  assert.deepEqual((await s.adminBoard(ctx, { assignee: 'me' }, 'admin@example.com')).columns.flatMap(col => col.cards).map(x => x.id), [b]);
  assert.deepEqual((await s.adminBoard(ctx, { assignee: 'none' })).columns.flatMap(col => col.cards).map(x => x.id).sort(), [a, c].sort());
  assert.deepEqual((await s.adminList(ctx, { q: 'EXPORT slow' })).rows.map(x => x.id), [a]);
  assert.deepEqual((await s.adminList(ctx, { q: 'bob@' })).rows.map(x => x.id), [b]);
  assert.deepEqual((await s.adminList(ctx, { q: '100%_' })).rows, [], 'LIKE wildcards are literal');
  assert.deepEqual((await s.adminList(ctx, { priority: 'p1' })).rows.map(x => x.id), [b]);
});

test('board move: fixed without a note goes to the report; with one, the notice goes', async () => {
  const id = await newReport();
  const res = await s.adminMove(ctx, post(`/admin/feedback/${id}/move`, { status: 'fixed', back: '//evil.example' }), 'admin@example.com', id);
  assert.equal(res.redirect, `/admin/feedback/${id}/?e=note`);
  assert.equal((await ctx.db.first('SELECT status FROM feedback WHERE id = ?', [id])).status, 'new');
  await ctx.db.run("UPDATE feedback SET change_note = 'Fixed it' WHERE id = ?", [id]);
  sent.length = 0;
  const ok = await s.adminMove(ctx, post(`/admin/feedback/${id}/move`, { status: 'fixed', back: '//evil.example' }), 'admin@example.com', id);
  assert.equal(ok.redirect, '/admin/feedback/board/', 'open-redirect guard');
  assert.equal(sent.filter(m => m.to === 'ana@example.com').length, 1);
});

test('merge: duplicates hide from the board and hear back with the report that stays', async () => {
  const a = await newReport('Export broken'), b = await newReport('CSV export fails', { ...ana, email: 'bob@example.com' }), c = await newReport('Export?', { ...ana, email: 'cy@example.com' });
  const m1 = await s.adminSave(ctx, post(`/admin/feedback/${b}/`, { action: 'merge', into: String(a) }), 'admin@example.com', b);
  assert.equal(m1.redirect, `/admin/feedback/${a}/?merged=${b}`);
  await s.routinePatch(ctx, c, { duplicate_of: b }); // chain resolves to a
  assert.equal((await ctx.db.first('SELECT duplicate_of FROM feedback WHERE id = ?', [c])).duplicate_of, a);
  assert.equal((await s.adminSave(ctx, post(`/admin/feedback/${a}/`, { action: 'merge', into: String(a) }), 'admin@example.com', a)).redirect, `/admin/feedback/${a}/?e=merge`);
  assert.deepEqual((await s.adminBoard(ctx)).columns[0].cards.map(x => x.id), [a]);
  assert.equal((await s.adminBoard(ctx)).columns[0].cards[0].dupes, 2);
  assert.deepEqual((await s.adminDetail(ctx, a)).duplicates.map(d => d.id), [b, c]);
  assert.equal((await s.routineList(ctx, 'new')).json.length, 1, 'review API skips duplicates');
  sent.length = 0;
  await s.routinePatch(ctx, a, { status: 'fixed', change_note: 'Export works again.', change_kind: 'fix' });
  assert.deepEqual(sent.map(m => m.to).sort(), ['ana@example.com', 'bob@example.com', 'cy@example.com']);
  assert.match(sent.find(m => m.to === 'bob@example.com').subject, new RegExp(`feedback #${b}`));
  assert.equal((await s.sweep(ctx)).notices, 0);
  assert.equal(sent.length, 3, 'once each');
});

test('unmerge and API fields: priority, tags, assignee', async () => {
  const a = await newReport(), b = await newReport('dup');
  await s.routinePatch(ctx, b, { duplicate_of: a });
  await s.adminSave(ctx, post(`/admin/feedback/${b}/`, { action: 'unmerge' }), 'admin@example.com', b);
  assert.equal((await ctx.db.first('SELECT duplicate_of FROM feedback WHERE id = ?', [b])).duplicate_of, null);
  assert.equal((await s.routinePatch(ctx, a, { priority: 'p9' })).status, 422);
  await s.routinePatch(ctx, a, { priority: 'p1', tags: ['Billing', 'billing', 'UI'], assignee: 'Dev@Example.com' });
  const row = (await s.routineGet(ctx, a)).json;
  assert.equal(row.priority, 'p1'); assert.deepEqual(row.tags, ['billing', 'ui']); assert.equal(row.assignee, 'dev@example.com');
  assert.match((await s.csv(ctx)).body, /"p1","billing,ui","dev@example.com"/);
});

test('review links: widget only for admins and people with the link', async () => {
  ctx.config.FEEDBACK_AUDIENCE = 'review'; ctx.config.FEEDBACK_REVIEW_KEY = 'client-review-2026';
  const req = cookie => ({ who: ana, headers: new Headers(cookie ? { cookie } : {}) });
  assert.equal(await s.viewer(ctx, req()), null);
  assert.ok(await s.viewer(ctx, { who: { ...ana, isAdmin: true }, headers: new Headers() }));
  const wrong = await s.startReview(ctx, new Request(`${ORIGIN}/feedback/review?k=nope&back=/x`));
  assert.equal(wrong.redirect, '/x'); assert.equal(wrong.headers, undefined);
  const ok = await s.startReview(ctx, new Request(`${ORIGIN}/feedback/review?k=client-review-2026&back=//evil.example`));
  assert.equal(ok.redirect, '/');
  const cookie = ok.headers['set-cookie'];
  assert.match(cookie, /^fb_review=[0-9a-f]{64}; Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=1209600$/);
  assert.doesNotMatch(cookie, /client-review-2026/);
  assert.ok(await s.viewer(ctx, req(`a=1; ${cookie.split(';')[0]}`)));
  ctx.config.FEEDBACK_REVIEW_KEY = 'rotated';
  assert.equal(await s.viewer(ctx, req(cookie.split(';')[0])), null, 'a new key ends old sessions');
  const end = await s.startReview(ctx, new Request(`${ORIGIN}/feedback/review?end=1`));
  assert.match(end.headers['set-cookie'], /Max-Age=0/);
});

test('page guides: the guide for a page, counts, edits and scope', async () => {
  const form = o => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.append(k, v); return f; };
  assert.equal((await s.guideFor(ctx, '/projects/')).json.guide, null);
  assert.equal((await s.saveGuide(ctx, form({ action: 'save', page: 'projects', title: 'x', steps: 'y' }), 'admin@example.com')).redirect, '/admin/guides/?e=page');
  assert.equal((await s.saveGuide(ctx, form({ action: 'save', page: '/projects/', title: 'Export', steps: '' }), 'admin@example.com')).redirect, '/admin/guides/?e=steps');
  await s.saveGuide(ctx, form({ action: 'save', page: '/projects/*', title: 'Export a list', steps: 'Press **Export**. | #export\nPick a format.', auto_open: '1' }), 'admin@example.com');
  const g = (await s.guideFor(ctx, '/projects/12/?x=1')).json.guide;
  assert.deepEqual(g, { page: '/projects/*', title: 'Export a list', steps: [{ text: 'Press **Export**.', target: '#export' }, { text: 'Pick a format.', target: '' }], auto: true, version: 1 });

  for (const kind of ['auto', 'open', 'show', 'done', 'yes', 'yes', 'no']) assert.equal((await s.guideEvent(ctx, { page: '/projects/*', kind })).status, 200);
  assert.equal((await s.guideEvent(ctx, { page: '/projects/*', kind: 'clicked' })).status, 422);
  assert.equal((await s.guideEvent(ctx, { page: '/other/', kind: 'open' })).status, 404);
  let d = await s.adminGuides(ctx, '/projects/*');
  assert.equal(d.edit.page, '/projects/*');
  assert.deepEqual(d.guides[0].counts, { open: 1, auto: 1, show: 1, done: 1, yes: 2, no: 1 });

  // Same text: same version. Changed steps: the version goes up, so it opens by itself once more. Renames keep the counts.
  await s.saveGuide(ctx, form({ action: 'save', was: '/projects/*', page: '/projects/*', title: 'Export a list', steps: 'Press **Export**. | #export\nPick a format.' }), 'admin@example.com');
  assert.equal((await s.guideFor(ctx, '/projects/')).json.guide.version, 1);
  assert.equal((await s.guideFor(ctx, '/projects/')).json.guide.auto, false);
  await s.saveGuide(ctx, form({ action: 'save', was: '/projects/*', page: '/projects/*', title: 'Export a list.', steps: 'Press **Export**. | #export\nPick a format.' }), 'admin@example.com');
  assert.equal((await s.guideFor(ctx, '/projects/')).json.guide.version, 1, 'a typo fix without "Show it again" keeps the version');
  await s.saveGuide(ctx, form({ action: 'save', was: '/projects/*', page: '/projects/:id/', title: 'Export a list', steps: 'Press **Export**. | Pick Yes or No', again: '1' }), 'admin@example.com');
  assert.equal((await s.guideFor(ctx, '/projects/7/')).json.guide.steps[0].target, '', 'a sentence after " | " stays text');
  assert.equal((await s.guideFor(ctx, '/projects/')).json.guide, null);
  assert.equal((await s.guideFor(ctx, '/projects/7/')).json.guide.version, 2);
  assert.equal((await s.adminGuides(ctx)).guides[0].counts.yes, 2);

  // Another organization's guides are its own.
  const other = { ...ctx, scope: { orgId: 'org2' } };
  assert.equal((await s.guideFor(other, '/projects/7/')).json.guide, null);
  assert.equal((await s.adminGuides(other)).guides.length, 0);

  // Busiest pages without a guide come from usage counts.
  await s.countView(ctx, ana, '/billing/');
  await s.countView(ctx, ana, '/projects/3/');
  assert.deepEqual((await s.adminGuides(ctx)).next.map(n => n.path), ['/billing/']);

  assert.match((await s.saveGuide(ctx, form({ action: 'delete', page: '/projects/:id/' }), 'admin@example.com')).redirect, /e=sure/);
  await s.saveGuide(ctx, form({ action: 'delete', page: '/projects/:id/', sure: '1' }), 'admin@example.com');
  assert.equal((await s.adminGuides(ctx)).guides.length, 0);
  assert.equal((await s.guideEvent(ctx, { page: '/projects/:id/', kind: 'open' })).status, 404);
  assert.equal((await s.guideFor({ ...ctx, config: { ...ctx.config, FEEDBACK_GUIDES_ENABLED: 'false' } }, '/projects/')).json.guide, null);
});

test('guides file: sync replaces file guides, keeps page-written ones, file wins a page, broken steps counted', async () => {
  const form = o => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.append(k, v); return f; };
  await s.saveGuide(ctx, form({ action: 'save', page: '/mine/', title: 'Mine', steps: 'Hand written.' }), 'admin@example.com');
  await s.saveGuide(ctx, form({ action: 'save', page: '/b/', title: 'Old B', steps: 'Old.' }), 'admin@example.com');
  let r = await s.syncGuides(ctx, '## /a/ | A\n1. One | #one\n2. Two | #two\n\n## /b/ | B\n1. New.');
  assert.deepEqual([r.ok, r.added, r.updated, r.removed, r.kept], [true, 1, 1, 0, 0]);
  const b = (await s.guideFor(ctx, '/b/')).json.guide;
  assert.equal(b.title, 'B'); assert.equal(b.version, 2);
  // File guides are read-only on the Guides page.
  assert.match((await s.saveGuide(ctx, form({ action: 'save', was: '/a/', page: '/a/', title: 'X', steps: 'Y' }), 'admin@example.com')).redirect, /e=file/);
  assert.match((await s.saveGuide(ctx, form({ action: 'delete', page: '/a/' }), 'admin@example.com')).redirect, /e=file/);
  // Same file: nothing changes. Shorter file: its old guides go, page-written ones stay.
  r = await s.syncGuides(ctx, '## /a/ | A\n1. One | #one\n2. Two | #two\n\n## /b/ | B\n1. New.');
  assert.deepEqual([r.added, r.updated, r.removed, r.kept], [0, 0, 0, 2]);
  r = await s.syncGuides(ctx, '## /a/ | A\n1. One | #one\n2. Two | #two');
  assert.equal(r.removed, 1);
  assert.deepEqual((await s.adminGuides(ctx)).guides.map(g => [g.page, g.source]), [['/a/', 'file'], ['/mine/', 'admin']]);
  assert.equal((await s.syncGuides(ctx, '{ bad json')).ok, false);
  assert.equal((await s.guideFor(ctx, '/mine/')).json.guide.title, 'Mine');

  // Exact lookup, for a docs page.
  await s.syncGuides(ctx, '## /a/ | A\n1. One | #one\n2. Two | #two\n## /settings/* | S\n1. Open it.');
  assert.equal((await s.guideFor(ctx, '/settings/*', { exact: true })).json.guide.title, 'S');
  assert.equal((await s.guideFor(ctx, '/settings/x/', { exact: true })).json.guide, null);

  // Show me misses, per step.
  for (let i = 0; i < 3; i++) assert.equal((await s.guideEvent(ctx, { page: '/a/', kind: 'miss2' })).count, i + 1);
  assert.deepEqual((await s.adminGuides(ctx)).guides.find(g => g.page === '/a/').broken, [{ step: 2, n: 3 }]);

  // pullGuides: https only, and the fetched text goes through the same sync.
  assert.equal((await s.pullGuides(ctx, 'http://docs.example.com/g.md')).ok, false);
  const real = globalThis.fetch;
  globalThis.fetch = async () => new Response('## /c/ | C\n1. See.');
  try { assert.equal((await s.pullGuides(ctx, 'https://docs.example.com/g.md')).added, 1); } finally { globalThis.fetch = real; }
});

test('guide reports: a No from a guide is pinned to it, and Tell them it\'s fixed closes and notifies', async () => {
  const form = o => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.append(k, v); return f; };
  await s.saveGuide(ctx, form({ action: 'save', page: '/pin/', title: 'Pin guide', steps: 'Press **Go**. | @go' }), 'admin@example.com');
  const who = await v(ana);
  const out = await s.takeReport(ctx, sendReq({ kind: 'question', comment: 'Pin guide, step 1: where is Go?', page: '/pin/', guide: '/pin/', guide_step: '1' }), who);
  const loose = await s.takeReport(ctx, sendReq({ kind: 'question', comment: 'Not a guide', page: '/pin/', guide: '/nope/' }), who);
  const r = await ctx.db.first('SELECT tags FROM feedback WHERE id = ?', [out.json.id]);
  assert.equal(r.tags, 'guide');
  assert.equal((await ctx.db.first('SELECT tags FROM feedback WHERE id = ?', [loose.json.id])).tags, null);
  const g = (await s.adminGuides(ctx)).guides.find(x => x.page === '/pin/');
  assert.deepEqual(g.reports.map(x => [x.id, x.step]), [[out.json.id, 1]]);
  const told = await s.saveGuide(ctx, form({ action: 'tell', page: '/pin/' }), 'admin@example.com');
  assert.match(told.redirect, /told=1/);
  const after = await ctx.db.first('SELECT status, change_note, change_link FROM feedback WHERE id = ?', [out.json.id]);
  assert.equal(after.status, 'fixed');
  assert.match(after.change_note, /Pin guide/);
  assert.equal(after.change_link, '/pin/');
  assert.equal((await s.adminGuides(ctx)).guides.find(x => x.page === '/pin/').reports.length, 0);
});
