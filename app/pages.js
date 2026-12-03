// HTML pages for the standalone app: the sample page with the widget and the reporter pages
// (the admin screens are in admin.js). Every value is escaped; no inline scripts or styles (the CSP forbids them).
import { STATES, BUCKETS } from '../server/feedback-core.js';

export const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const when = v => (v ? esc(String(v).slice(0, 16).replace('T', ' ')) + ' UTC' : '');


export function layout({ title, body, nav = '', widget = '', app = 'Heardback' }) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · ${esc(app)}</title><link rel="stylesheet" href="/assets/app.css"><link rel="stylesheet" href="/assets/feedback.css"></head>
<body><header class="top"><a class="brand" href="/">${esc(app)}</a><nav>${nav}</nav></header><main>${body}</main>${widget}</body></html>`;
}

export function navFor(o) {
  const links = [['/', 'Sample page'], ['/feedback/mine/', 'Your feedback'], ['/feedback/known/', 'Known issues'], ['/feedback/roadmap/', 'Roadmap']];
  if (o.isAdmin) links.push(['/admin/', 'Admin']);
  if (o.demo) links.push(['/outbox/', 'Outbox']);
  const out = o.signedIn ? (o.demo ? '' : '<form method="post" action="/signout" class="inline"><button class="link">Sign out</button></form>') : '<a href="/signin">Sign in</a>';
  return links.map(([h, t]) => `<a href="${h}">${t}</a>`).join('') + out;
}

/** The widget markup from client/widget.html, filled in. */
export function widget(o) {
  const base = '/feedback';
  const strip = o.strip?.showStrip ? `<div class="fb-strip" role="note"><span class="badge info">Beta</span><span>You’re testing ${esc(o.app)}. Use the <strong>?</strong> button to tell us what works and what doesn’t.</span><a href="${base}/known/">Known issues</a><a href="${base}/roadmap/">Roadmap</a>
<form method="post" action="${base}/hide" class="fb-strip-close"><input type="hidden" name="what" value="strip"><input type="hidden" name="back" value="${esc(o.strip.back)}"><button type="submit" class="fb-strip-x" aria-label="Hide for 30 days" title="Hide for 30 days">×</button></form></div>` : '';
  const fixed = o.strip?.fixedIds?.length ? `<div class="fb-strip fb-fixed" role="status"><span class="badge ok">Fixed</span><span>Your feedback #${o.strip.fixedIds.map(Number).join(', #')} is in.</span><a href="${base}/mine/${Number(o.strip.fixedIds[0])}/">See what changed</a>
<form method="post" action="${base}/hide" class="fb-strip-close"><input type="hidden" name="what" value="fixed"><input type="hidden" name="back" value="${esc(o.strip.back)}"><button type="submit" class="fb-strip-x" aria-label="Hide until the next fix" title="Hide until the next fix">×</button></form></div>` : '';
  return { strips: fixed + strip, html: o.template.replaceAll('{base}', base).replaceAll('{known}', `${base}/known/`).replaceAll('{roadmap}', `${base}/roadmap/`) };
}

export function samplePage(o) {
  return `<h1>Sample project board</h1>
<p class="lede">This page stands in for your app. Press the <strong>?</strong> button at the bottom right to send feedback: draw on the screenshot, hide private parts, or point at an element.${o.demo ? ' Then open the <a href="/admin/">Admin</a> to triage it, mark it Fixed, and see the email in the <a href="/outbox/">Outbox</a>.' : ''}</p>
<section class="cards" data-testid="projects">
${[['214', 'Website refresh', 'Due Dec 12', 'On track'], ['215', 'Billing export', '', 'At risk'], ['216', 'Mobile sign-in', 'Due Jan 9', 'On track']].map(([id, name, due, st]) =>
  `<article class="card" data-testid="project-${id}"><h2>${name}</h2><p class="muted">Project ${id}</p><dl><dt>Due date</dt><dd>${due || '<span class="empty">(empty)</span>'}</dd><dt>Status</dt><dd>${st}</dd></dl><button type="button" class="btn secondary" aria-label="Open ${name}">Open</button></article>`).join('')}
