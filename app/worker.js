// Run Heardback on Cloudflare Workers: D1 for the database, R2 for screenshots, static assets for
// the client files. Deploy with `npx wrangler deploy` or the Deploy to Cloudflare button.
import schema from '../migrations/sqlite.sql';
import appSchema from '../migrations/app.sql';
import upgrade from '../migrations/upgrade-2.1.sql';
import upgrade22 from '../migrations/upgrade-2.2.sql';
import widgetHtml from '../client/widget.html';
import { sweep, purgeRetention } from '../server/feedback-server.js';
import { createHandler } from './handler.js';
import { wipeDemo, pruneRates } from './demo.js';
import { webhookEmail, appConfig, statements } from './email.js';
import { brandedJobCtx } from './settings.js';
import { syncGuideSource } from './guides-sync.js';

/** The kit's db adapter over D1. */
const d1 = D => {
  const q = (sql, p) => D.prepare(sql).bind(...p.map(v => (v === undefined ? null : typeof v === 'boolean' ? Number(v) : v)));
  return {
    all: async (sql, p = []) => (await q(sql, p).all()).results,
    first: async (sql, p = []) => (await q(sql, p).first()) ?? null,
    run: async (sql, p = []) => ({ changes: (await q(sql, p).run()).meta.changes }),
    insert: async (sql, p = []) => (await q(sql, p).run()).meta.last_row_id,
  };
};

/** The kit's files adapter over R2. */
const r2 = B => ({
  put: (key, bytes, contentType) => B.put(key, bytes, { httpMetadata: { contentType } }),
  get: async key => { const o = await B.get(key); return o ? { body: await o.arrayBuffer(), contentType: o.httpMetadata?.contentType || 'application/octet-stream' } : null; },
  delete: key => B.delete(key),
});

// Tables are created on first use, so a fresh deploy needs no migration step.
let migrated = false;
async function migrate(D) {
  if (migrated) return;
  if (!await D.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'hb_visitors'").first()) {
    await D.batch([...statements(schema), ...statements(appSchema)].map(x => D.prepare(x)));
  }
  for (const stmt of statements(appSchema)) await D.prepare(stmt).run(); // CREATE ... IF NOT EXISTS: adds tables new in this version
  for (const stmt of statements(upgrade)) await D.prepare(stmt).run().catch(() => {}); // already applied: duplicate column
  for (const stmt of statements(upgrade22)) await D.prepare(stmt).run(); // page guides: CREATE ... IF NOT EXISTS
  migrated = true;
}

const widgetTemplate = widgetHtml.split('<!-- Strip:')[0].replace(/<!--[\s\S]*?-->\s*/, '');
const TYPES = { js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', txt: 'text/plain; charset=utf-8' };
const NAMES = new Set(['feedback.js', 'guides.js', 'recorder.js', 'feedback.css', 'app.css', 'admin.css', 'admin.js', 'html-to-image.js', 'html-to-image.LICENSE.txt']);

/** A handler per request (cheap), so background work attaches to that request's waitUntil. */
function handlerFor(env, origin, waitUntil) {
  const config = appConfig(env);
  if (!config.APP_ORIGIN) config.APP_ORIGIN = origin;
  return createHandler({
    config, db: d1(env.DB), files: r2(env.FILES), email: webhookEmail(config), background: waitUntil, widgetTemplate,
    asset: async name => {
      if (!NAMES.has(name)) return null;
      const res = await env.ASSETS.fetch(new Request(`${origin}/${name}`));
      return res.ok ? { body: await res.arrayBuffer(), type: TYPES[name.split('.').pop()] } : null;
    },
  });
}

export default {
  async fetch(request, env, ctx) {
    await migrate(env.DB);
    const h = handlerFor(env, new URL(request.url).origin, p => ctx.waitUntil(p));
    return h(request);
  },

  /** Cron (every 10 minutes): notices and alerts, the demo wipe, and once a day retention. */
  async scheduled(event, env, ctx) {
    await migrate(env.DB);
    const config = appConfig(env), db = d1(env.DB), files = r2(env.FILES);
    const k = { db, files, config, email: webhookEmail(config), background: p => ctx.waitUntil(p) };
    const jobs = [brandedJobCtx(k).then(sweep)];
    if (['true', '1'].includes(String(config.DEMO))) jobs.push(wipeDemo(db, files));
    else if (new Date(event.scheduledTime).getUTCMinutes() < 10) jobs.push(syncGuideSource(k, db, config).catch(() => {})); // the guides file, hourly
    if (new Date(event.scheduledTime).getUTCHours() === 3 && new Date(event.scheduledTime).getUTCMinutes() < 10) jobs.push(purgeRetention(k), pruneRates(db));
    ctx.waitUntil(Promise.all(jobs));
  },
};
