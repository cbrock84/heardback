// Heardback injector: a Cloudflare Worker in front of your site that adds the Heardback snippet to
// every HTML page, so the ? button shows up with no change to the site's code.
//
// Settings (wrangler.jsonc "vars", or the dashboard): HEARDBACK_URL, the address of your Heardback
// app (for example https://feedback.example.com). Optional EXCLUDE: a regular expression of paths
// to leave alone (for example ^/(admin|checkout)).
// Then add a route for your site (Worker > Settings > Domains & Routes > Add > Route: www.example.com/*).

/** The page's Content-Security-Policy with the Heardback origin allowed where the widget needs it. */
export function allowInCsp(csp, origin) {
  if (!csp) return csp;
  const add = { 'default-src': origin, 'script-src': origin, 'script-src-elem': origin, 'style-src': origin, 'style-src-elem': origin,
    'connect-src': origin, 'img-src': `${origin} data: blob:` };
  return csp.split(';').map(x => x.trim()).filter(Boolean)
    .map(p => { const name = p.split(/\s+/)[0].toLowerCase(); return add[name] ? `${p} ${add[name]}` : p; }).join('; ');
}

export default {
  async fetch(request, env) {
    const res = await fetch(request);
    const origin = String(env.HEARDBACK_URL || '').replace(/\/+$/, '');
    const type = res.headers.get('content-type') || '';
    if (!origin || !type.includes('text/html') || request.method !== 'GET') return res;
    const path = new URL(request.url).pathname;
    if (env.EXCLUDE && new RegExp(env.EXCLUDE).test(path)) return res;

    const out = new HTMLRewriter().on('body', {
      element(el) { el.append(`<script src="${origin}/embed.js" async></script>`, { html: true }); },
    }).transform(res);
    const headers = new Headers(out.headers);
    for (const h of ['content-security-policy', 'content-security-policy-report-only']) {
      if (headers.get(h)) headers.set(h, allowInCsp(headers.get(h), origin));
    }
    return new Response(out.body, { status: out.status, statusText: out.statusText, headers });
  },
};
