// feedback-server.js: framework-neutral reference implementation. Port it to the host's
// language and framework; keep the behavior, limits and wording.
//
// ctx = { db, files, auth, email, errors?, config, background? }
//   db.all(sql, params) -> rows        db.first(sql, params) -> row | null
//   db.run(sql, params) -> { changes } db.insert(sql, params) -> new id
//   files.put(key, bytes, type)        files.get(key) -> { body, contentType } | null    files.delete(key)
//   auth.viewer(request) -> { email, userId?, name?, orgId?, isAdmin, impersonating? } | null
//   email.send({ to, subject, html, text }) -> true when accepted
//   errors.note({ source, ref, message })   optional internal error log
//   errors.track({ name, message, where })  optional third-party tracker (never identity)
//   background(promise)                     optional: run after the response (waitUntil)
// SQL uses "?" placeholders and ISO-8601 UTC text timestamps computed here, so it runs
// unchanged on SQLite, Postgres (adapter converts ? to $n) and MySQL.
//
// Handlers return { status, json } | { status, redirect } | { status, body, headers } | page data.

import {
  KINDS, KIND_SHORT, STATES, BUCKETS, PRIORITIES, LIMITS, isKind, isStatus, isPriority, esc, str, cleanPage, viewShape, cleanChangeLink,
  safeBack, cleanGuideUrl, cleanSteps, pageLabelFromPath, cleanErrors, cleanElement, cleanTrail, cleanTags, sniffImage, EXT, snippet, csv as toCsv,
  handoffText, issueUrl, firstName, timingSafeEqual, pageUrl, GUIDE_EVENTS, isGuideEvent, cleanGuidePage, cleanGuideSteps, pickGuide, parseGuideFile,
} from './feedback-core.js';

export const SHOWN = 'shown in the app';
const iso = (ms = Date.now()) => new Date(ms).toISOString();
const daysAgo = d => iso(Date.now() - d * 864e5);
const today = () => iso().slice(0, 10);
const on = (ctx, k) => ctx.config[k] === true || ctx.config[k] === 'true' || ctx.config[k] === '1';
const list = v => String(v || '').split(',').map(s => s.trim()).filter(Boolean);
const num = (ctx, k, d) => (ctx.config[k] === undefined || ctx.config[k] === '' ? d : Number(ctx.config[k]));
const later = (ctx, p) => (ctx.background ? ctx.background(p.catch(() => {})) : p.catch(() => {}));
const appName = ctx => ctx.config.APP_NAME || 'the app';
const isFile = f => f && typeof f === 'object' && typeof f.arrayBuffer === 'function' && f.size > 0;

export const feedbackOn = ctx => on(ctx, 'FEEDBACK_ENABLED');
export const noticesOn = ctx => feedbackOn(ctx) && on(ctx, 'FEEDBACK_FIXED_NOTICES_ENABLED');
const base = (ctx, side) => (side === 'staff' && ctx.config.STAFF_BASE ? ctx.config.STAFF_BASE : ctx.config.FEEDBACK_BASE || '/feedback');

// ---- Who sees the kit ----

/** { email, userId, name, side, orgId, isAdmin } or null. Null when off, signed out, outside the audience, or viewing as someone else. */
export async function viewer(ctx, request) {
  if (!feedbackOn(ctx)) return null;
  const v = await ctx.auth.viewer(request).catch(() => null);
  if (!v?.email || v.impersonating) return null;
  const email = String(v.email).trim().toLowerCase();
  const mode = ctx.config.FEEDBACK_AUDIENCE || 'all';
  if (mode === 'admins' && !v.isAdmin) return null;
  if (mode === 'review' && !v.isAdmin && !await inReview(ctx, request)) return null;
  if (mode === 'allowlist' && !v.isAdmin) {
    const inDomain = list(ctx.config.FEEDBACK_DOMAINS).map(s => s.toLowerCase()).includes(email.split('@')[1]);
    const inOrg = on(ctx, 'FEEDBACK_ORGS_ENABLED') && v.orgId && await ctx.db.first('SELECT 1 AS y FROM feedback_orgs WHERE org_id = ?', [String(v.orgId)]);
    if (!inDomain && !inOrg) return null;
  }
  return { ...v, email, side: v.side || 'app' };
}

// ---- Review links (FEEDBACK_AUDIENCE=review) ----
// The widget shows only to admins and to people who opened the review link
// <base>/review?k=<FEEDBACK_REVIEW_KEY>. The cookie holds a hash of the key, never the key, so
// changing the key ends every review session at once.

