// Email for the standalone app: POST JSON to EMAIL_WEBHOOK_URL (your mail service or a small relay),
// or, with no URL set, write the message to the log. Returns true when the message was accepted.
/** "Name <address>" when a sender name is set and EMAIL_FROM is a bare address. */
const fromLine = (addr = '', name = '') => (name && addr && !addr.includes('<') ? `${String(name).replace(/["<>\r\n]/g, '')} <${addr}>` : addr);

export function webhookEmail(cfg, log = console.log) {
  return {
    send: async m => {
      if (!cfg.EMAIL_WEBHOOK_URL) { log(`[email] to=${m.to} subject=${JSON.stringify(m.subject)}\n${m.text}`); return true; }
      const res = await fetch(cfg.EMAIL_WEBHOOK_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(cfg.EMAIL_WEBHOOK_TOKEN ? { authorization: `Bearer ${cfg.EMAIL_WEBHOOK_TOKEN}` } : {}) },
        body: JSON.stringify({ from: fromLine(cfg.EMAIL_FROM, m.fromName), to: m.to, subject: m.subject, html: m.html, text: m.text }),
      }).catch(() => null);
      return !!res?.ok;
    },
  };
}

/** The settings the app reads from its environment, with the defaults for a standalone install. */
export function appConfig(vars) {
  return {
    FEEDBACK_ENABLED: 'true', FEEDBACK_FIXED_NOTICES_ENABLED: 'true', FEEDBACK_EMAIL_ENABLED: 'true', APP_NAME: 'Heardback',
    ...Object.fromEntries(Object.entries(vars).filter(([k, v]) => typeof v === 'string' && /^(FEEDBACK_|APP_|ADMIN_|GUIDE_|ISSUE_|STAFF_|EMAIL_|EMBED_|DEMO$|TRUSTED_EMAIL_HEADER$|TEAM_SIGNATURE$|SUPPORT_EMAIL$)/.test(k))),
  };
}

/** Split a migration file into statements (comments removed), for drivers that run one at a time. */
export const statements = sql => sql.replace(/--.*$/gm, '').split(';').map(x => x.trim()).filter(Boolean);