</section>
<form class="panel" autocomplete="off"><h2>Account</h2><label>Name<input name="display_name" value="Sam Rivera"></label><label>Password<input type="password" name="password" value="hunter2hunter2"></label><label>Card number<input name="card_number" autocomplete="cc-number" value="4242 4242 4242 4242"></label><p class="hint">Password and card fields are blacked out in screenshots automatically.</p></form>`;
}

export function signinPage(o) {
  return `<h1>Sign in</h1><form method="post" action="/signin" class="panel"><label>Your email<input type="email" name="email" required maxlength="320" autocomplete="email"></label>
${o.adminLogin ? '<label>Admin password (optional)<input type="password" name="password" autocomplete="current-password"></label>' : ''}
<p class="hint">${esc(o.note || '')}</p>${o.error ? `<p class="error">${esc(o.error)}</p>` : ''}<button class="btn">Continue</button></form>`;
}

export function setupPage(o) {
  return `<h1>Set up Heardback</h1><form method="post" action="/setup" class="panel"><p class="hint">You are the first person here, so you choose the admin password. Anyone with it can open the admin.</p>
<label>Your email<input type="email" name="email" required maxlength="320" autocomplete="email" value="${esc(o.email || '')}"></label>
<label>Admin password<input type="password" name="password" required minlength="10" autocomplete="new-password"></label>
${o.error ? `<p class="error">${esc(o.error)}</p>` : ''}<button class="btn">Finish setup</button></form>`;
}

export function knownPage(d) {
  const li = r => `<li>#${Number(r.id)} ${esc(r.text)} <span class="muted">${esc(r.page)}</span></li>`;
  return `<h1>Known issues</h1>${d.known.length ? `<ul>${d.known.map(li).join('')}</ul>` : '<p class="muted">Nothing known right now.</p>'}
<h2>Fixed recently</h2>${d.fixed.length ? `<ul>${d.fixed.map(li).join('')}</ul>` : '<p class="muted">Nothing yet.</p>'}`;
}

export function roadmapPage(d) {
  return `<h1>Roadmap</h1><div class="cols">${Object.entries(BUCKETS).map(([b, label]) => `<section><h2>${label}</h2>${(d[b] || []).map(i =>
    `<article class="card"><h3>${esc(i.title)}</h3>${i.description ? `<p>${esc(i.description)}</p>` : ''}</article>`).join('') || '<p class="muted">Nothing here.</p>'}</section>`).join('')}</div>`;
}

export function minePage(rows) {
  return `<h1>Your feedback</h1>${rows.length ? `<table><thead><tr><th>#</th><th>When</th><th>Page</th><th>What you wrote</th><th>State</th></tr></thead><tbody>${rows.map(r =>
    `<tr><td><a href="/feedback/mine/${Number(r.id)}/">#${Number(r.id)}</a></td><td>${when(r.created_at)}</td><td>${esc(r.page)}</td><td>${esc(String(r.comment).slice(0, 120))}</td><td>${esc(STATES[r.status])}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">You haven’t sent any feedback yet. Use the ? button on any page.</p>'}`;
}

export function mineOnePage(d) {
  const r = d.report;
  return `<h1>Feedback #${Number(r.id)}</h1><p><span class="badge">${esc(STATES[r.status])}</span> ${when(r.created_at)} on ${esc(r.page)}</p>
${d.thanks ? `<p class="ok">${esc(d.thanks)}</p>` : ''}${r.change_note ? `<h2>What changed</h2><p>${esc(r.change_note)}</p>` : ''}
${d.steps.length ? `<h2>How to use it</h2><ol>${d.steps.map(s => `<li>${esc(s)}</li>`).join('')}</ol>` : ''}
<h2>What you wrote</h2><p class="pre">${esc(r.comment)}</p>
<div class="shots">${d.shots.map(([label, part]) => `<figure><img src="/feedback/mine/${Number(r.id)}/${part}" alt="${esc(label)}"><figcaption>${esc(label)}</figcaption></figure>`).join('')}</div>`;
}

export function outboxPage(rows) {
  return `<h1>Outbox</h1><p class="lede">In the demo, email is never sent. Everything Heardback would have emailed you shows up here instead.</p>${rows.map(m =>
    `<article class="panel mail"><p class="muted">${when(m.created_at)} · to ${esc(m.to_addr)}</p><h2>${esc(m.subject)}</h2><div class="pre">${esc(m.body)}</div></article>`).join('') || '<p class="muted">Nothing yet. Send feedback, then mark it Fixed with a What changed note.</p>'}`;
}

export const notFound = () => '<h1>Not found</h1><p><a href="/">Back to the sample page</a></p>';
