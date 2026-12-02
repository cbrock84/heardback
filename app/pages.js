// HTML pages for the standalone app: the sample page with the widget, the reporter pages and the
// admin screens. Every value is escaped; no inline scripts or styles (the CSP forbids them).
import { KINDS, STATES, BUCKETS, PRIORITIES } from '../server/feedback-core.js';

export const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const when = v => (v ? esc(String(v).slice(0, 16).replace('T', ' ')) + ' UTC' : '');
const qs = o => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== '' && v != null)).toString();

export function layout({ title, body, nav = '', widget = '', app = 'Heardback' }) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · ${esc(app)}</title><link rel="stylesheet" href="/assets/app.css"><link rel="stylesheet" href="/assets/feedback.css"></head>
<body><header class="top"><a class="brand" href="/">${esc(app)}</a><nav>${nav}</nav></header><main>${body}</main>${widget}</body></html>`;
}

export function navFor(o) {
  const links = [['/', 'Sample page'], ['/feedback/mine/', 'Your feedback'], ['/feedback/known/', 'Known issues'], ['/feedback/roadmap/', 'Roadmap']];
  if (o.isAdmin) links.push(['/admin/feedback/board/', 'Board'], ['/admin/feedback/', 'All reports'], ['/admin/roadmap/', 'Admin roadmap']);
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
<p class="lede">This page stands in for your app. Press the <strong>?</strong> button at the bottom right to send feedback: draw on the screenshot, hide private parts, or point at an element.${o.demo ? ' Then open the <a href="/admin/feedback/board/">Board</a> to triage it, mark it Fixed, and see the email in the <a href="/outbox/">Outbox</a>.' : ''}</p>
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

const filterBar = (action, f, extra = '') => `<form method="get" action="${action}" class="filters">${extra}
<input name="q" value="${esc(f.q)}" placeholder="Search" maxlength="100" aria-label="Search">
<select name="kind" aria-label="Type"><option value="">Any type</option>${Object.entries(KINDS).map(([k, t]) => `<option value="${k}"${f.kind === k ? ' selected' : ''}>${t}</option>`).join('')}</select>
<select name="priority" aria-label="Priority"><option value="">Any priority</option>${Object.entries(PRIORITIES).map(([p, t]) => `<option value="${p}"${f.priority === p ? ' selected' : ''}>${t}</option>`).join('')}</select>
<input name="tag" value="${esc(f.tag)}" placeholder="Tag" maxlength="24" aria-label="Tag"><input name="assignee" value="${esc(f.assignee)}" placeholder="Assignee, me or none" aria-label="Assignee">
<button class="btn secondary">Filter</button></form>`;

export function adminListPage(d) {
  return `<h1>All reports</h1><p><a href="/admin/feedback/feedback.csv">Download CSV</a></p>
