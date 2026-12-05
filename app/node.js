// Run Heardback as a standalone app on Node 22.5+: SQLite file, screenshots on disk, no dependencies.
//   node app/node.js   (then open it and choose the admin password; see .env.example for settings)
// Settings come from environment variables (see .env.example).
import { createServer } from 'node:http';
import { readFileSync, mkdirSync } from 'node:fs';
import { readFile, writeFile, unlink } from 'node:fs/promises';
import { join, dirname, normalize, sep } from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { sqliteDb } from '../examples/sqlite-adapter.js';
import { sweep, purgeRetention } from '../server/feedback-server.js';
import { createHandler } from './handler.js';
import { wipeDemo, ensureRoadmap, pruneRates } from './demo.js';
import { webhookEmail, appConfig, statements } from './email.js';
import { brandedJobCtx } from './settings.js';
import { syncGuideSource } from './guides-sync.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const env = process.env;
const DATA = env.DATA_DIR || join(ROOT, 'data');
mkdirSync(join(DATA, 'files'), { recursive: true });

const db = sqliteDb(join(DATA, 'heardback.db'));
db.raw.exec('PRAGMA journal_mode = WAL');
for (const f of ['sqlite.sql', 'app.sql']) db.raw.exec(readFileSync(join(ROOT, 'migrations', f), 'utf8'));
// Databases made before 2.1 get the new columns; "duplicate column" means it already ran.
for (const stmt of statements(readFileSync(join(ROOT, 'migrations', 'upgrade-2.1.sql'), 'utf8'))) {
  try { db.raw.exec(stmt); } catch (e) { if (!/duplicate column|already exists/i.test(e.message)) throw e; }
}
db.raw.exec(readFileSync(join(ROOT, 'migrations', 'upgrade-2.2.sql'), 'utf8')); // page guides: CREATE ... IF NOT EXISTS

/** Screenshots as files under DATA_DIR/files; keys never leave that folder. */
const filesDir = join(DATA, 'files');
const safe = key => { const p = normalize(join(filesDir, key.replace(/[^a-zA-Z0-9/._-]/g, '_'))); if (!p.startsWith(filesDir + sep)) throw new Error('bad key'); return p; };
const files = {
  put: async (key, bytes, contentType) => { const p = safe(key); mkdirSync(dirname(p), { recursive: true }); await writeFile(p, bytes); await writeFile(`${p}.type`, contentType); },
  get: async key => { try { const p = safe(key); return { body: await readFile(p), contentType: await readFile(`${p}.type`, 'utf8') }; } catch { return null; } },
  delete: async key => { const p = safe(key); await unlink(p).catch(() => {}); await unlink(`${p}.type`).catch(() => {}); },
};

const email = webhookEmail(env);

const TYPES = { js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', txt: 'text/plain; charset=utf-8' };
const ASSETS = { 'feedback.js': 'client/feedback.js', 'guides.js': 'client/guides.js', 'recorder.js': 'client/recorder.js', 'feedback.css': 'client/feedback.css', 'app.css': 'app/public/app.css', 'admin.css': 'app/public/admin.css', 'admin.js': 'app/public/admin.js', 'html-to-image.js': 'app/public/html-to-image.js', 'html-to-image.LICENSE.txt': 'app/public/html-to-image.LICENSE.txt' };
const asset = async name => (ASSETS[name] ? { body: await readFile(join(ROOT, ASSETS[name])), type: TYPES[name.split('.').pop()] } : null);

const config = appConfig(env);
// Hosts that announce their public address: Render, Railway.
if (!config.APP_ORIGIN) config.APP_ORIGIN = env.RENDER_EXTERNAL_URL || (env.RAILWAY_PUBLIC_DOMAIN ? `https://${env.RAILWAY_PUBLIC_DOMAIN}` : `http://localhost:${env.PORT || 3000}`);

const pending = new Set();
const handle = createHandler({
  config, db, files, email, asset,
  background: p => { pending.add(p); p.finally(() => pending.delete(p)); },
  widgetTemplate: readFileSync(join(ROOT, 'client/widget.html'), 'utf8').split('<!-- Strip:')[0].replace(/<!--[\s\S]*?-->\s*/, ''),
});

const ctx = { db, files, email, config, background: p => p };
const demo = ['true', '1'].includes(String(config.DEMO));
if (demo) { await ensureRoadmap(db); setInterval(() => wipeDemo(db, files).catch(e => console.error('wipe', e)), 10 * 6e4).unref(); }
setInterval(async () => sweep(await brandedJobCtx(ctx)).catch(e => console.error('sweep', e)), 5 * 6e4).unref();
// The guides file, when one is set: re-read every hour.
if (!demo) setInterval(() => syncGuideSource(ctx, db, config).catch(e => console.error('guides', e)), 3600e3).unref();
setInterval(() => { purgeRetention(ctx).catch(e => console.error('retention', e)); pruneRates(db).catch(() => {}); }, 24 * 3600e3).unref();

const server = createServer(async (req, res) => {
  try {
    const proto = env.TRUST_PROXY === 'true' && req.headers['x-forwarded-proto'] === 'https' ? 'https' : new URL(config.APP_ORIGIN).protocol.slice(0, -1);
    const host = new URL(config.APP_ORIGIN).host;
    const body = ['GET', 'HEAD'].includes(req.method) ? undefined : Readable.toWeb(req);
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (v != null) headers.set(k, Array.isArray(v) ? v.join(', ') : v);
    headers.delete('cf-connecting-ip');
    if (env.TRUST_PROXY !== 'true') headers.delete('x-real-ip');
    else if (req.headers['x-forwarded-for']) headers.set('x-real-ip', String(req.headers['x-forwarded-for']).split(',')[0].trim());
    if (!headers.get('x-real-ip')) headers.set('x-real-ip', req.socket.remoteAddress || 'local');
    const out = await handle(new Request(`${proto}://${host}${req.url}`, { method: req.method, headers, body, duplex: 'half' }));
    const h = {};
    out.headers.forEach((v, k) => { h[k] = k === 'set-cookie' ? out.headers.getSetCookie() : v; });
    res.writeHead(out.status, h);
    res.end(out.body ? Buffer.from(await out.arrayBuffer()) : undefined);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain' });
    res.end('Something went wrong.');
  }
});
const port = Number(env.PORT || 3000);
server.listen(port, () => console.log(`Heardback is running on ${config.APP_ORIGIN} (port ${port})${demo ? ' in demo mode' : ''}`));