const REVIEW_COOKIE = 'fb_review';
async function reviewHash(key) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`heardback-review:${key}`));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
}
const cookieOf = (request, name) => {
  for (const part of String(request?.headers?.get?.('cookie') || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return '';
};
async function inReview(ctx, request) {
  const key = ctx.config.FEEDBACK_REVIEW_KEY, got = cookieOf(request, REVIEW_COOKIE);
  return !!key && !!got && timingSafeEqual(got, await reviewHash(key));
}

/** GET <base>/review?k=<key>&back=<path>: start (or with end=1, stop) a review session. A wrong key changes nothing. */
export async function startReview(ctx, request) {
  const u = new URL(request.url), key = ctx.config.FEEDBACK_REVIEW_KEY;
  const back = safeBack(u.searchParams.get('back'));
  const days = num(ctx, 'FEEDBACK_REVIEW_DAYS', LIMITS.REVIEW_DAYS);
  const attrs = 'Path=/; HttpOnly; Secure; SameSite=Lax';
  if (u.searchParams.get('end') === '1') return { status: 303, redirect: back, headers: { 'set-cookie': `${REVIEW_COOKIE}=; ${attrs}; Max-Age=0` } };
  if (!key || !timingSafeEqual(String(u.searchParams.get('k') || ''), key)) return { status: 303, redirect: back };
  return { status: 303, redirect: back, headers: { 'set-cookie': `${REVIEW_COOKIE}=${await reviewHash(key)}; ${attrs}; Max-Age=${Math.round(days * 86400)}` } };
}

/** Same-origin check for every reporter POST. Frameworks with their own CSRF protection may replace it. */
export function sameOrigin(request) {
  const origin = request.headers.get('origin');
  try { return !!origin && origin === new URL(request.url).origin; } catch { return false; }
}

// ---- Per full page ----

export async function stripData(ctx, v, currentUrl) {
  const fixed = noticesOn(ctx) ? await ctx.db.all(
    "SELECT id FROM feedback WHERE email = ? AND status = 'fixed' AND notified_at IS NOT NULL AND seen_at IS NULL ORDER BY id LIMIT 20", [v.email]) : [];
  const hidden = !!await ctx.db.first('SELECT 1 AS y FROM feedback_strip_hidden WHERE email = ? AND hidden_until > ?', [v.email, iso()]);
  const u = new URL(currentUrl);
  return { showStrip: !['false', '0', false].includes(ctx.config.FEEDBACK_STRIP_ENABLED) && !hidden, fixedIds: fixed.map(r => r.id), back: cleanPage(u.pathname + u.search) };
}

export async function countView(ctx, v, path) {
  await ctx.db.run(`INSERT INTO feedback_views (day, email, side, path, n) VALUES (?, ?, ?, ?, 1)
    ON CONFLICT (day, email, path) DO UPDATE SET n = feedback_views.n + 1`, [today(), v.email, viewShape(path).startsWith('/admin') ? 'staff' : v.side, viewShape(path)]);
}

// ---- POST <base>/send ----

/** opts.crossOrigin: the caller already checked the request's origin (the embed's allowlist). opts.site: that origin, kept with the page. */
export async function takeReport(ctx, request, v, opts = {}) {
  if (!opts.crossOrigin && !sameOrigin(request)) return { status: 403, json: { ok: false, error: 'That didn’t come through. Try again.' } };
  let f;
  try { f = await request.formData(); } catch { return { status: 400, json: { ok: false, error: 'That didn’t come through. Try again.' } }; }
  const comment = str(f.get('comment'), LIMITS.COMMENT);
  if (!comment) return { status: 422, json: { ok: false, error: 'Write a few words about it first.' } };
  const kind = isKind(f.get('kind')) ? f.get('kind') : 'problem';
  const path = cleanPage(f.get('page')), page = opts.site ? `${opts.site}${path}`.slice(0, LIMITS.PAGE) : path;
  // Their own image wins over the screenshot; an unticked screenshot is never sent by the client.
  const own = f.get('image'), shot = f.get('shot');
  const file = isFile(own) ? own : isFile(shot) ? shot : null;
  let bytes = null, type = null;
  if (file) {
    if (file.size > LIMITS.SHOT_BYTES) return { status: 422, json: { ok: false, error: 'The image must be a PNG, JPEG or WebP under 5 MB.' } };
    bytes = new Uint8Array(await file.arrayBuffer());
    type = sniffImage(bytes);
    if (!type) return { status: 422, json: { ok: false, error: 'The image must be a PNG, JPEG or WebP under 5 MB.' } };
  }
  const errs = cleanErrors(f.get('errors'));
  const el = cleanElement(f.get('element')), trail = cleanTrail(f.get('trail'));
  const agent = str(f.get('agent'), 300) || str(request.headers.get('user-agent'), 300) || null;
  const id = await ctx.db.insert(`INSERT INTO feedback (created_at, email, user_id, side, org_id, kind, page, comment, viewport, agent, errors, element, trail)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [iso(), v.email, v.userId ?? null, path.startsWith('/admin') && !opts.site ? 'staff' : v.side || 'app',
    v.orgId ?? null, kind, page, comment, str(f.get('viewport'), 40) || null, agent, errs.length ? JSON.stringify(errs) : null,
    el ? JSON.stringify(el) : null, trail.length ? JSON.stringify(trail) : null]);
  let note = '';
  if (bytes) {
    // Keys carry the org, so deleting a workspace can purge its screenshots by prefix.
    const key = `feedback/${v.orgId ?? 'none'}/${id}-shot.${EXT[type]}`;
    try {
      await ctx.files.put(key, bytes, type);
      await ctx.db.run('UPDATE feedback SET shot_key = ? WHERE id = ?', [key, id]);
    } catch { note = ' The image could not be saved.'; }
  }
  // Sent from a guide (a No vote or "This step is wrong"): pinned to that guide, so it can be told when the guide is fixed.
  const gp = cleanGuidePage(f.get('guide'));
  if (gp && guidesOn(ctx) && await ctx.db.first('SELECT 1 AS y FROM feedback_guides WHERE scope = ? AND page = ?', [guideScope(ctx), gp])) {
    const n = Number(f.get('guide_step'));
    await ctx.db.run('INSERT INTO feedback_guide_reports (feedback_id, scope, page, step) VALUES (?, ?, ?, ?)', [id, guideScope(ctx), gp, n >= 1 && n <= LIMITS.GUIDE_STEPS ? Math.floor(n) : null]);
    await ctx.db.run("UPDATE feedback SET tags = 'guide' WHERE id = ? AND tags IS NULL", [id]);
  }
  later(ctx, alertAdmins(ctx, id));
  return { status: 200, json: { ok: true, id, message: `Thanks. Your feedback is #${id}.${note}` } };
}

// ---- POST <base>/error ----

const errorBudget = new Map(); // email -> { minute, n }: at most 10 per person per minute on top of the client's 3 per page
export async function takeError(ctx, request, v, opts = {}) {
  if (!opts.crossOrigin && !sameOrigin(request)) return { status: 403, json: { ok: false } };
  let e;
  try { e = await request.json(); } catch { return { status: 400, json: { ok: false } }; }
  const message = str(e?.message, 300);
  if (!message) return { status: 422, json: { ok: false } };
  const minute = Math.floor(Date.now() / 6e4), b = errorBudget.get(v.email);
  if (b?.minute === minute && b.n >= 10) return { status: 200, json: { ok: true } };
  errorBudget.set(v.email, { minute, n: b?.minute === minute ? b.n + 1 : 1 });
  const source = str(e.source, 200).replace(/^https?:\/\/[^/]+/, '').split('?')[0];
  const where = [source, e.line ? `line ${Number(e.line) || 0}` : ''].filter(Boolean).join(' ');
  const page = viewShape(e.page);
  const ref = `${page} ${message}`.slice(0, 200);
  const text = `${message}${where ? ` (${where})` : ''} on ${page}, seen by ${v.email}`;
  if (ctx.errors?.note) await ctx.errors.note({ source: 'browser error', ref, message: text });
  else await ctx.db.run(`INSERT INTO feedback_errors (ref, message, count, first_seen, last_seen) VALUES (?, ?, 1, ?, ?)
    ON CONFLICT (ref) DO UPDATE SET count = feedback_errors.count + 1, message = excluded.message, last_seen = excluded.last_seen, resolved_at = NULL`, [ref, text, iso(), iso()]);
  // Third-party tracker: message, script and page shape only, never who.
  if (on(ctx, 'ERROR_TRACKER_ENABLED') && ctx.errors?.track) await ctx.errors.track({ name: 'BrowserError', message: `${message}${where ? ` (${where})` : ''}`, where: page });
  return { status: 200, json: { ok: true } };
}

// ---- POST <base>/hide ----

export async function hideStrip(ctx, request, v) {
  if (!sameOrigin(request)) return { status: 403, json: { ok: false } };
  const f = await request.formData();
  if (f.get('what') === 'fixed') await ctx.db.run("UPDATE feedback SET seen_at = ? WHERE email = ? AND status = 'fixed' AND notified_at IS NOT NULL AND seen_at IS NULL", [iso(), v.email]);
  else await ctx.db.run(`INSERT INTO feedback_strip_hidden (email, hidden_until) VALUES (?, ?)
    ON CONFLICT (email) DO UPDATE SET hidden_until = excluded.hidden_until`, [v.email, iso(Date.now() + LIMITS.HIDE_DAYS * 864e5)]);
  return { status: 303, redirect: safeBack(f.get('back')) };
}

// ---- Reporter pages ----

export async function knownData(ctx) {
  const rows = await ctx.db.all(`SELECT id, status, title, comment, page FROM feedback
    WHERE status IN ('known', 'planned') OR (status = 'fixed' AND updated_at > ?) ORDER BY id DESC LIMIT 200`, [daysAgo(LIMITS.FIXED_LISTED_DAYS)]);
  const line = r => ({ id: r.id, text: r.title || snippet(r.comment, 140), page: String(r.page || '').split('?')[0] });
  return { known: rows.filter(r => r.status !== 'fixed').map(line), fixed: rows.filter(r => r.status === 'fixed').map(line) };
}

export async function roadmapData(ctx, v) {
  const rows = await ctx.db.all(`SELECT id, title, description, bucket, audience, area, shipped_at FROM roadmap_items
    WHERE bucket != 'shipped' OR shipped_at > ? ORDER BY sort, id DESC`, [daysAgo(30)]);
  const mine = rows.filter(r => r.audience === 'all' || v?.isAdmin);
  return Object.fromEntries(Object.keys(BUCKETS).map(b => [b, mine.filter(r => r.bucket === b)]));
}

export const mineList = (ctx, v) => ctx.db.all('SELECT id, status, page, comment, created_at FROM feedback WHERE email = ? ORDER BY id DESC LIMIT 200', [v.email]);

/** One report for its reporter: page data, image bytes (part 'shot' | 'after'), or null (render 404, never 403). */
export async function mineOne(ctx, v, id, part = '') {
  const r = await ctx.db.first('SELECT * FROM feedback WHERE id = ? AND email = ?', [Number(id), v.email]);
  if (!r) return null;
  if (part) return image(ctx, part === 'shot' ? r.shot_key : r.after_shot_key);
  if (r.status === 'fixed' && r.notified_at && !r.seen_at) await ctx.db.run('UPDATE feedback SET seen_at = ? WHERE id = ?', [iso(), r.id]);
  return {
    report: r,
    thanks: r.status === 'fixed' ? `Thank you for your feedback and your attention to detail. Please keep it coming: anything you notice, big or small, helps us make ${appName(ctx)} better.` : '',
    seeIt: r.change_link || r.page,
    steps: parseSteps(r.change_steps),
    shots: [r.shot_key && ['What you saw', 'shot'], r.after_shot_key && ['Now', 'after']].filter(Boolean),
  };
}

/** Image response with the safe headers. Stored types other than the three images are served as bytes, never rendered. */
export async function image(ctx, key) {
  const obj = key ? await ctx.files.get(key).catch(() => null) : null;
  if (!obj) return { status: 404, body: 'No screenshot.', headers: { 'content-type': 'text/plain; charset=utf-8' } };
  const type = EXT[obj.contentType] ? obj.contentType : 'application/octet-stream';
  return { status: 200, body: obj.body, headers: { 'content-type': type, 'content-security-policy': "sandbox; default-src 'none'", 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' } };
}

const parseSteps = raw => { try { return cleanSteps(JSON.parse(raw || '[]')); } catch { return cleanSteps(raw); } };

// ---- New-report alert to admins ----

/**
 * One email per new report to FEEDBACK_ALERT_EMAILS. Claimed first (alerted_at), so two workers
 * never both send; released when no address accepted it, so the sweep tries again.
 */
export async function alertAdmins(ctx, id) {
  const to = list(ctx.config.FEEDBACK_ALERT_EMAILS);
  if (!to.length || !feedbackOn(ctx)) return false;
  const claimed = await ctx.db.run('UPDATE feedback SET alerted_at = ? WHERE id = ? AND alerted_at IS NULL', [iso(), id]);
  if (!claimed.changes) return false;
  const r = await ctx.db.first('SELECT * FROM feedback WHERE id = ?', [id]);
  let sent = 0;
  for (const addr of to) if (await ctx.email.send({ ...newReportEmail(ctx, r), to: addr }).catch(() => false)) sent++;
  if (!sent) await ctx.db.run('UPDATE feedback SET alerted_at = NULL WHERE id = ?', [id]);
  return sent > 0;
}

// ---- Closure notices ----

const DUE = "status = 'fixed' AND change_note IS NOT NULL AND change_note != '' AND notified_at IS NULL";

/**
 * The closure notice. Due when fixed, with a What changed note, never noticed. The claim is one
 * UPDATE guarded by the due condition, so the in-app line shows from that moment and the email
 * goes once, ever, even when the triage page, the API and the cron race.
 */
export async function notifyFixed(ctx, id) {
  if (!noticesOn(ctx)) return 'off';
  const claimed = await ctx.db.run(`UPDATE feedback SET notified_at = ?, notice_result = ? WHERE id = ? AND ${DUE}`, [iso(), SHOWN, id]);
  if (!claimed.changes) return 'nothing due';
  const r = await ctx.db.first('SELECT * FROM feedback WHERE id = ?', [id]);
  await fanOut(ctx, r);
  if (!on(ctx, 'FEEDBACK_EMAIL_ENABLED')) return SHOWN;
  return emailNotice(ctx, r);
}

/**
 * Merged duplicates hear back with the report they were merged into: each open duplicate takes
 * its What changed fields and gets its own notice (claimed the same way, so once each).
 */
async function fanOut(ctx, r) {
  const dups = await ctx.db.all("SELECT id FROM feedback WHERE duplicate_of = ? AND status != 'closed' AND notified_at IS NULL", [r.id]);
  for (const d of dups) {
    await ctx.db.run(`UPDATE feedback SET status = 'fixed', change_note = ?, change_link = ?, change_kind = ?, change_steps = ?, guide_url = ?, guide_title = ?,
      updated_by = ?, updated_at = ? WHERE id = ?`, [r.change_note, r.change_link, r.change_kind, r.change_steps, r.guide_url, r.guide_title, r.updated_by, iso(), d.id]);
    await notifyFixed(ctx, d.id);
  }
}

async function emailNotice(ctx, r) {
  const ok = await ctx.email.send(await fixedEmail(ctx, r)).catch(() => false);
  const result = ok ? 'emailed' : 'email failed';
  await ctx.db.run('UPDATE feedback SET notice_result = ? WHERE id = ?', [result, r.id]);
  return result;
}

/** Cron, hourly or more often: due notices nobody sent, failed notice emails from the last day, alerts that never went. */
export async function sweep(ctx) {
  if (!feedbackOn(ctx)) return { skipped: 'off' };
  let notices = 0, retried = 0, alerts = 0;
  if (noticesOn(ctx)) {
    for (const r of await ctx.db.all(`SELECT id FROM feedback WHERE ${DUE} ORDER BY id LIMIT ?`, [LIMITS.NOTICES_PER_TICK])) {
      if (await notifyFixed(ctx, r.id) !== 'nothing due') notices++;
    }
    if (on(ctx, 'FEEDBACK_EMAIL_ENABLED')) {
      for (const r of await ctx.db.all("SELECT * FROM feedback WHERE status = 'fixed' AND notice_result = 'email failed' AND notified_at > ? ORDER BY id LIMIT ?", [daysAgo(1), LIMITS.NOTICES_PER_TICK])) {
        if (await emailNotice(ctx, r) === 'emailed') retried++;
      }
    }
  }
  const before = iso(Date.now() - LIMITS.ALERT_DELAY_MINUTES * 6e4);
  for (const r of await ctx.db.all('SELECT id FROM feedback WHERE alerted_at IS NULL AND created_at < ? AND created_at > ? ORDER BY id LIMIT 20', [before, daysAgo(2)])) {
    if (await alertAdmins(ctx, r.id)) alerts++;
  }
  return { notices, retried, alerts };
}

// ---- Retention (daily) ----

/** Page counts older than 90 days; screenshots of reports fixed or closed longer ago than FEEDBACK_SHOT_RETENTION_DAYS (0 keeps them). */
export async function purgeRetention(ctx) {
  if (!feedbackOn(ctx)) return { skipped: 'off' };
  const views = await ctx.db.run('DELETE FROM feedback_views WHERE day < ?', [daysAgo(LIMITS.VIEW_DAYS).slice(0, 10)]);
  await ctx.db.run('DELETE FROM feedback_guide_events WHERE day < ?', [daysAgo(LIMITS.GUIDE_EVENT_DAYS).slice(0, 10)]).catch(() => {}); // before the 2.2 upgrade: no table yet
  const keepDays = num(ctx, 'FEEDBACK_SHOT_RETENTION_DAYS', LIMITS.SHOT_RETENTION_DAYS);
  let shots = 0;
  if (keepDays > 0) {
    const due = await ctx.db.all(`SELECT id, shot_key, after_shot_key FROM feedback WHERE status IN ('fixed', 'closed') AND updated_at < ?
      AND shots_purged_at IS NULL AND (shot_key IS NOT NULL OR after_shot_key IS NOT NULL) ORDER BY id LIMIT 100`, [daysAgo(keepDays)]);
    for (const r of due) {
      let failed = 0;
      for (const k of [r.shot_key, r.after_shot_key]) if (k) await ctx.files.delete(k).catch(() => { failed++; });
      if (failed) continue; // left unmarked: the next run tries again
      await ctx.db.run('UPDATE feedback SET shot_key = NULL, after_shot_key = NULL, shots_purged_at = ? WHERE id = ?', [iso(), r.id]);
      shots++;
    }
  }
  return { views: views.changes || 0, shots };
}

// ---- Admin ----

/**
 * Filters shared by the list and the board: status, kind, priority, tag, assignee ("me" or an
 * email, "none" for unassigned), q (words in the comment, title, page or reporter email), and
 * dupes=1 to include merged duplicates (hidden by default).
 */
function filterSql(ctx, f = {}, adminEmail = '') {
  const where = [], args = [];
  if (isStatus(f.status)) { where.push('status = ?'); args.push(f.status); }
  if (isKind(f.kind)) { where.push('kind = ?'); args.push(f.kind); }
  if (isPriority(f.priority)) { where.push('priority = ?'); args.push(f.priority); }
  const tag = cleanTags(f.tag)[0];
  if (tag) { where.push("(',' || COALESCE(tags, '') || ',') LIKE ?"); args.push(`%,${tag},%`); }
  const who = String(f.assignee || '').trim().toLowerCase();
  if (who === 'none') where.push('assignee IS NULL');
  else if (who) { where.push('assignee = ?'); args.push(who === 'me' ? String(adminEmail).toLowerCase() : who); }
  if (ctx.scope?.orgId != null) { where.push('org_id = ?'); args.push(String(ctx.scope.orgId)); } // optional: one tenant's reports only
  if (!['1', 'true', true].includes(f.dupes)) where.push('duplicate_of IS NULL');
  for (const word of String(f.q || '').slice(0, LIMITS.SEARCH).toLowerCase().split(/\s+/).filter(Boolean).slice(0, 5)) {
    const like = `%${word.replace(/[\\%_]/g, c => `\\${c}`)}%`;
    where.push("(LOWER(comment) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(title, '')) LIKE ? ESCAPE '\\' OR LOWER(page) LIKE ? ESCAPE '\\' OR email LIKE ? ESCAPE '\\')");
    args.push(like, like, like, like);
  }
  return { sql: where.length ? ` WHERE ${where.join(' AND ')}` : '', args };
}
const inScope = ctx => (ctx.scope?.orgId != null ? ' AND org_id = ?' : '');
const scopeArgs = ctx => (ctx.scope?.orgId != null ? [String(ctx.scope.orgId)] : []);
const CARD_COLS = 'id, created_at, email, side, kind, status, page, comment, title, shot_key, priority, tags, assignee, duplicate_of, roadmap_item_id';
const card = r => ({ ...r, tags: cleanTags(r.tags), dupes: Number(r.dupes || 0) });
const DUPES = '(SELECT COUNT(*) FROM feedback d WHERE d.duplicate_of = feedback.id) AS dupes';
const PRIO = "CASE priority WHEN 'p1' THEN 1 WHEN 'p2' THEN 2 WHEN 'p3' THEN 3 ELSE 4 END";

export async function adminList(ctx, filters = {}, adminEmail = '') {
  const { sql, args } = filterSql(ctx, filters, adminEmail);
  const since = daysAgo(30).slice(0, 10);
  const [rows, counts, testers, pages] = await Promise.all([
    ctx.db.all(`SELECT ${CARD_COLS}, ${DUPES} FROM feedback${sql} ORDER BY id DESC LIMIT 300`, args),
    ctx.db.all(`SELECT status, COUNT(*) AS n FROM feedback WHERE duplicate_of IS NULL${inScope(ctx)} GROUP BY status`, scopeArgs(ctx)),
    ctx.db.all(`SELECT v.email, COUNT(DISTINCT v.day) AS days, SUM(v.n) AS views, MAX(v.day) AS last_day,
      (SELECT COUNT(*) FROM feedback f WHERE f.email = v.email) AS reports
      FROM feedback_views v WHERE v.day >= ? GROUP BY v.email ORDER BY last_day DESC, views DESC LIMIT 200`, [since]),
    ctx.db.all('SELECT path, SUM(n) AS views, COUNT(DISTINCT email) AS people FROM feedback_views WHERE day >= ? GROUP BY path ORDER BY views DESC LIMIT 25', [since]),
  ]);
  return {
    rows: rows.map(card), counts: Object.fromEntries(counts.map(c => [c.status, Number(c.n)])), testers, pages,
    status: isStatus(filters.status) ? filters.status : '', kind: isKind(filters.kind) ? filters.kind : '', filters: boardFilters(filters),
  };
}
const boardFilters = f => ({ q: str(f.q, LIMITS.SEARCH), kind: isKind(f.kind) ? f.kind : '', priority: isPriority(f.priority) ? f.priority : '', tag: cleanTags(f.tag)[0] || '', assignee: str(f.assignee, 320).toLowerCase() });

/**
 * The board: one column per state, priority first then newest. Fixed shows the last 14 days and
 * Closed the last 7, so the board stays short; the list view has everything.
 */
export async function adminBoard(ctx, filters = {}, adminEmail = '') {
  const { sql, args } = filterSql(ctx, { ...filters, status: '' }, adminEmail);
  const recent = `(status NOT IN ('fixed', 'closed') OR (status = 'fixed' AND updated_at > ?) OR (status = 'closed' AND updated_at > ?))`;
  const rows = await ctx.db.all(`SELECT ${CARD_COLS}, ${DUPES} FROM feedback${sql ? `${sql} AND ` : ' WHERE '}${recent} ORDER BY ${PRIO}, id DESC LIMIT 500`,
    [...args, daysAgo(LIMITS.FIXED_LISTED_DAYS), daysAgo(7)]);
  const [assignees, tags] = await Promise.all([
    ctx.db.all(`SELECT DISTINCT assignee FROM feedback WHERE assignee IS NOT NULL${inScope(ctx)} ORDER BY assignee LIMIT 50`, scopeArgs(ctx)),
    ctx.db.all(`SELECT tags FROM feedback WHERE tags IS NOT NULL AND tags != ''${inScope(ctx)} ORDER BY id DESC LIMIT 500`, scopeArgs(ctx)),
  ]);
  const columns = Object.keys(STATES).map(st => ({ status: st, label: STATES[st], cards: rows.filter(r => r.status === st).map(card) }));
  return {
    columns, filters: boardFilters(filters), priorities: PRIORITIES,
    assignees: assignees.map(a => a.assignee), tags: [...new Set(tags.flatMap(t => cleanTags(t.tags)))].sort().slice(0, 50),
  };
}

/**
 * POST /admin/feedback/<id>/move: the board's quick change (status, priority, assignee). Moving
 * to Fixed without a What changed note goes to the report instead, where the note is written.
 */
export async function adminMove(ctx, request, adminEmail, id) {
  const r = await ctx.db.first('SELECT * FROM feedback WHERE id = ?', [Number(id)]);
  if (!r) return null;
  const f = await request.formData();
  const back = safeBack(f.get('back'), '/admin/feedback/board/');
  const status = isStatus(f.get('status')) ? f.get('status') : r.status;
  if (status === 'fixed' && r.status !== 'fixed' && !r.change_note) return { status: 303, redirect: `/admin/feedback/${r.id}/?e=note` };
  const prio = f.has('priority') ? (isPriority(f.get('priority')) ? f.get('priority') : null) : r.priority;
  const who = f.has('assignee') ? (f.get('assignee') === 'me' ? String(adminEmail).toLowerCase() : str(f.get('assignee'), 320).toLowerCase() || null) : r.assignee;
  await ctx.db.run('UPDATE feedback SET status = ?, priority = ?, assignee = ?, updated_by = ?, updated_at = ? WHERE id = ?', [status, prio, who, adminEmail, iso(), r.id]);
  if (status === 'fixed') await notifyFixed(ctx, r.id);
  return { status: 303, redirect: back };
}

/**
 * Merge a report into another (the one that stays). Chains resolve to the report that stays, a
 * report never merges into itself, and anything merged into the duplicate moves along with it.
 * Returns the id it was merged into, or 0.
 */
export async function mergeReport(ctx, id, intoId, adminEmail) {
  let target = await ctx.db.first('SELECT id, duplicate_of FROM feedback WHERE id = ?', [Number(intoId)]);
  for (let i = 0; target?.duplicate_of && i < 10; i++) target = await ctx.db.first('SELECT id, duplicate_of FROM feedback WHERE id = ?', [target.duplicate_of]);
  if (!target || target.id === Number(id)) return 0;
  await ctx.db.run('UPDATE feedback SET duplicate_of = ?, updated_by = ?, updated_at = ? WHERE id = ? OR duplicate_of = ?', [target.id, adminEmail, iso(), Number(id), Number(id)]);
  return target.id;
}
export async function unmergeReport(ctx, id, adminEmail) {
  return (await ctx.db.run('UPDATE feedback SET duplicate_of = NULL, updated_by = ?, updated_at = ? WHERE id = ?', [adminEmail, iso(), Number(id)])).changes > 0;
}

const tracker = ctx => ({ provider: ctx.config.ISSUE_PROVIDER || 'github', repo: ctx.config.ISSUE_REPO || '', template: ctx.config.ISSUE_URL_TEMPLATE || '', host: ctx.config.ISSUE_HOST || '' });

export async function adminDetail(ctx, id) {
  const r = await ctx.db.first('SELECT * FROM feedback WHERE id = ?', [Number(id)]);
  if (!r) return null;
  const handoff = handoffText(r, { origin: ctx.config.APP_ORIGIN || '', repo: ctx.config.ISSUE_REPO || '' });
  const roadmapItems = await ctx.db.all("SELECT id, title, bucket FROM roadmap_items WHERE bucket != 'shipped' ORDER BY id DESC LIMIT 200", []);
  const [duplicates, primary] = await Promise.all([
    ctx.db.all('SELECT id, email, comment, created_at FROM feedback WHERE duplicate_of = ? ORDER BY id', [r.id]),
    r.duplicate_of ? ctx.db.first('SELECT id, title, comment, status FROM feedback WHERE id = ?', [r.duplicate_of]) : null,
  ]);
  return {
    report: r, errors: cleanErrors(r.errors), element: cleanElement(r.element), trail: cleanTrail(r.trail), tags: cleanTags(r.tags),
    priorities: PRIORITIES, duplicates, primary, steps: parseSteps(r.change_steps), handoff, issueUrl: issueUrl(tracker(ctx), r, handoff), roadmapItems, noticesOn: noticesOn(ctx),
  };
}

/** POST /admin/feedback/<id>/: the triage form. Fixed with a What changed note sends the notice once. */
export async function adminSave(ctx, request, adminEmail, id) {
  const r = await ctx.db.first('SELECT * FROM feedback WHERE id = ?', [Number(id)]);
  if (!r) return null;
  const f = await request.formData();
  if (f.get('action') === 'roadmap') {
    const ok = await addToRoadmap(ctx, r, f, adminEmail);
    return { status: 303, redirect: `/admin/feedback/${r.id}/?${ok ? 'linked=1' : 'e=road'}` };
  }
  if (f.get('action') === 'merge') {
    const into = await mergeReport(ctx, r.id, f.get('into'), adminEmail);
    return { status: 303, redirect: into ? `/admin/feedback/${into}/?merged=${r.id}` : `/admin/feedback/${r.id}/?e=merge` };
  }
  if (f.get('action') === 'unmerge') {
    await unmergeReport(ctx, r.id, adminEmail);
    return { status: 303, redirect: `/admin/feedback/${r.id}/?unmerged=1` };
  }
  const status = isStatus(f.get('status')) ? f.get('status') : r.status;
  let afterKey = r.after_shot_key, err = '';
  const after = f.get('after');
  if (isFile(after)) {
    const bytes = new Uint8Array(await after.arrayBuffer()), type = after.size <= LIMITS.SHOT_BYTES ? sniffImage(bytes) : null;
    if (!type) err = 'image';
    else { afterKey = `feedback/${r.org_id ?? 'none'}/${r.id}-after.${EXT[type]}`; await ctx.files.put(afterKey, bytes, type); }
  }
  const kind = ['fix', 'feature'].includes(f.get('change_kind')) ? f.get('change_kind') : null;
  const steps = cleanSteps(f.get('change_steps'));
  const tags = f.has('tags') ? cleanTags(f.get('tags')).join(',') || null : r.tags;
  const prio = f.has('priority') ? (isPriority(f.get('priority')) ? f.get('priority') : null) : r.priority;
  const who = f.has('assignee') ? str(f.get('assignee'), 320).toLowerCase() || null : r.assignee;
  await ctx.db.run(`UPDATE feedback SET status = ?, title = ?, staff_note = ?, change_note = ?, change_link = ?, after_shot_key = ?,
    change_kind = ?, change_steps = ?, guide_url = ?, guide_title = ?, priority = ?, tags = ?, assignee = ?, updated_by = ?, updated_at = ? WHERE id = ?`,
  [status, str(f.get('title'), LIMITS.TITLE) || null, str(f.get('staff_note'), LIMITS.STAFF_NOTE) || null, str(f.get('change_note'), LIMITS.CHANGE_NOTE) || null,
    cleanChangeLink(f.get('change_link')), afterKey || null, kind, steps.length ? JSON.stringify(steps) : null,
    cleanGuideUrl(f.get('guide_url'), list(ctx.config.GUIDE_ORIGINS)), str(f.get('guide_title'), LIMITS.GUIDE_TITLE) || null, prio, tags, who, adminEmail, iso(), r.id]);
  const notice = status === 'fixed' ? await notifyFixed(ctx, r.id) : '';
  const q = new URLSearchParams({ saved: '1', ...(notice && notice !== 'nothing due' ? { notice } : {}), ...(err ? { e: err } : {}) });
  return { status: 303, redirect: `/admin/feedback/${r.id}/?${q}` };
}

async function addToRoadmap(ctx, r, f, adminEmail) {
  let itemId = Number(f.get('road_item')) || 0;
  if (itemId && !await ctx.db.first('SELECT 1 AS y FROM roadmap_items WHERE id = ?', [itemId])) itemId = 0;
  if (!itemId) {
    const title = str(f.get('road_title'), LIMITS.TITLE) || r.title || snippet(r.comment, LIMITS.TITLE);
    if (title.length < 4) return 0;
    const bucket = ['progress', 'next', 'later', 'considering'].includes(f.get('road_bucket')) ? f.get('road_bucket') : 'next';
    itemId = await ctx.db.insert('INSERT INTO roadmap_items (title, description, bucket, audience, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      [title, str(f.get('road_text'), 600) || null, bucket, f.get('road_audience') === 'admins' ? 'admins' : 'all', adminEmail, iso()]);
  }
  const item = await ctx.db.first('SELECT title FROM roadmap_items WHERE id = ?', [itemId]);
  await ctx.db.run(`UPDATE feedback SET roadmap_item_id = ?, status = CASE WHEN status IN ('fixed', 'closed') THEN status ELSE 'planned' END,
    title = COALESCE(title, ?), updated_by = ?, updated_at = ? WHERE id = ?`, [itemId, item.title, adminEmail, iso(), r.id]);
  return itemId;
}

/** Mark a roadmap item shipped; every linked report not closed becomes fixed and hears back. */
export async function shipRoadmapItem(ctx, itemId, { note, link } = {}, adminEmail) {
  const item = await ctx.db.first('SELECT title FROM roadmap_items WHERE id = ?', [itemId]);
  if (!item) return null;
  const n = str(note, LIMITS.CHANGE_NOTE) || `${item.title}: this is now live.`, l = cleanChangeLink(link);
  await ctx.db.run("UPDATE roadmap_items SET bucket = 'shipped', shipped_at = ?, shipped_note = ?, shipped_link = ?, updated_at = ? WHERE id = ?", [iso(), n, l, iso(), itemId]);
  const linked = await ctx.db.all("SELECT id FROM feedback WHERE roadmap_item_id = ? AND status != 'closed'", [itemId]);
  for (const r of linked) {
    await ctx.db.run(`UPDATE feedback SET status = 'fixed', change_kind = COALESCE(change_kind, 'feature'), change_note = COALESCE(NULLIF(change_note, ''), ?),
      change_link = COALESCE(NULLIF(change_link, ''), ?), updated_by = ?, updated_at = ? WHERE id = ?`, [n, l, adminEmail, iso(), r.id]);
    await notifyFixed(ctx, r.id);
  }
  return { linked: linked.length };
}

export async function csv(ctx) {
  const cols = ['id', 'created_at', 'email', 'side', 'kind', 'status', 'priority', 'tags', 'assignee', 'duplicate_of', 'page', 'comment', 'title', 'staff_note'];
  const rows = await ctx.db.all(`SELECT ${cols.join(', ')} FROM feedback ORDER BY id DESC LIMIT 5000`, []);
  return { status: 200, body: toCsv([cols, ...rows.map(r => cols.map(c => r[c]))]),
    headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="feedback.csv"', 'cache-control': 'private, no-store' } };
}

export async function orgsPost(ctx, request, adminEmail) {
  const f = await request.formData(), id = str(f.get('org_id'), 100);
  if (f.get('action') === 'remove') await ctx.db.run('DELETE FROM feedback_orgs WHERE org_id = ?', [id]);
  else if (id) await ctx.db.run('INSERT INTO feedback_orgs (org_id, added_by, added_at) VALUES (?, ?, ?) ON CONFLICT (org_id) DO NOTHING', [id, adminEmail, iso()]);
  return { status: 303, redirect: '/admin/feedback/orgs/' };
}

// ---- Review API (bearer token; optional) ----

/** null when allowed; otherwise the response. 404 while the token is unset, so the API is invisible until switched on. */
export function routineAuth(ctx, request) {
  const t = ctx.config.FEEDBACK_ROUTINE_TOKEN;
  if (!t) return { status: 404, json: { ok: false } };
  const got = String(request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  return timingSafeEqual(got, t) ? null : { status: 401, json: { ok: false } };
}

const apiRow = (ctx, r) => {
  const origin = ctx.config.APP_ORIGIN || '';
  return {
    id: r.id, created_at: r.created_at, email: r.email, side: r.side, kind: r.kind, page: r.page, comment: r.comment, viewport: r.viewport,
    agent: r.agent, errors: cleanErrors(r.errors), status: r.status, title: r.title, staff_note: r.staff_note, change_note: r.change_note,
    change_link: r.change_link, change_kind: r.change_kind, change_steps: parseSteps(r.change_steps), guide_url: r.guide_url, guide_title: r.guide_title,
    roadmap_item_id: r.roadmap_item_id, notice_result: r.notice_result, element: cleanElement(r.element), trail: cleanTrail(r.trail),
    priority: r.priority, tags: cleanTags(r.tags), assignee: r.assignee, duplicate_of: r.duplicate_of,
    shot_url: r.shot_key ? `${origin}/api/feedback/reports/${r.id}/shot` : null, admin_url: `${origin}/admin/feedback/${r.id}/`,
  };
};

/** GET /api/feedback/reports?status=new */
export async function routineList(ctx, status = 'new') {
  if (!isStatus(status)) return { status: 422, json: { ok: false, error: 'unknown status' } };
  const rows = await ctx.db.all('SELECT * FROM feedback WHERE status = ? AND duplicate_of IS NULL ORDER BY id LIMIT 100', [status]);
  return { status: 200, json: rows.map(r => apiRow(ctx, r)) };
}

/** GET /api/feedback/reports/<id> */
export async function routineGet(ctx, id) {
  const r = await ctx.db.first('SELECT * FROM feedback WHERE id = ?', [Number(id)]);
  return r ? { status: 200, json: apiRow(ctx, r) } : { status: 404, json: { ok: false } };
}

const EMAIL_RE = /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/;
/**
 * POST /api/feedback/reports: log a request that arrived by email, phone or a meeting, on the
 * person's behalf. It shows under their Your feedback and the closure notice goes to them.
 * Body { email, comment, kind?, page?, org_id? }.
 */
export async function routineCreate(ctx, body) {
  const email = str(body?.email, 320).toLowerCase(), comment = str(body?.comment, LIMITS.COMMENT);
  if (!EMAIL_RE.test(email)) return { status: 422, json: { ok: false, error: 'email' } };
  if (!comment) return { status: 422, json: { ok: false, error: 'comment' } };
  const id = await ctx.db.insert(`INSERT INTO feedback (created_at, email, side, org_id, kind, page, comment, agent)
    VALUES (?, ?, 'app', ?, ?, ?, ?, 'logged by staff')`, [iso(), email, body.org_id == null ? null : str(body.org_id, 100), isKind(body.kind) ? body.kind : 'idea', cleanPage(body.page || '/'), comment]);
  return { status: 201, json: { ok: true, id } };
}

/**
 * PATCH /api/feedback/reports/<id>: the review's write. Subset of status, title, staff_note,
 * change_note, change_link, roadmap_item_id, change_kind ('fix' | 'feature'), change_steps,
 * guide_url (one of GUIDE_ORIGINS), guide_title. All fields are written in one UPDATE before
 * the notice runs, so a single PATCH that sets fixed sends the full email.
 */
export async function routinePatch(ctx, id, body) {
  const r = await ctx.db.first('SELECT * FROM feedback WHERE id = ?', [Number(id)]);
  if (!r) return { status: 404, json: { ok: false } };
  if (!body || typeof body !== 'object') return { status: 400, json: { ok: false, error: 'body must be JSON' } };
  if (body.status !== undefined && !isStatus(body.status)) return { status: 422, json: { ok: false, error: 'unknown status' } };
  if (body.change_kind != null && !['fix', 'feature'].includes(body.change_kind)) return { status: 422, json: { ok: false, error: "change_kind must be 'fix' or 'feature'" } };
  if (body.priority != null && !isPriority(body.priority)) return { status: 422, json: { ok: false, error: "priority must be 'p1', 'p2' or 'p3'" } };
  if (body.duplicate_of != null) {
    const into = await mergeReport(ctx, r.id, body.duplicate_of, ctx.config.ROUTINE_NAME || 'feedback review');
    if (!into) return { status: 422, json: { ok: false, error: 'duplicate_of must be another report' } };
  } else if (body.duplicate_of === null) await unmergeReport(ctx, r.id, ctx.config.ROUTINE_NAME || 'feedback review');
  const guide = body.guide_url == null ? body.guide_url : cleanGuideUrl(body.guide_url, list(ctx.config.GUIDE_ORIGINS));
  if (body.guide_url && !guide) return { status: 422, json: { ok: false, error: 'guide_url must be a page on GUIDE_ORIGINS' } };
  const text = (k, n) => (body[k] === undefined ? undefined : body[k] === null ? null : str(body[k], n) || null);
  const steps = body.change_steps === undefined ? undefined : body.change_steps === null ? null : JSON.stringify(cleanSteps(body.change_steps));
  const next = Object.entries({
    status: body.status, title: text('title', LIMITS.TITLE), staff_note: text('staff_note', LIMITS.STAFF_NOTE),
    change_note: text('change_note', LIMITS.CHANGE_NOTE), change_link: body.change_link === undefined ? undefined : cleanChangeLink(body.change_link),
    roadmap_item_id: body.roadmap_item_id, change_kind: body.change_kind, change_steps: steps, guide_url: guide, guide_title: text('guide_title', LIMITS.GUIDE_TITLE),
    priority: body.priority, tags: body.tags === undefined ? undefined : body.tags === null ? null : cleanTags(body.tags).join(',') || null,
    assignee: body.assignee === undefined ? undefined : body.assignee === null ? null : str(body.assignee, 320).toLowerCase() || null,
  }).filter(([, val]) => val !== undefined);
  if (!next.length && body.duplicate_of !== undefined) return { status: 200, json: { ok: true, notice: 'nothing due' } };
  if (!next.length) return { status: 422, json: { ok: false, error: 'nothing to change' } };
  await ctx.db.run(`UPDATE feedback SET ${next.map(([k]) => `${k} = ?`).join(', ')}, updated_by = ?, updated_at = ? WHERE id = ?`,
    [...next.map(([, val]) => val), ctx.config.ROUTINE_NAME || 'feedback review', iso(), r.id]);
  const notice = await notifyFixed(ctx, r.id);
  return { status: 200, json: { ok: true, notice } };
}

// ---- Page guides ----
// Numbered steps for the page in front of you, behind the same ? button (client/guides.js). Admins
// write them; the widget asks for the page's guide on load. On unless FEEDBACK_GUIDES_ENABLED is "false".

export const guidesOn = ctx => feedbackOn(ctx) && !['false', '0', false].includes(ctx.config.FEEDBACK_GUIDES_ENABLED);
const guideScope = ctx => String(ctx.scope?.orgId ?? '');
const guideSteps = raw => { try { return cleanGuideSteps(JSON.parse(raw || '[]')); } catch { return []; } };
const guideOut = r => (r ? { page: r.page, title: r.title, steps: guideSteps(r.steps), auto: Number(r.auto_open) === 1, version: Number(r.version) || 1 } : null);
const GUIDE_COLS = 'page, title, steps, auto_open, version, source, updated_by, updated_at';
const zero = () => Object.fromEntries(Object.keys(GUIDE_EVENTS).map(k => [k, 0]));

/**
 * GET <base>/guide?page=/path: { ok, guide } where guide is { page, title, steps, auto, version } or null.
 * exact: the guide whose page is exactly this ("/projects/:id/", "/settings/*"), for a docs page that shows one guide.
 */
export async function guideFor(ctx, page, { exact = false } = {}) {
  if (!guidesOn(ctx)) return { status: 200, json: { ok: true, guide: null } };
  if (exact) {
    const key = cleanGuidePage(page);
    const r = key ? await ctx.db.first(`SELECT ${GUIDE_COLS} FROM feedback_guides WHERE scope = ? AND page = ?`, [guideScope(ctx), key]) : null;
    return { status: 200, json: { ok: true, guide: guideOut(r) } };
  }
  const path = cleanPage(String(page || '/')).split('?')[0] || '/';
  const alt = x => (x.length > 1 && x.endsWith('/') ? x.slice(0, -1) : x + '/'), shape = viewShape(path);
  const rows = await ctx.db.all(`SELECT ${GUIDE_COLS} FROM feedback_guides WHERE scope = ? AND (page IN (?, ?, ?, ?) OR page LIKE ?) LIMIT ${LIMITS.GUIDES}`,
    [guideScope(ctx), path, alt(path), shape, alt(shape), '%*']);
  return { status: 200, json: { ok: true, guide: guideOut(pickGuide(rows, path)) } };
}

/**
 * POST <base>/guide/event, JSON { page, kind }: one more open, auto, show, done, yes or no for that guide
 * today, or missN when Show me could not find step N on the page. No person is stored. The result's
 * `count` is today's total for that kind, so the caller can alert once a step keeps going missing.
 */
export async function guideEvent(ctx, body) {
  if (!guidesOn(ctx)) return { status: 404, json: { ok: false } };
  const page = cleanGuidePage(body?.page), kind = body?.kind;
  if (!page || !isGuideEvent(kind)) return { status: 422, json: { ok: false } };
  const g = await ctx.db.first('SELECT steps FROM feedback_guides WHERE scope = ? AND page = ?', [guideScope(ctx), page]);
  if (!g) return { status: 404, json: { ok: false } };
  // A miss counts only for a step that exists and marks something, so a made-up step cannot raise an alert.
  const miss = String(kind).match(/^miss(\d+)$/);
  if (miss && !guideSteps(g.steps)[Number(miss[1]) - 1]?.target) return { status: 422, json: { ok: false } };
  await ctx.db.run(`INSERT INTO feedback_guide_events (scope, page, kind, day, n) VALUES (?, ?, ?, ?, 1)
    ON CONFLICT (scope, page, kind, day) DO UPDATE SET n = feedback_guide_events.n + 1`, [guideScope(ctx), page, kind, today()]);
  const count = Number((await ctx.db.first('SELECT n FROM feedback_guide_events WHERE scope = ? AND page = ? AND kind = ? AND day = ?', [guideScope(ctx), page, kind, today()]))?.n || 0);
  return { status: 200, json: { ok: true }, count, page };
}

/**
 * The admin Guides page: every guide with its last 30 days of opens, Show me, finished and Did this help,
 * the guide being edited, and the most visited pages (usage counts, section 15) that no guide covers yet.
 */
export async function adminGuides(ctx, editPage = '') {
  const since = daysAgo(30).slice(0, 10), sc = guideScope(ctx);
  const [rows, events, visited, open] = await Promise.all([
    ctx.db.all(`SELECT ${GUIDE_COLS} FROM feedback_guides WHERE scope = ? ORDER BY page LIMIT ${LIMITS.GUIDES}`, [sc]),
    ctx.db.all('SELECT page, kind, SUM(n) AS n FROM feedback_guide_events WHERE scope = ? AND day >= ? GROUP BY page, kind', [sc, since]),
    ctx.scope?.orgId != null ? [] : ctx.db.all('SELECT path, SUM(n) AS views, COUNT(DISTINCT email) AS people FROM feedback_views WHERE day >= ? GROUP BY path ORDER BY views DESC LIMIT 40', [since]),
    ctx.db.all(`SELECT r.page, r.step, f.id, f.kind, f.comment FROM feedback_guide_reports r JOIN feedback f ON f.id = r.feedback_id
      WHERE r.scope = ? AND f.status IN ${OPEN_GUIDE_REPORT} AND f.duplicate_of IS NULL ORDER BY f.id LIMIT 500`, [sc]),
  ]);
  const reports = {};
  for (const x of open) (reports[x.page] ||= []).push({ id: Number(x.id), step: x.step == null ? null : Number(x.step), kind: x.kind, comment: String(x.comment).slice(0, 140) });
  const counts = {}, misses = {};
  for (const e of events) {
    const m = String(e.kind).match(/^miss(\d+)$/);
    if (m) (misses[e.page] ||= []).push({ step: Number(m[1]), n: Number(e.n) });
    else if (Object.hasOwn(GUIDE_EVENTS, e.kind)) (counts[e.page] ||= zero())[e.kind] = Number(e.n);
  }
  const guides = rows.map(r => ({ ...guideOut(r), source: r.source || 'admin', updated_by: r.updated_by, updated_at: r.updated_at,
    counts: counts[r.page] || zero(), reports: reports[r.page] || [], broken: (misses[r.page] || []).filter(x => x.step <= guideSteps(r.steps).length).sort((a, b) => a.step - b.step) }));
  const want = cleanGuidePage(editPage);
  return {
    guides, edit: want ? guides.find(g => g.page === want) || null : null,
    next: visited.filter(v => !v.path.startsWith('/admin') && !pickGuide(guides, v.path)).slice(0, 10).map(v => ({ path: v.path, views: Number(v.views), people: Number(v.people) })),
  };
}

const OPEN_GUIDE_REPORT = "('new', 'known', 'planned')";

/**
 * "Tell them it's fixed": every open report sent from this guide is marked fixed with a What changed note
 * and gets the usual closure notice (notifyFixed), so the people who said the guide did not help hear back.
 */
async function tellGuideFixed(ctx, page, adminEmail) {
  const sc = guideScope(ctx);
  const g = await ctx.db.first('SELECT title FROM feedback_guides WHERE scope = ? AND page = ?', [sc, page]);
  if (!g) return 0;
  const ids = await ctx.db.all(`SELECT f.id FROM feedback_guide_reports r JOIN feedback f ON f.id = r.feedback_id
    WHERE r.scope = ? AND r.page = ? AND f.status IN ${OPEN_GUIDE_REPORT} AND f.duplicate_of IS NULL LIMIT 200`, [sc, page]);
  const link = /[*:]/.test(page) ? null : page;
  for (const { id } of ids) {
    await ctx.db.run(`UPDATE feedback SET status = 'fixed', change_kind = 'fix', change_note = ?, change_link = COALESCE(change_link, ?), updated_by = ?, updated_at = ? WHERE id = ?`,
      [str(`We updated the help for this page ("${g.title}"). Open the ? button on the page to see it.`, LIMITS.CHANGE_NOTE || 2000), link, adminEmail, iso(), id]);
    await notifyFixed(ctx, id);
  }
  return ids.length;
}

/** POST from the admin Guides page: save (action=save; page, title, steps, auto_open, was), delete (action=delete; page) or tell (action=tell; page). */
export async function saveGuide(ctx, f, adminEmail) {
  const sc = guideScope(ctx);
  if (f.get('action') === 'tell') {
    const page = cleanGuidePage(f.get('page'));
    const n = page ? await tellGuideFixed(ctx, page, adminEmail) : 0;
    return { status: 303, redirect: `/admin/guides/?told=${n}${page ? `&page=${encodeURIComponent(page)}` : ''}#guide` };
  }
  const fromFile = async p => p && (await ctx.db.first('SELECT source FROM feedback_guides WHERE scope = ? AND page = ?', [sc, p]))?.source === 'file';
  if (f.get('action') === 'delete') {
    const page = cleanGuidePage(f.get('page'));
    if (await fromFile(page)) return { status: 303, redirect: `/admin/guides/?e=file&page=${encodeURIComponent(page)}` };
    if (!f.get('sure')) return { status: 303, redirect: `/admin/guides/?e=sure${page ? `&page=${encodeURIComponent(page)}` : ''}#guide` };
    if (page) {
      await ctx.db.run('DELETE FROM feedback_guides WHERE scope = ? AND page = ?', [sc, page]);
      await ctx.db.run('DELETE FROM feedback_guide_events WHERE scope = ? AND page = ?', [sc, page]);
      await ctx.db.run('DELETE FROM feedback_guide_reports WHERE scope = ? AND page = ?', [sc, page]);
    }
    return { status: 303, redirect: '/admin/guides/?deleted=1' };
  }
  const page = cleanGuidePage(f.get('page')), title = str(f.get('title'), LIMITS.GUIDE_TITLE), steps = cleanGuideSteps(f.get('steps'));
  const was = cleanGuidePage(f.get('was')), auto = f.get('auto_open') ? 1 : 0;
  const back = e => ({ status: 303, redirect: `/admin/guides/?e=${e}${was ? `&page=${encodeURIComponent(was)}` : ''}` });
  if (!page) return back('page');
  if (!title || !steps.length) return back('steps');
  if (await fromFile(was || page) || (page !== was && await fromFile(page))) return back('file');
  const old = await ctx.db.first('SELECT title, steps, version FROM feedback_guides WHERE scope = ? AND page = ?', [sc, was || page]);
  if (page !== (was || page) && await ctx.db.first('SELECT 1 AS y FROM feedback_guides WHERE scope = ? AND page = ?', [sc, page])) return back('taken');
  if (!was && old) return back('taken'); // a new guide never overwrites one already on that page
  if (!old && Number((await ctx.db.first('SELECT COUNT(*) AS n FROM feedback_guides WHERE scope = ?', [sc]))?.n || 0) >= LIMITS.GUIDES) return back('full');
  const json = JSON.stringify(steps);
  // "Show it again" raises the version, so the guide opens by itself once more for people who saw the old one.
  // A typo fix leaves it off, so nobody gets the guide pushed at them twice for a comma.
  const version = old ? Number(old.version) + (f.get('again') && (old.title !== title || old.steps !== json) ? 1 : 0) : 1;
  if (old) {
    await ctx.db.run('UPDATE feedback_guides SET page = ?, title = ?, steps = ?, auto_open = ?, version = ?, updated_by = ?, updated_at = ? WHERE scope = ? AND page = ?',
      [page, title, json, auto, version, adminEmail, iso(), sc, was || page]);
    if (was && was !== page) {
      await ctx.db.run('DELETE FROM feedback_guide_events WHERE scope = ? AND page = ?', [sc, page]);
      await ctx.db.run('UPDATE feedback_guide_events SET page = ? WHERE scope = ? AND page = ?', [page, sc, was]);
      await ctx.db.run('UPDATE feedback_guide_reports SET page = ? WHERE scope = ? AND page = ?', [page, sc, was]);
    }
  } else {
    await ctx.db.run('DELETE FROM feedback_guide_events WHERE scope = ? AND page = ?', [sc, page]);
    await ctx.db.run(`INSERT INTO feedback_guides (scope, page, title, steps, auto_open, version, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (scope, page) DO NOTHING`, [sc, page, title, json, auto, version, adminEmail, iso()]);
  }
  return { status: 303, redirect: `/admin/guides/?saved=1&page=${encodeURIComponent(page)}` };
}

/**
 * Load a guides file (parseGuideFile()): its guides replace every guide that came from the file before,
 * and guides written on the Guides page stay, apart from one on a page the file now covers (the file
 * wins). A changed title or steps raise the version. Returns { ok, added, updated, removed, kept, skipped }.
 */
export async function syncGuides(ctx, text, by = 'guides file') {
  const sc = guideScope(ctx), { guides, skipped, error, emptyOk } = parseGuideFile(text);
  if (error) return { ok: false, error, added: 0, updated: 0, removed: 0, kept: 0, skipped };
  const have = new Map((await ctx.db.all(`SELECT ${GUIDE_COLS} FROM feedback_guides WHERE scope = ? LIMIT ${LIMITS.GUIDES * 2}`, [sc])).map(r => [r.page, r]));
  // A file with no guides is far more often a sign-in or error page than a real "remove them all", so nothing
  // is deleted unless the file says so in JSON ({ "guides": [] }).
  const fileCount = [...have.values()].filter(r => r.source === 'file').length;
  if (!guides.length && !emptyOk && fileCount) {
    return { ok: false, error: `No guides found in the file. Kept the ${fileCount} you have.`, added: 0, updated: 0, removed: 0, kept: fileCount, skipped };
  }
  let added = 0, updated = 0, kept = 0, removed = 0;
  const now = iso();
  for (const g of guides) {
    const json = JSON.stringify(g.steps), auto = g.auto ? 1 : 0, old = have.get(g.page);
    if (!old) {
      await ctx.db.run('DELETE FROM feedback_guide_events WHERE scope = ? AND page = ?', [sc, g.page]);
      await ctx.db.run(`INSERT INTO feedback_guides (scope, page, title, steps, auto_open, version, source, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, 1, 'file', ?, ?)
        ON CONFLICT (scope, page) DO UPDATE SET title = excluded.title, steps = excluded.steps, auto_open = excluded.auto_open, source = 'file', updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
        [sc, g.page, g.title, json, auto, by, now]);
      added++; continue;
    }
    const changed = old.title !== g.title || old.steps !== json;
    if (!changed && Number(old.auto_open) === auto && old.source === 'file') { kept++; continue; }
    await ctx.db.run("UPDATE feedback_guides SET title = ?, steps = ?, auto_open = ?, version = ?, source = 'file', updated_by = ?, updated_at = ? WHERE scope = ? AND page = ?",
      [g.title, json, auto, Number(old.version) + (changed ? 1 : 0), by, now, sc, g.page]);
    updated++;
  }
  const inFile = new Set(guides.map(g => g.page));
  for (const [page, r] of have) {
    if (r.source !== 'file' || inFile.has(page)) continue;
    await ctx.db.run('DELETE FROM feedback_guides WHERE scope = ? AND page = ?', [sc, page]);
    await ctx.db.run('DELETE FROM feedback_guide_events WHERE scope = ? AND page = ?', [sc, page]);
    await ctx.db.run('DELETE FROM feedback_guide_reports WHERE scope = ? AND page = ?', [sc, page]);
    removed++;
  }
  return { ok: true, added, updated, removed, kept, skipped };
}

/** True for a host name that points inside the server's own network: localhost, an IP literal, .local or .internal. */
const privateHost = h => /^(localhost|.*\.localhost|.*\.local|.*\.internal|\[.*\]|\d+\.\d+\.\d+\.\d+|\d+)$/i.test(h) || !h.includes('.');

/**
 * Fetch a guides file from a public https address and load it with syncGuides(). Redirects are not followed,
 * addresses inside the server's network are refused, and reading stops at 256 KB or 10 seconds.
 */
export async function pullGuides(ctx, url) {
  const MAX = 256 * 1024;
  let u;
  try { u = new URL(String(url || '')); } catch { return { ok: false, error: 'The guides file address is not a valid URL.' }; }
  if (u.protocol !== 'https:') return { ok: false, error: 'The guides file address must start with https://.' };
  if (privateHost(u.hostname) || u.username || u.password) return { ok: false, error: 'The guides file address must be a public site name.' };
  let text = '';
  try {
    const res = await fetch(u.href, { redirect: 'manual', headers: { accept: 'application/json, text/markdown, text/plain' }, signal: AbortSignal.timeout(10000) });
    if (res.status >= 300 && res.status < 400) return { ok: false, error: 'The guides file address redirects somewhere else. Use the final address.' };
    if (!res.ok) return { ok: false, error: res.status === 404 ? 'The guides file address was not found.' : 'The guides file could not be read. Check the address and that the file is public.' };
    if (Number(res.headers.get('content-length') || 0) > MAX) return { ok: false, error: 'The guides file is larger than 256 KB.' };
    const reader = res.body?.getReader?.();
    if (!reader) text = await res.text();
    else {
      const dec = new TextDecoder();
      for (let size = 0; ;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX) { await reader.cancel().catch(() => {}); return { ok: false, error: 'The guides file is larger than 256 KB.' }; }
        text += dec.decode(value, { stream: true });
      }
      text += dec.decode();
    }
  } catch { return { ok: false, error: 'The guides file could not be reached.' }; }
  if (text.length > MAX) return { ok: false, error: 'The guides file is larger than 256 KB.' };
  return syncGuides(ctx, text, u.host);
}

// ---- Emails ----

const ACCENT = ctx => ctx.config.EMAIL_ACCENT || '#1f2937';
const button = (ctx, label, url, solid = true) => `<a href="${esc(url)}" style="display:inline-block;${solid ? `background:${ACCENT(ctx)};color:#fff;` : `background:#fff;color:${ACCENT(ctx)};`}border:1px solid ${ACCENT(ctx)};text-decoration:none;font-weight:600;padding:9px 17px;border-radius:10px;margin:8px 8px 0 0">${esc(label)}</a>`;
const block = (title, inner, accent = '#9aa5b1') => `<div style="border:1px solid #d7dce2;border-left:4px solid ${accent};border-radius:10px;padding:14px 16px;margin:14px 0;background:#fbfcfd"><p style="margin:0 0 6px;font-size:12px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#5b6675">${esc(title)}</p>${inner}</div>`;
// Optional branding: EMAIL_LOGO_URL (an https image) above, EMAIL_FOOTER (plain text) below.
const wrap = (ctx, inner) => `<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;font-size:15px;line-height:1.5;color:#1f2937;max-width:560px">${
  ctx.config.EMAIL_LOGO_URL ? `<p style="margin:0 0 18px"><img src="${esc(ctx.config.EMAIL_LOGO_URL)}" alt="${esc(appName(ctx))}" height="32" style="height:32px;width:auto;border:0"></p>` : ''}${inner}${
  ctx.config.EMAIL_FOOTER ? `<p style="margin:24px 0 0;padding-top:12px;border-top:1px solid #e5e7eb;color:#6b7280;font-size:12px">${esc(ctx.config.EMAIL_FOOTER)}</p>` : ''}</div>`;

/** "Your feedback is fixed" / "Your suggestion is live". To the report's own address, once. */
export async function fixedEmail(ctx, r) {
  const origin = ctx.config.APP_ORIGIN || '', app = appName(ctx), sign = ctx.config.TEAM_SIGNATURE || `The ${app} team`;
  const name = ctx.auth.firstNameFor ? firstName(await ctx.auth.firstNameFor(r).catch(() => '')) : '';
  const hello = name ? `Hello ${name},` : 'Hello,';
  const wrote = String(r.comment).length > 400 ? `${String(r.comment).slice(0, 400)}…` : String(r.comment);
  const path = r.change_link || r.page, see = pageUrl(origin, path), mine = `${origin}${base(ctx, r.side)}/mine/${r.id}/`;
  const page = pageLabelFromPath(path, app), feature = r.change_kind === 'feature', steps = parseSteps(r.change_steps);
  const guideTitle = r.guide_title || `${page} guide`;
  const when = new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: ctx.config.APP_TIMEZONE || 'UTC' });
  const lead = feature ? `Good news: the improvement you suggested in feedback #${r.id} is now live in ${app}.` : `Good news: the issue you reported in feedback #${r.id} is fixed and live in ${app}.`;
  const thanks = `Thank you for taking the time to tell us. Reports like yours make ${app} better for everyone who uses it, so please keep them coming: anything you notice, big or small.`;
  const still = `Something still not right? Use the feedback button on that page${ctx.config.SUPPORT_EMAIL ? `, or email ${ctx.config.SUPPORT_EMAIL}` : ''}.`;
  const subject = feature ? `Your suggestion is live in ${app} (feedback #${r.id})` : `Fixed: your feedback #${r.id} is live in ${app}`;
  const text = [hello, '', lead, '', `You reported (${page}): ${wrote}`, '', `What changed: ${r.change_note}`,
    ...(steps.length ? ['', 'How to use it:', ...steps.map((s, i) => `${i + 1}. ${s}`)] : []), '', `See it: ${see}`,
    ...(r.guide_url ? [`Guide: ${guideTitle}: ${r.guide_url}`] : []), `Your report: ${mine}`, '', thanks, '', still, '', 'Thank you,', sign].join('\n');
  const html = wrap(ctx, `<p style="margin:0 0 10px"><span style="display:inline-block;background:#e8f8f4;color:#0e6b58;font-size:12px;font-weight:700;padding:4px 10px;border-radius:999px">${feature ? 'Now live' : 'Fixed'} &middot; ${esc(when)}</span></p>
<h2 style="margin:0 0 12px">${feature ? 'Your suggestion is live' : 'Your feedback is fixed'}</h2><p>${esc(hello)}</p><p>${esc(lead)}</p>
${block(`You reported on ${page}`, `<p style="margin:0;font-style:italic">&ldquo;${esc(wrote)}&rdquo;</p>`)}
${block('What changed', `<p style="margin:0">${esc(r.change_note)}</p>`, ACCENT(ctx))}
${steps.length ? block('How to use it', `<ol style="margin:0;padding-left:20px">${steps.map(s => `<li>${esc(s)}</li>`).join('')}</ol>`, ACCENT(ctx)) : ''}
${r.guide_url ? block('Guide', `<p style="margin:0"><a href="${esc(r.guide_url)}">${esc(guideTitle)}</a></p>`, ACCENT(ctx)) : ''}
<p>${button(ctx, `Open ${page}`, see)}${button(ctx, 'View your report', mine, false)}</p><p style="margin-top:20px">${esc(thanks)}</p>
<p style="color:#5b6675;font-size:13px">${esc(still)}</p><p>Thank you,<br>${esc(sign)}</p>`);
  return { to: r.email, subject, html, text };
}

/** The alert to admins for a new report. */
export function newReportEmail(ctx, r) {
  const kind = isKind(r.kind) ? KIND_SHORT[r.kind].toLowerCase() : r.kind;
  const review = `${ctx.config.APP_ORIGIN || ''}/admin/feedback/${r.id}/`, short = snippet(r.comment, 300);
  const line = `${r.email} sent ${kind} feedback on ${r.page}${r.shot_key ? ' with a screenshot' : ''}.`;
  return {
    subject: `Feedback #${r.id} (${kind}) on ${r.page}`,
    text: `${line}\n\n${short}\n\nReview it: ${review}`,
    html: wrap(ctx, `<h2 style="margin:0 0 8px">Feedback #${r.id}</h2><p>${esc(line)}</p><p style="white-space:pre-wrap;border-left:3px solid #d7dce2;padding-left:12px">${esc(short)}</p>${button(ctx, 'Review it', review)}`),
  };
}

export { KINDS, STATES, BUCKETS, PRIORITIES, LIMITS, GUIDE_EVENTS };