<p class="tabs"><a href="?${qs({ ...d.filters, status: '' })}"${!d.status ? ' aria-current="page"' : ''}>All</a>${Object.entries(STATES).map(([s, t]) => `<a href="?${qs({ ...d.filters, status: s })}"${d.status === s ? ' aria-current="page"' : ''}>${t} (${d.counts[s] || 0})</a>`).join('')}</p>
${filterBar('/admin/feedback/', d.filters, d.status ? `<input type="hidden" name="status" value="${esc(d.status)}">` : '')}
<table><thead><tr><th>#</th><th>When</th><th>From</th><th>Type</th><th>Page</th><th>What they wrote</th><th>Shot</th><th>State</th></tr></thead><tbody>${d.rows.map(r =>
  `<tr><td><a href="/admin/feedback/${Number(r.id)}/">#${Number(r.id)}</a></td><td>${when(r.created_at)}</td><td>${esc(r.email)}</td><td>${esc(KINDS[r.kind])}</td><td>${esc(r.page)}</td><td>${esc(String(r.comment).slice(0, 140))}</td><td>${r.shot_key ? 'Yes' : ''}</td><td>${esc(STATES[r.status])}${r.priority ? ` <span class="prio prio-${esc(r.priority)}">${esc(r.priority)}</span>` : ''}</td></tr>`).join('') || '<tr><td colspan="8" class="muted">No reports match.</td></tr>'}</tbody></table>`;
}

export function boardPage(d, back) {
  return `<h1>Board</h1>${filterBar('/admin/feedback/board/', d.filters)}<div class="board">${d.columns.map(c => `<section class="col"><h2>${esc(c.label)} <span class="muted">${c.cards.length}</span></h2>${c.cards.map(r =>
    `<article class="card"><a href="/admin/feedback/${Number(r.id)}/">#${Number(r.id)}</a> <span class="muted">${esc(KINDS[r.kind])}</span>${r.priority ? ` <span class="prio prio-${esc(r.priority)}">${esc(r.priority)}</span>` : ''}${r.dupes ? ` <span class="badge">+${Number(r.dupes)}</span>` : ''}
<p>${esc(r.title || String(r.comment).slice(0, 120))}</p>${r.tags.length ? `<p>${r.tags.map(t => `<span class="tag">${esc(t)}</span>`).join(' ')}</p>` : ''}${r.assignee ? `<p class="muted">${esc(r.assignee)}</p>` : ''}
<form method="post" action="/admin/feedback/${Number(r.id)}/move" class="move"><input type="hidden" name="back" value="${esc(back)}"><select name="status" aria-label="Move #${Number(r.id)}">${Object.entries(STATES).map(([s, t]) => `<option value="${s}"${s === r.status ? ' selected' : ''}>${t}</option>`).join('')}</select><button class="btn-small secondary">Move</button></form></article>`).join('')}</section>`).join('')}</div>`;
}

export function detailPage(d, o) {
  const r = d.report, el = d.element, msg = o.query;
  const notes = [msg.get('saved') && 'Saved.', msg.get('notice') && `Reporter: ${msg.get('notice')}.`, msg.get('merged') && `Merged #${Number(msg.get('merged'))} into this report.`, msg.get('unmerged') && 'Unmerged.', msg.get('linked') && 'Added to the roadmap.',
    msg.get('e') === 'note' && 'Write what changed before marking it Fixed.', msg.get('e') === 'image' && 'The after screenshot must be a PNG, JPEG or WebP under 5 MB.', msg.get('e') === 'merge' && 'Pick another report to merge into.', msg.get('e') === 'road' && 'Give the roadmap item a title.'].filter(Boolean);
  const pin = el?.box && el.shot_w ? `<svg class="pin" viewBox="0 0 ${Number(el.shot_w)} ${Number(el.shot_h)}" preserveAspectRatio="none" aria-hidden="true"><rect x="${Number(el.box.x)}" y="${Number(el.box.y)}" width="${Number(el.box.w)}" height="${Number(el.box.h)}"/></svg>` : '';
  const opt = (name, cur, list) => list.map(([v, t]) => `<option value="${esc(v)}"${String(cur ?? '') === v ? ' selected' : ''}>${esc(t)}</option>`).join('');
  return `<p><a href="/admin/feedback/board/">← Board</a></p><h1>Feedback #${Number(r.id)}</h1>${notes.map(n => `<p class="note">${esc(n)}</p>`).join('')}
<div class="detail"><div>
<dl class="facts"><dt>State</dt><dd>${esc(STATES[r.status])}</dd><dt>From</dt><dd>${esc(r.email)}</dd><dt>When</dt><dd>${when(r.created_at)}</dd><dt>Type</dt><dd>${esc(KINDS[r.kind])}</dd>
${r.notice_result ? `<dt>Reporter told</dt><dd>${esc(r.notice_result)}${r.seen_at ? ', opened' : ''}</dd>` : ''}<dt>Page</dt><dd>${esc(r.page)}</dd><dt>Screen</dt><dd>${esc(r.viewport)}</dd><dt>Browser</dt><dd>${esc(r.agent)}</dd>
${el ? `<dt>Element</dt><dd><code>${esc(el.selector)}</code>${el.text ? ` (${esc(el.text)})` : ''}</dd>` : ''}</dl>
<h2>What they wrote</h2><p class="pre">${esc(r.comment)}</p>
${d.errors.length ? `<h2>Errors on the page</h2><ul>${d.errors.map(e => `<li><code>${esc(e)}</code></li>`).join('')}</ul>` : ''}
${d.trail.length ? `<h2>What they did before sending</h2><ol>${d.trail.map(t => `<li>${esc(typeof t === 'string' ? t : `${t.type || ''} ${t.text || t.path || ''}`)}</li>`).join('')}</ol>` : ''}
${r.shot_key ? `<figure class="shot"><img src="/admin/feedback/${Number(r.id)}/shot" alt="Screenshot from the reporter">${pin}</figure>` : ''}
<h2>Hand off</h2><textarea readonly rows="8" class="handoff">${esc(d.handoff)}</textarea>${d.issueUrl ? `<p><a href="${esc(d.issueUrl)}" rel="noopener" target="_blank">Open as issue</a></p>` : ''}
</div><div>
<form method="post" enctype="multipart/form-data" class="panel"><h2>Triage</h2>
<label>State<select name="status">${opt('status', r.status, Object.entries(STATES))}</select></label>
<label>Priority<select name="priority"><option value="">None</option>${opt('priority', r.priority, Object.entries(PRIORITIES))}</select></label>
<label>Tags<input name="tags" value="${esc(d.tags.join(', '))}" placeholder="comma separated"></label>
<label>Assignee<input name="assignee" value="${esc(r.assignee)}" placeholder="email"></label>
<label>Known issues line<input name="title" value="${esc(r.title)}" maxlength="140"></label>
<label>Staff note<textarea name="staff_note" rows="3" maxlength="2000">${esc(r.staff_note)}</textarea><span class="hint">Reporters don’t see it.</span></label>
${d.noticesOn ? `<label>What changed<textarea name="change_note" rows="3" maxlength="2000">${esc(r.change_note)}</textarea><span class="hint">The reporter sees this. Set the state to Fixed and save: they get an email and a line at the top of the page.</span></label>
<label>Where to see it<input name="change_link" value="${esc(r.change_link)}" placeholder="/projects/214"></label>
<label>Fix or new feature<select name="change_kind"><option value="">Choose</option>${opt('change_kind', r.change_kind, [['fix', 'Fix'], ['feature', 'New feature']])}</select></label>
<label>How to use it (one step per line)<textarea name="change_steps" rows="3">${esc(d.steps.join('\n'))}</textarea></label>
<label>After screenshot<input type="file" name="after" accept="image/png,image/jpeg,image/webp"></label>` : ''}
<button class="btn">Save</button>${r.updated_by ? `<p class="hint">Last changed by ${esc(r.updated_by)}, ${when(r.updated_at)}</p>` : ''}</form>
<form method="post" class="panel">${d.primary ? `<p>Merged into <a href="/admin/feedback/${Number(d.primary.id)}/">#${Number(d.primary.id)}</a></p><input type="hidden" name="action" value="unmerge"><button class="btn secondary">Unmerge</button>`
  : `<h2>Merge</h2>${d.duplicates.length ? `<p>Merged here: ${d.duplicates.map(x => `<a href="/admin/feedback/${Number(x.id)}/">#${Number(x.id)}</a>`).join(', ')}</p>` : ''}<input type="hidden" name="action" value="merge"><label>Merge into #<input name="into" inputmode="numeric" pattern="[0-9]+"></label><button class="btn secondary">Merge</button>`}</form>
