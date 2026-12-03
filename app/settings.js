// Branding and settings kept in the database (hb_settings), editable on /admin/settings/.
// Environment variables give the starting values; saved settings win, and an empty field goes back
// to the starting value (the form shows it as the placeholder).

import { originList } from './embed.js';

export const LOGO_BYTES = 512 * 1024;
const HEX = /^#[0-9a-f]{6}$/i;
const EMAIL = /^[^\s@<>"]{1,64}@[^\s@<>"]{1,250}\.[a-z]{2,}$/i;

export const FIELDS = {
  brand_name:    { label: 'Product name', max: 60, help: 'Shown in the admin sidebar, page titles and every email.' },
  brand_color:   { label: 'Brand color', help: 'Buttons, links and highlights in the admin and in emails. Text on it switches between white and black for contrast.' },
  email_from:    { label: 'Sender name', max: 60, help: 'The name people see in their inbox. The address comes from your mail setup.' },
  email_sign:    { label: 'Email sign-off', max: 120, help: 'The last line of every email, for example "The Acme team".' },
  support_email: { label: 'Support email', max: 320, help: 'Offered in the "something still not right?" line of the fixed email. Leave empty to leave it out.' },
  email_footer:  { label: 'Email footer', max: 300, help: 'Small print under every email: your company name, address, or a link to your help center.' },
  embed_origins: { label: 'Sites that may send feedback', max: 2000, help: 'The addresses of the sites where you added the install snippet, one per line, for example https://app.example.com. Reports from any other site are refused.' },
  webhook_url:   { label: 'New report webhook', max: 500, help: 'Each new report is POSTed here as JSON with a "text" line, so a Slack or Teams incoming webhook works as is. Leave empty to turn it off.' },
};

const clean = (k, v) => {
  v = String(v ?? '').trim();
  if (k === 'brand_color') return HEX.test(v) ? v.toLowerCase() : '';
  if (k === 'support_email') return EMAIL.test(v) ? v.toLowerCase() : '';
  if (k === 'embed_origins') return originList(v).join('\n').slice(0, 2000);
  if (k === 'webhook_url') { try { const u = new URL(v); return u.protocol === 'https:' ? u.href.slice(0, 500) : ''; } catch { return ''; } }
  return v.replace(/[\r\n]+/g, ' ').slice(0, FIELDS[k]?.max || 200);
};

/** Settings for a scope, with defaults from config. */
export async function loadSettings(db, scope, cfg = {}) {
  const rows = await db.all('SELECT k, v FROM hb_settings WHERE scope = ?', [scope]).catch(() => []);
  const s = Object.fromEntries(rows.map(r => [r.k, r.v]));
  const name = s.brand_name || cfg.APP_NAME || 'Heardback';
  return {
    brand_name: name,
    brand_color: s.brand_color || (HEX.test(cfg.BRAND_COLOR || '') ? cfg.BRAND_COLOR : '#4f46e5'),
    email_from: s.email_from || name,
    email_sign: s.email_sign || cfg.TEAM_SIGNATURE || `The ${name} team`,
    support_email: s.support_email || cfg.SUPPORT_EMAIL || '',
    email_footer: s.email_footer ?? '',
    webhook_url: s.webhook_url ?? '',
    embed_origins: s.embed_origins ?? '',
    logo_key: s.logo_key || '',
    logo_v: s.logo_v || '',
    saved: s, // what was typed; empty fields fall back to the values above
  };
}

export async function saveSettings(db, scope, form) {
  for (const k of Object.keys(FIELDS)) {
    if (!form.has(k)) continue;
    await db.run(`INSERT INTO hb_settings (scope, k, v) VALUES (?, ?, ?) ON CONFLICT (scope, k) DO UPDATE SET v = excluded.v`, [scope, k, clean(k, form.get(k))]);
  }
}
export const setSetting = (db, scope, k, v) => db.run(`INSERT INTO hb_settings (scope, k, v) VALUES (?, ?, ?) ON CONFLICT (scope, k) DO UPDATE SET v = excluded.v`, [scope, k, v]);

/** Readable text on a color (WCAG relative luminance), and a soft tint of it. */
export function palette(hex) {
  const n = parseInt(hex.slice(1), 16), rgb = [n >> 16, (n >> 8) & 255, n & 255];
  const lin = c => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const L = 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
  const on = (1.05) / (L + 0.05) >= (L + 0.05) / 0.05 ? '#ffffff' : '#111827';
  const mix = (t, w) => '#' + rgb.map(c => Math.round(c * t + w * (1 - t)).toString(16).padStart(2, '0')).join('');
  return { primary: hex, on, tint: mix(0.1, 255), tintLine: mix(0.25, 255), ink: L > 0.4 ? mix(0.55, 0) : hex, darkTint: mix(0.22, 17), darkInk: mix(0.55, 255) };
}

/** The settings as kit config, so the emails pick them up. */
export const asConfig = (s, origin) => ({
  APP_NAME: s.brand_name, TEAM_SIGNATURE: s.email_sign, SUPPORT_EMAIL: s.support_email, EMAIL_ACCENT: s.brand_color,
  EMAIL_FOOTER: s.email_footer, EMAIL_LOGO_URL: s.logo_key ? `${origin}/brand/logo?v=${s.logo_v}` : '',
});

/** A kit context with the saved branding applied: config for the email wording, the sender name on each message. */
export function branded(ctx, s, origin) {
  const send = ctx.email.send.bind(ctx.email);
  return { ...ctx, config: { ...ctx.config, ...asConfig(s, origin) }, email: { send: m => send({ ...m, fromName: s.email_from }) } };
}
/** For scheduled jobs (no request): the global branding. */
export const brandedJobCtx = async ctx => branded(ctx, await loadSettings(ctx.db, 'global', ctx.config), ctx.config.APP_ORIGIN || '');
