// The guides file: when guides live with your docs, Heardback reads them from one file instead of the
// Guides page. Set its https address on the Guides page (or FEEDBACK_GUIDES_URL); the app re-reads it
// every hour and on "Sync now", and a docs repo's CI can push it instead (PUT /api/feedback/guides).
import { pullGuides, syncGuides } from '../server/feedback-server.js';
import { setSetting } from './settings.js';

const row = (db, k) => db.first("SELECT v FROM hb_settings WHERE scope = 'global' AND k = ?", [k]).catch(() => null);

/** { url, from: 'settings' | 'env' | '', last: { at, ok, error?, added, updated, removed, kept, skipped, via } | null } */
export async function guideSource(db, cfg) {
  const saved = (await row(db, 'guides_url'))?.v || '';
  let last = null;
  try { last = JSON.parse((await row(db, 'guides_sync'))?.v || 'null'); } catch { /* none yet */ }
  return { url: saved || cfg.FEEDBACK_GUIDES_URL || '', from: saved ? 'settings' : cfg.FEEDBACK_GUIDES_URL ? 'env' : '', last };
}

const record = (db, r, via) => setSetting(db, 'global', 'guides_sync', JSON.stringify({ at: new Date().toISOString(), via, ...r }));

/** Read the guides file from its address now. Null when no address is set. */
export async function syncGuideSource(ctx, db, cfg, via = 'schedule') {
  const { url } = await guideSource(db, cfg);
  if (!url) return null;
  const r = await pullGuides(ctx, url);
  await record(db, r, via);
  return r;
}

/** A pushed guides file (the review API). */
export async function pushGuideFile(ctx, db, text) {
  const r = await syncGuides(ctx, text, 'pushed file');
  await record(db, r, 'push');
  return r;
}
