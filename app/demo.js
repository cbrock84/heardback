// Demo sandbox and app helpers: sample data per visitor, the outbox, rate limits and the hourly wipe.

const iso = (ms = Date.now()) => new Date(ms).toISOString();
const ago = min => iso(Date.now() - min * 6e4);

/** Fixed-window rate limit kept in the database, so it holds across processes and Worker isolates. */
export async function limited(db, key, max, windowSeconds) {
  const win = Math.floor(Date.now() / 1000 / windowSeconds);
  await db.run(`INSERT INTO hb_rate (k, win, n) VALUES (?, ?, 1) ON CONFLICT (k, win) DO UPDATE SET n = hb_rate.n + 1`, [key, win]);
  const r = await db.first('SELECT n FROM hb_rate WHERE k = ? AND win = ?', [key, win]);
  return Number(r?.n || 0) > max;
}

export const outboxFor = (db, orgId) => db.all('SELECT to_addr, subject, body, created_at FROM hb_outbox WHERE org_id = ? ORDER BY id DESC LIMIT 50', [orgId]);

const SAMPLES = [
  { kind: 'problem', page: '/projects/215', comment: 'The Due date column is empty on project 215, but it shows on the others.', status: 'new', priority: 'p1', tags: 'projects', min: 50 + 1440 * 2,
    element: { selector: '[data-testid="project-215"] dd', tag: 'dd', text: '(empty)' }, trail: ['-42s page /', '-30s click "Billing export"', '-12s page /projects/215'] },
  { kind: 'idea', page: '/projects', comment: 'Could we export the project list to a spreadsheet? I copy it by hand every Friday.', status: 'planned', priority: 'p2', tags: 'export', min: 40 + 1440 * 9 },
  { kind: 'question', page: '/settings', comment: 'Where do I change who gets the weekly summary email?', status: 'new', min: 30 + 1440 * 5 },
  { kind: 'problem', page: '/projects/216', comment: 'Sign-in on my phone loops back to the sign-in page after I enter the code.', status: 'known', priority: 'p1', tags: 'mobile, sign-in', min: 25 + 1440 * 12, title: 'Phone sign-in can loop back to the sign-in page' },
  { kind: 'praise', page: '/projects/214', comment: 'The new board layout is so much faster to scan. Thank you!', status: 'closed', min: 20 + 1440 * 20 },
  { kind: 'problem', page: '/projects/214', comment: 'Status badge says On track but two tasks are overdue.', status: 'fixed', min: 15 + 1440 * 3,
    change_note: 'Status now turns At risk as soon as any task is overdue.', change_kind: 'fix' },
];

