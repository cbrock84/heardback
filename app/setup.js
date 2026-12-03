// First run with nothing configured: the signing secret is generated and kept in the database, and
// the first person to open /setup chooses the admin password. ADMIN_PASSWORD and APP_SECRET, when
// set, still win, and /setup is then off.

const SYS = 'system';
const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
const get = async (db, k) => (await db.first('SELECT v FROM hb_settings WHERE scope = ? AND k = ?', [SYS, k]).catch(() => null))?.v || '';

let cached = '';
/** The generated APP_SECRET: created once, by whichever request gets there first. */
export async function appSecret(db) {
  if (cached) return cached;
  let v = await get(db, 'app_secret');
  if (!v) {
    await db.run('INSERT INTO hb_settings (scope, k, v) VALUES (?, ?, ?) ON CONFLICT (scope, k) DO NOTHING', [SYS, 'app_secret', hex(crypto.getRandomValues(new Uint8Array(32)))]);
    v = await get(db, 'app_secret');
  }
  return (cached = v);
}
export const forgetSecret = () => { cached = ''; }; // tests

/** Admin password chosen on /setup: '' when none, else "pbkdf2$iterations$salt$hash". */
export const adminSetup = db => get(db, 'admin_password');

const ITER = 100000;
async function derive(pw, salt, iter) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: new TextEncoder().encode(salt), iterations: iter }, key, 256));
}
export async function hashPassword(pw) {
  const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
  return `pbkdf2$${ITER}$${salt}$${await derive(pw, salt, ITER)}`;
}
export async function checkPassword(pw, stored) {
  const [alg, iter, salt, want] = String(stored || '').split('$');
  if (alg !== 'pbkdf2' || !want) return false;
  const got = await derive(String(pw), salt, Number(iter) || ITER);
  let d = got.length ^ want.length;
  for (let i = 0; i < Math.max(got.length, want.length); i++) d |= (got.charCodeAt(i) || 0) ^ (want.charCodeAt(i) || 0);
  return d === 0;
}

/** Claim the admin password once. Returns false when someone already did. */
export async function claimAdmin(db, email, pw) {
  const r = await db.run('INSERT INTO hb_settings (scope, k, v) VALUES (?, ?, ?) ON CONFLICT (scope, k) DO NOTHING', [SYS, 'admin_password', await hashPassword(pw)]);
  if (!r.changes) return false;
  await db.run('INSERT INTO hb_settings (scope, k, v) VALUES (?, ?, ?) ON CONFLICT (scope, k) DO UPDATE SET v = excluded.v', [SYS, 'admin_email', email]);
  return true;
}