${o.roadmapWrites ? `<form method="post" class="panel"><h2>Add to roadmap</h2><input type="hidden" name="action" value="roadmap"><label>Existing item<select name="road_item"><option value="">New item</option>${d.roadmapItems.map(i => `<option value="${Number(i.id)}">${esc(i.title)}</option>`).join('')}</select></label><label>New item title<input name="road_title" maxlength="140"></label><button class="btn secondary">Add</button></form>` : ''}
</div></div>`;
}

export function adminRoadmapPage(items, o) {
  return `<h1>Admin roadmap</h1>${o.roadmapWrites ? '' : '<p class="note">Changing the roadmap is turned off in the demo, because the roadmap is shared by every visitor.</p>'}
<table><thead><tr><th>Item</th><th>Bucket</th><th>Audience</th><th></th></tr></thead><tbody>${items.map(i => `<tr><td>${esc(i.title)}</td><td>${esc(BUCKETS[i.bucket])}</td><td>${esc(i.audience)}</td><td>${o.roadmapWrites && i.bucket !== 'shipped'
  ? `<form method="post" class="inline"><input type="hidden" name="action" value="ship"><input type="hidden" name="item" value="${Number(i.id)}"><input name="note" placeholder="What shipped" aria-label="What shipped"><button class="btn-small">Ship</button></form>` : ''}</td></tr>`).join('')}</tbody></table>
${o.roadmapWrites ? `<form method="post" class="panel"><h2>New item</h2><input type="hidden" name="action" value="add"><label>Title<input name="title" required maxlength="140"></label><label>Description<textarea name="description" rows="2" maxlength="600"></textarea></label><label>Bucket<select name="bucket">${Object.entries(BUCKETS).filter(([b]) => b !== 'shipped').map(([b, t]) => `<option value="${b}">${t}</option>`).join('')}</select></label><button class="btn">Add</button></form>` : ''}`;
}

export function outboxPage(rows) {
  return `<h1>Outbox</h1><p class="lede">In the demo, email is never sent. Everything Heardback would have emailed you shows up here instead.</p>${rows.map(m =>
    `<article class="panel mail"><p class="muted">${when(m.created_at)} · to ${esc(m.to_addr)}</p><h2>${esc(m.subject)}</h2><div class="pre">${esc(m.body)}</div></article>`).join('') || '<p class="muted">Nothing yet. Send feedback, then mark it Fixed with a What changed note.</p>'}`;
}

export const notFound = () => '<h1>Not found</h1><p><a href="/">Back to the sample page</a></p>';