/** Give a new demo visitor their own copy of the sample reports. */
export async function seedVisitor(db, id) {
  await db.run('INSERT INTO hb_visitors (id, created_at) VALUES (?, ?)', [id, iso()]);
  await ensureRoadmap(db);
  const org = `v-${id}`, email = `visitor-${id}@demo.invalid`;
  for (const x of SAMPLES) {
    const fixed = x.status === 'fixed';
    await db.insert(`INSERT INTO feedback (created_at, email, user_id, side, org_id, kind, page, comment, viewport, agent, element, trail, status, title, priority, tags,
      change_note, change_kind, notified_at, notice_result, seen_at, alerted_at, updated_at, updated_by) VALUES (?, ?, ?, 'app', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [ago(x.min), x.comment.includes('Thank') ? email : `sample-${x.min % 1440}@demo.invalid`, null, org, x.kind, x.page, x.comment, '1440x900', 'Sample browser',
      x.element ? JSON.stringify(x.element) : null, x.trail ? JSON.stringify(x.trail) : null, x.status, x.title || null, x.priority || null, x.tags || null,
      x.change_note || null, x.change_kind || null, fixed ? ago(10) : null, fixed ? 'shown in the app' : null, fixed ? ago(9) : null, ago(x.min), ago(x.min - 1), 'sample@demo.invalid']);
  }
  await db.run('INSERT INTO feedback_guides (scope, page, title, steps, auto_open, version, updated_by, updated_at) VALUES (?, ?, ?, ?, 1, 1, ?, ?)',
    [org, GUIDE.page, GUIDE.title, JSON.stringify(GUIDE.steps), 'sample@demo.invalid', ago(60 * 24)]);
}

// The sample page's guide, so the ? shows Help for this page in the demo.
const GUIDE = {
  page: '/', title: 'Find your way around the board', steps: [
    { text: 'Each card is a project, with its due date and status.', target: '[data-testid="projects"]' },
    { text: '**Billing export** has no due date. Press **Open** on it.', target: 'button[aria-label="Open Billing export"]' },
    { text: 'Your name is under **Account**. Change it here.', target: 'input[name="display_name"]' },
    { text: 'Something wrong? Press **?** and pick **Send feedback**. **Point at it on the page** shows exactly where.', target: '' },
  ],
};

const ROADMAP = [
  ['Spreadsheet export for projects', 'Download any project list as a spreadsheet.', 'progress'],
  ['Weekly summary settings', 'Choose who gets the weekly summary and when.', 'next'],
  ['Dark mode', null, 'considering'],
];

/** Make sure the shared (read-only) demo roadmap exists. */
export async function ensureRoadmap(db) {
  if (await db.first('SELECT 1 AS y FROM roadmap_items LIMIT 1', [])) return;
  for (const [title, description, bucket] of ROADMAP) {
    await db.insert("INSERT INTO roadmap_items (title, description, bucket, audience, created_by, created_at) VALUES (?, ?, ?, 'all', 'demo', ?)", [title, description, bucket, iso()]);
  }
}

/**
 * The wipe (run every 10 minutes): each sandbox is deleted an hour after it was made, with its
 * screenshots, emails, guides and page counts. The visitor's cookie expires at the same time.
 * Sandboxes go in batches with one statement per table, so a busy hour costs a few dozen queries
 * per run instead of several per sandbox (D1 caps queries per invocation).
 */
export async function wipeDemo(db, files, maxAgeMinutes = 60, { batch = 90, maxBatches = 6 } = {}) {
  let wiped = 0;
  for (let n = 0; n < maxBatches; n++) {
    const ids = (await db.all('SELECT id FROM hb_visitors WHERE created_at < ? ORDER BY created_at LIMIT ?', [ago(maxAgeMinutes), batch])).map(r => r.id);
    if (!ids.length) break;
    const orgs = ids.map(id => `v-${id}`), emails = ids.map(id => `visitor-${id}@demo.invalid`);
    const qs = ids.map(() => '?').join(', ');
    const shots = await db.all(`SELECT shot_key, after_shot_key FROM feedback WHERE org_id IN (${qs}) AND (shot_key IS NOT NULL OR after_shot_key IS NOT NULL)`, orgs);
    const logos = await db.all(`SELECT v FROM hb_settings WHERE scope IN (${qs}) AND k = 'logo_key'`, orgs).catch(() => []);
    const keys = [...shots.flatMap(r => [r.shot_key, r.after_shot_key]), ...logos.map(r => r.v)].filter(Boolean);
    await Promise.all(keys.map(k => Promise.resolve(files.delete(k)).catch(() => {})));
    await db.run(`UPDATE feedback SET duplicate_of = NULL WHERE org_id IN (${qs})`, orgs);
    await db.run(`DELETE FROM feedback WHERE org_id IN (${qs})`, orgs);
    await db.run(`DELETE FROM hb_outbox WHERE org_id IN (${qs})`, orgs);
    await db.run(`DELETE FROM hb_settings WHERE scope IN (${qs})`, orgs);
    await db.run(`DELETE FROM feedback_guides WHERE scope IN (${qs})`, orgs);
    await db.run(`DELETE FROM feedback_guide_events WHERE scope IN (${qs})`, orgs);
    await db.run(`DELETE FROM feedback_guide_reports WHERE scope IN (${qs})`, orgs);
    await db.run(`DELETE FROM feedback_views WHERE email IN (${qs})`, emails);
    await db.run(`DELETE FROM feedback_strip_hidden WHERE email IN (${qs})`, emails);
    await db.run(`DELETE FROM hb_visitors WHERE id IN (${qs})`, ids);
    wiped += ids.length;
    if (ids.length < batch) break;
  }
  await db.run('DELETE FROM feedback_errors', []);
  await db.run('DELETE FROM hb_rate WHERE win < ?', [Math.floor(Date.now() / 1000 / 3600) - 2]);
  await ensureRoadmap(db);
  return { wiped };
}

/** Housekeeping outside the demo: old rate-limit windows. */
export const pruneRates = db => db.run('DELETE FROM hb_rate WHERE win < ?', [Math.floor(Date.now() / 1000 / 86400) - 2]);
