// Admin screens: a dashboard shell (sidebar, top bar), overview, board, reports list with bulk
// edits, report detail, roadmap, and settings (branding, email, webhook). Field help lives in
// "i" hovers, not under the fields. Every value is escaped; no inline scripts or styles.
import { KINDS, KIND_SHORT, STATES, BUCKETS, PRIORITIES, guideStepsText } from '../server/feedback-core.js';
import { esc } from './pages.js';
import { FIELDS } from './settings.js';

const when = v => (v ? esc(String(v).slice(0, 16).replace('T', ' ')) : '');
const ago = v => {
  if (!v) return '';
  const m = Math.round((Date.now() - Date.parse(v)) / 6e4);
  const t = m < 1 ? 'just now' : m < 60 ? `${m}m ago` : m < 1440 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`;
  return `<time datetime="${esc(v)}" title="${when(v)} UTC">${t}</time>`;
};
const qs = o => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== '' && v != null)).toString();
const initial = email => esc((String(email || '').match(/[a-z]/i)?.[0] || '?').toUpperCase());

const ICON = {
  overview: '<path d="M3 13h8V3H3zM13 21h8V11h-8zM3 21h8v-6H3zM13 3v6h8V3z"/>',
  board: '<rect x="3" y="4" width="5" height="16" rx="1"/><rect x="10" y="4" width="5" height="10" rx="1"/><rect x="17" y="4" width="4" height="13" rx="1"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
  roadmap: '<path d="M9 4 3 6v14l6-2 6 2 6-2V4l-6 2-6-2zM9 4v14M15 6v14"/>',
  guides: '<circle cx="12" cy="12" r="9"/><path d="M9.6 9.2a2.5 2.5 0 1 1 3.4 2.3c-.6.3-1 .9-1 1.6v.4M12 17h.01"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  outbox: '<path d="M4 4h16v16H4z"/><path d="m4 7 8 6 8-6"/>',
  app: '<path d="M14 3h7v7M10 14 21 3M21 14v7H3V3h7"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>',
  copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"/>',
};
const icon = (name, cls = 'ico') => `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICON[name]}</svg>`;

/** The "i" hover: shows on hover and keyboard focus; screen readers get the text as the label. */
export const info = text => `<span class="i" tabindex="0" role="img" aria-label="${esc(text)}"><span aria-hidden="true">i</span><span class="tip" aria-hidden="true">${esc(text)}</span></span>`;
const field = (label, help, control) => `<label class="field"><span class="lbl">${esc(label)}${help ? info(help) : ''}</span>${control}</label>`;

const STATE_CLS = { new: 'blue', known: 'amber', planned: 'violet', fixed: 'green', closed: 'gray' };
const pill = st => `<span class="pill ${STATE_CLS[st] || 'gray'}">${esc(STATES[st] || st)}</span>`;
const prio = p => (p ? `<span class="prio prio-${esc(p)}" title="${esc(PRIORITIES[p])}">${esc(p.toUpperCase())}</span>` : '');
const tags = t => (t || []).map(x => `<span class="tag">${esc(x)}</span>`).join('');

export function shell(o) {
  const nav = [['overview', '/admin/', 'Overview'], ['board', '/admin/feedback/board/', 'Board'], ['list', '/admin/feedback/', 'Reports'], ['roadmap', '/admin/roadmap/', 'Roadmap'], ['guides', '/admin/guides/', 'Guides'], ['settings', '/admin/settings/', 'Settings']];
  if (o.demo) nav.push(['outbox', '/outbox/', 'Outbox']);
  const b = o.brand;
  const logo = b.logo_key ? `<img src="/brand/logo?v=${esc(b.logo_v)}" alt="" class="logo">` : `<span class="mark" aria-hidden="true">${esc(b.brand_name.charAt(0).toUpperCase())}</span>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(o.title)} · ${esc(b.brand_name)}</title><link rel="stylesheet" href="/assets/admin.css"><link rel="stylesheet" href="/brand.css?v=${esc(o.brandVersion)}"><script type="module" src="/assets/admin.js"></script></head>
<body class="admin"><div class="shell">
<aside class="side"><a class="brand" href="/admin/">${logo}<span>${esc(b.brand_name)}</span></a>
<nav aria-label="Admin">${nav.map(([ic, href, label]) => `<a href="${href}"${o.active === ic ? ' aria-current="page"' : ''}>${icon(ic)}<span>${label}</span>${ic === 'board' && o.newCount ? `<span class="count">${Number(o.newCount)}</span>` : ''}</a>`).join('')}</nav>
<div class="side-foot"><a href="/">${icon('app')}<span>Open sample page</span></a><div class="me"><span class="avatar">${initial(o.email)}</span><span class="who">${esc(o.email)}</span></div>
${o.demo ? '<p class="demo-note">Demo sandbox. Deleted an hour after you arrived.</p>' : '<form method="post" action="/signout"><button class="link">Sign out</button></form>'}</div></aside>
<div class="main"><header class="bar"><div><p class="crumb">${o.crumb || ''}</p><h1>${esc(o.title)}</h1></div>
${['list', 'board'].includes(o.active) && o.viewQs != null ? `<nav class="seg" aria-label="View"><a href="/admin/feedback/${esc(o.viewQs)}"${o.active === 'list' ? ' aria-current="page"' : ''}>${icon('list')}<span>List</span></a><a href="/admin/feedback/board/${esc(o.viewQs)}"${o.active === 'board' ? ' aria-current="page"' : ''}>${icon('board')}<span>Board</span></a></nav>` : ''}
<form class="search" method="get" action="/admin/feedback/" role="search">${icon('search')}<input name="q" placeholder="Search reports" aria-label="Search reports" value="${esc(o.q || '')}"><button type="button" class="kbd" data-cmd aria-label="Open the command menu" title="Command menu">Ctrl K</button></form>${o.actions || ''}</header>
${o.flash ? `<div class="flash ${o.flash.kind || ''}" role="status">${esc(o.flash.text)}</div>` : ''}
<div class="content">${o.body}</div></div></div>
<datalist id="people">${['me', ...(o.people || [])].map(p => `<option value="${esc(p)}">`).join('')}</datalist>
<dialog class="cmd" aria-label="Command menu"><div class="cmd-in">${icon('search')}<input type="text" role="combobox" aria-expanded="true" aria-controls="cmd-list" aria-autocomplete="list" placeholder="Jump to a page, a report number, or search" autocomplete="off" spellcheck="false"></div>
<ul id="cmd-list" role="listbox" aria-label="Commands"></ul><p class="cmd-foot"><span><kbd>↑</kbd><kbd>↓</kbd> Move</span><span><kbd>↵</kbd> Open</span><span><kbd>Esc</kbd> Close</span><button type="button" class="link" data-keys>All shortcuts <kbd>?</kbd></button></p></dialog>
<dialog class="keys" aria-label="Keyboard shortcuts"><h2>Keyboard shortcuts</h2><dl>
<dt><kbd data-mod>Ctrl</kbd><kbd>K</kbd> or <kbd>/</kbd></dt><dd>Command menu: pages, a report number, search</dd>
<dt><kbd>j</kbd> <kbd>k</kbd></dt><dd>Next and previous report on the list or the board</dd>
<dt><kbd>↵</kbd> or <kbd>o</kbd></dt><dd>Open the report</dd>
<dt><kbd>e</kbd></dt><dd>Edit: jump to triage</dd>
<dt><kbd>1</kbd> to <kbd>5</kbd></dt><dd>Set the state: New, Known issue, On the roadmap, Fixed, Closed</dd>
<dt><kbd>x</kbd></dt><dd>Select the report for a bulk edit</dd>
<dt>Shift-click</dt><dd>Select a range of reports</dd>
<dt><kbd>Alt</kbd><kbd>←</kbd> <kbd>→</kbd></dt><dd>Move a focused board card to the next column</dd>
<dt><kbd>?</kbd></dt><dd>This list</dd></dl><form method="dialog"><button class="btn ghost sm">Close</button></form></dialog></body></html>`;
}

// ---- Overview ----

export function overviewPage(d) {
  const max = Math.max(1, ...d.trend.map(t => t.n));
  const kpi = (label, value, help, sub = '') => `<div class="kpi"><p class="kpi-l">${esc(label)}${info(help)}</p><p class="kpi-v">${value}</p>${sub ? `<p class="kpi-s">${sub}</p>` : ''}</div>`;
  return `<section class="kpis">
${kpi('New this week', d.newWeek, 'Reports received in the last 7 days.', d.newPrev != null ? `${d.newPrev} the week before` : '')}
${kpi('Open', d.open, 'New, Known issue and On the roadmap, not counting merged duplicates.')}
${kpi('Median days to fix', d.medianDays == null ? '–' : d.medianDays, 'From report to Fixed, for reports fixed in the last 90 days.')}
${kpi('Reporters told', d.told, 'People who heard their report shipped in the last 30 days, by email or the in-app banner.')}
</section>
<section class="grid2">
<div class="card"><div class="card-h"><h2>Reports, last 30 days</h2></div><div class="chart" role="img" aria-label="Reports per day for the last 30 days">${d.trend.map(t =>
  `<span class="bar-c" title="${esc(t.day)}: ${t.n}"><span class="bar-f" data-h="${Math.round((t.n / max) * 100)}"></span></span>`).join('')}</div><div class="chart-x"><span>${esc(d.trend[0]?.day.slice(5) || '')}</span><span>Today</span></div></div>
<div class="card"><div class="card-h"><h2>By state</h2></div><ul class="states">${Object.entries(STATES).map(([s, t]) =>
  `<li><a href="/admin/feedback/?status=${s}">${pill(s)}<span class="n">${d.counts[s] || 0}</span></a></li>`).join('')}</ul></div>
</section>
<section class="card"><div class="card-h"><h2>Latest reports</h2><a href="/admin/feedback/">View all</a></div>${reportTable(d.latest, { compact: true })}</section>`;
}

// ---- Reports list ----

function reportTable(rows, o = {}) {
  if (!rows.length) return '<div class="empty"><p>No reports match.</p></div>';
  return `<div class="table-wrap"><table class="table"><thead><tr>${o.bulk ? '<th class="chk"><input type="checkbox" data-check-all aria-label="Select all"></th>' : ''}<th>#</th><th>Report</th><th>From</th><th>State</th><th>Received</th></tr></thead><tbody>${rows.map(r =>
    `<tr>${o.bulk ? `<td class="chk"><input type="checkbox" name="ids" value="${Number(r.id)}" form="bulk" aria-label="Select #${Number(r.id)}"></td>` : ''}<td class="id"><a href="/admin/feedback/${Number(r.id)}/">#${Number(r.id)}</a></td>
<td class="rep"><a href="/admin/feedback/${Number(r.id)}/">${esc(r.title || String(r.comment).slice(0, 110))}</a><span class="meta"><span class="kind kind-${esc(r.kind)}">${esc(KIND_SHORT[r.kind] || r.kind)}</span><span class="path">${esc(r.page)}</span>${r.shot_key ? '<span class="has">Screenshot</span>' : ''}${r.dupes ? `<span class="has">+${Number(r.dupes)} merged</span>` : ''}</span>${o.compact ? '' : `<span class="meta">${prio(r.priority)}${tags(r.tags)}</span>`}</td>
<td class="from"><span class="avatar sm">${initial(r.email)}</span><span>${esc(r.email)}</span></td><td>${pill(r.status)}</td><td class="when">${ago(r.created_at)}</td></tr>`).join('')}</tbody></table></div>`;
}

function filters(action, f, status) {
  const sel = (name, label, list, cur) => `<select name="${name}" aria-label="${label}"><option value="">${label}</option>${list.map(([v, t]) => `<option value="${esc(v)}"${cur === v ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select>`;
  return `<form class="filters" method="get" action="${action}">${status ? `<input type="hidden" name="status" value="${esc(status)}">` : ''}
${sel('kind', 'Any type', Object.entries(KINDS), f.kind)}${sel('priority', 'Any priority', Object.entries(PRIORITIES), f.priority)}
<input name="tag" value="${esc(f.tag)}" placeholder="Tag" aria-label="Tag"><input name="assignee" list="people" value="${esc(f.assignee)}" placeholder="Assignee" aria-label="Assignee (email, me or none)">${f.q ? `<input type="hidden" name="q" value="${esc(f.q)}">` : ''}
<button class="btn ghost">Apply</button>${info('Assignee takes an email, "me", or "none" for unassigned. Search matches the comment, the Known issues line, the page and the email.')}</form>`;
}

export function listPage(d) {
  const tab = (s, label, n) => `<a href="?${qs({ ...d.filters, status: s })}"${d.status === s ? ' aria-current="page"' : ''}>${esc(label)}${n != null ? `<span>${n}</span>` : ''}</a>`;
  const all = Object.values(d.counts).reduce((a, b) => a + b, 0);
  return `<div class="tabs">${tab('', 'All', all)}${Object.entries(STATES).map(([s, t]) => tab(s, t, d.counts[s] || 0)).join('')}</div>
<div class="toolbar">${filters('/admin/feedback/', d.filters, d.status)}${d.csv ? '<a class="btn ghost" href="/admin/feedback/feedback.csv">Export CSV</a>' : ''}</div>
<form id="bulk" method="post" action="/admin/feedback/bulk" class="bulk" data-bulk hidden><input type="hidden" name="back" value="${esc(d.back)}"><strong data-bulk-count>0 selected</strong>
<select name="status" aria-label="Set state"><option value="">State…</option>${Object.entries(STATES).map(([s, t]) => `<option value="${s}">${t}</option>`).join('')}</select>
<select name="priority" aria-label="Set priority"><option value="">Priority…</option>${Object.entries(PRIORITIES).map(([p, t]) => `<option value="${p}">${t}</option>`).join('')}<option value="none">No priority</option></select>
<input name="assignee" list="people" placeholder="Assign to" aria-label="Assign to (email, me or none)"><input name="tag" placeholder="Add tag" aria-label="Add tag"><button class="btn">Apply</button>${info('Changes every selected report. Shift-click to select a range. Reports moved to Fixed need a What changed note first, so those without one are skipped.')}</form>
<section class="card flush">${reportTable(d.rows, { bulk: true })}</section>`;
}

// ---- Board ----

export function boardPage(d, back) {
  return `<div class="toolbar">${filters('/admin/feedback/board/', d.filters)}<span class="hint-i">Move cards ${info('Drag a card to another column. With the keyboard: j and k pick a card, 1 to 5 set its state, or focus it and press Alt with an arrow.')}</span></div><div class="board">${d.columns.map(c => `<section class="col col-${STATE_CLS[c.status]}" data-status="${esc(c.status)}" aria-label="${esc(c.label)}"><h2><span class="dot"></span>${esc(c.label)}<span class="n">${c.cards.length}</span></h2>${c.cards.map(r =>
    `<article class="tile" draggable="true" data-id="${Number(r.id)}"><div class="tile-h"><a href="/admin/feedback/${Number(r.id)}/">#${Number(r.id)}</a>${prio(r.priority)}<span class="kind kind-${esc(r.kind)}">${esc(KIND_SHORT[r.kind] || r.kind)}</span></div>
<a class="tile-t" href="/admin/feedback/${Number(r.id)}/">${esc(r.title || String(r.comment).slice(0, 120))}</a>${r.tags.length ? `<div class="tile-tags">${tags(r.tags)}</div>` : ''}
<div class="tile-f"><span class="avatar sm" title="${esc(r.assignee || 'Unassigned')}">${r.assignee ? initial(r.assignee) : '–'}</span>${r.dupes ? `<span class="has">+${Number(r.dupes)}</span>` : ''}<span class="when">${ago(r.created_at)}</span>
<form method="post" action="/admin/feedback/${Number(r.id)}/move" class="move"><input type="hidden" name="back" value="${esc(back)}"><select name="status" aria-label="Move #${Number(r.id)}" data-autosubmit>${Object.entries(STATES).map(([s, t]) => `<option value="${s}"${s === r.status ? ' selected' : ''}>${t}</option>`).join('')}</select><noscript><button class="btn sm">Move</button></noscript></form></div></article>`).join('') || '<p class="col-empty">Nothing here</p>'}</section>`).join('')}</div>`;
}

// ---- Detail ----

export function detailPage(d, o) {
  const r = d.report, el = d.element, q = o.query;
  const pin = el?.box && el.shot_w ? `<svg class="pin" viewBox="0 0 ${Number(el.shot_w)} ${Number(el.shot_h)}" preserveAspectRatio="none" aria-hidden="true"><rect x="${Number(el.box.x)}" y="${Number(el.box.y)}" width="${Number(el.box.w)}" height="${Number(el.box.h)}"/></svg>` : '';
  const opt = (cur, list) => list.map(([v, t]) => `<option value="${esc(v)}"${String(cur ?? '') === v ? ' selected' : ''}>${esc(t)}</option>`).join('');
  const err = { note: 'Write what changed before marking it Fixed.', image: 'The after screenshot must be a PNG, JPEG or WebP under 5 MB.', merge: 'Pick another report to merge into.', road: 'Give the roadmap item a title.' }[q.get('e')];
  const trail = d.trail.map(t => `<li>${esc(typeof t === 'string' ? t : `${t.type || ''} ${t.text || t.path || ''}`)}</li>`).join('');
  return `${err ? `<div class="flash warn" role="alert">${esc(err)}</div>` : ''}<div class="detail">
<div class="stack">
<section class="card"><div class="card-h"><div class="who"><span class="avatar">${initial(r.email)}</span><div><strong>${esc(r.email)}</strong><p class="muted">${esc(KINDS[r.kind])} · ${ago(r.created_at)} · <span class="path">${esc(r.page)}</span></p></div></div>${pill(r.status)}</div>
<blockquote class="quote">${esc(r.comment)}</blockquote>
${r.shot_key ? `<figure class="shot"><img src="/admin/feedback/${Number(r.id)}/shot" alt="Screenshot from the reporter">${pin}</figure>` : ''}
<dl class="facts"><div><dt>Screen</dt><dd>${esc(r.viewport || '–')}</dd></div><div><dt>Browser</dt><dd>${esc(r.agent || '–')}</dd></div>${el ? `<div><dt>Element ${info('The element they pointed at. Its outline is drawn on the screenshot.')}</dt><dd><code>${esc(el.selector)}</code>${el.text ? ` <span class="muted">${esc(el.text)}</span>` : ''}</dd></div>` : ''}
${r.notice_result ? `<div><dt>Reporter told</dt><dd>${esc(r.notice_result)}${r.seen_at ? ', opened' : ''}</dd></div>` : ''}</dl></section>
${d.errors.length || trail ? `<section class="card"><div class="card-h"><h2>Context</h2></div>${d.errors.length ? `<h3>Errors on the page</h3><ul class="mono">${d.errors.map(e => `<li>${esc(e)}</li>`).join('')}</ul>` : ''}${trail ? `<h3>Before sending ${info('Their last clicks and page changes, oldest first.')}</h3><ol class="trail">${trail}</ol>` : ''}</section>` : ''}
<section class="card"><div class="card-h"><h2>Hand off ${info('The report as Markdown for a coding agent or an issue. Reporter text is marked as data, not instructions.')}</h2><div class="row"><button type="button" class="btn ghost sm" data-copy="#handoff">${icon('copy')}Copy as prompt</button>${d.issueUrl ? `<a class="btn ghost sm" href="${esc(d.issueUrl)}" rel="noopener" target="_blank">Open as issue</a>` : ''}</div></div>
<textarea id="handoff" readonly rows="7" class="mono">${esc(d.handoff)}</textarea></section>
</div>
<div class="stack">
<form method="post" enctype="multipart/form-data" class="card" id="triage"><div class="card-h"><h2>Triage ${info('Press e to jump here, and 1 to 5 to pick the state.')}</h2></div>
<div class="two">${field('State', '', `<select name="status">${opt(r.status, Object.entries(STATES))}</select>`)}${field('Priority', '', `<select name="priority"><option value="">None</option>${opt(r.priority, Object.entries(PRIORITIES))}</select>`)}</div>
${field('Assignee', 'An admin email. Filter the board by "me" to see your own.', `<input name="assignee" list="people" value="${esc(r.assignee)}" placeholder="name@company.com" autocomplete="off">`)}
${field('Tags', 'Comma separated, up to 8. Lowercase.', `<input name="tags" value="${esc(d.tags.join(', '))}" placeholder="billing, mobile">`)}
${field('Known issues line', 'A short public line shown on the Known issues page while this is open. Up to 140 characters.', `<input name="title" value="${esc(r.title)}" maxlength="140">`)}
${field('Staff note', 'Private to admins. Reporters never see it.', `<textarea name="staff_note" rows="2" maxlength="2000">${esc(r.staff_note)}</textarea>`)}
${d.noticesOn ? `<div class="sep"><h3>Tell the reporter ${info('Fill in What changed and set the state to Fixed, then save. They get one email and a banner in the app.')}</h3></div>
${field('What changed', 'The reporter reads this in the email and on their report.', `<textarea name="change_note" rows="3" maxlength="2000">${esc(r.change_note)}</textarea>`)}
<div class="two">${field('Fix or feature', 'Changes the email wording: "fixed" or "now live".', `<select name="change_kind"><option value="">Choose</option>${opt(r.change_kind, [['fix', 'Fix'], ['feature', 'New feature']])}</select>`)}${field('Where to see it', 'A path on your site, for the "Open" button. Defaults to the page they reported from.', `<input name="change_link" value="${esc(r.change_link)}" placeholder="/projects/214">`)}</div>
${field('How to use it', 'Optional steps, one per line, up to 6.', `<textarea name="change_steps" rows="2">${esc(d.steps.join('\n'))}</textarea>`)}
${field('After screenshot', 'Optional. Shown next to theirs on their report page.', '<input type="file" name="after" accept="image/png,image/jpeg,image/webp">')}` : ''}
<div class="actions"><button class="btn">Save changes</button>${r.updated_by ? `<span class="muted">Last changed by ${esc(r.updated_by)} ${ago(r.updated_at)}</span>` : ''}</div></form>
<form method="post" class="card">${d.primary ? `<div class="card-h"><h2>Merged</h2></div><p>This report is merged into <a href="/admin/feedback/${Number(d.primary.id)}/">#${Number(d.primary.id)}</a>.</p><input type="hidden" name="action" value="unmerge"><button class="btn ghost">Unmerge</button>`
  : `<div class="card-h"><h2>Merge duplicate ${info('Merge this report into the one that stays. When that one is fixed, everyone merged into it hears back too.')}</h2></div>${d.duplicates.length ? `<p class="muted">Merged here: ${d.duplicates.map(x => `<a href="/admin/feedback/${Number(x.id)}/">#${Number(x.id)}</a>`).join(', ')}</p>` : ''}<div class="row"><input type="hidden" name="action" value="merge"><input name="into" inputmode="numeric" pattern="[0-9]+" placeholder="Report #" aria-label="Merge into report number"><button class="btn ghost">Merge</button></div>`}</form>
${o.roadmapWrites ? `<form method="post" class="card"><div class="card-h"><h2>Add to roadmap ${info('Links this report to a roadmap item. Shipping the item tells everyone linked to it.')}</h2></div><input type="hidden" name="action" value="roadmap">
${field('Item', '', `<select name="road_item"><option value="">New item</option>${d.roadmapItems.map(i => `<option value="${Number(i.id)}">${esc(i.title)}</option>`).join('')}</select>`)}${field('New item title', '', '<input name="road_title" maxlength="140">')}<button class="btn ghost">Add</button></form>` : ''}
</div></div>`;
}

// ---- Roadmap ----

export function roadmapAdminPage(items, o) {
  return `${o.roadmapWrites ? '' : '<div class="flash">The roadmap is shared by every demo visitor, so changing it is turned off here.</div>'}
<div class="board roadmap">${Object.entries(BUCKETS).map(([b, label]) => `<section class="col"><h2>${esc(label)}<span class="n">${items.filter(i => i.bucket === b).length}</span></h2>${items.filter(i => i.bucket === b).map(i =>
  `<article class="tile"><p class="tile-t">${esc(i.title)}</p>${i.description ? `<p class="muted">${esc(i.description)}</p>` : ''}${i.audience === 'admins' ? '<span class="tag">Admins only</span>' : ''}
${o.roadmapWrites && b !== 'shipped' ? `<form method="post" class="row"><input type="hidden" name="action" value="ship"><input type="hidden" name="item" value="${Number(i.id)}"><input name="note" placeholder="What shipped" aria-label="What shipped"><button class="btn sm">Ship</button></form>` : ''}</article>`).join('') || '<p class="col-empty">Nothing here</p>'}</section>`).join('')}</div>
${o.roadmapWrites ? `<form method="post" class="card narrow"><div class="card-h"><h2>New item</h2></div><input type="hidden" name="action" value="add">${field('Title', '', '<input name="title" required maxlength="140">')}${field('Description', 'Shown on the public roadmap.', '<textarea name="description" rows="2" maxlength="600"></textarea>')}
${field('Bucket', '', `<select name="bucket">${Object.entries(BUCKETS).filter(([b]) => b !== 'shipped').map(([b, t]) => `<option value="${b}">${t}</option>`).join('')}</select>`)}<button class="btn">Add item</button></form>` : ''}`;
}

// ---- Guides ----

/** Page guides: each guide with its last 30 days, the form to add or edit one, and the busiest pages without one. */
export function guidesPage(d, o) {
  const q = o.query, g = d.edit, file = g?.source === 'file';
  const fresh = q.get('new') || '';
  // From the recorder: steps for a new guide (?steps=) or one more step for the guide being edited (?add=).
  const stepsText = g ? [guideStepsText(g.steps), q.get('add') || ''].filter(Boolean).join('\n') : q.get('steps') || '';
  const err = { page: 'Give the page as a path that starts with /, like /projects/ or /settings/*.', steps: 'Give the guide a title and at least one step.', taken: 'Another guide already covers that page.', sure: 'Tick the box to confirm the delete.',
    full: 'That is the most guides this app can hold. Delete one first.', file: 'That guide comes from the guides file. Change it there.', url: 'The guides file address must start with https://.' }[q.get('e')];
  const helped = c => (c.yes + c.no ? `${Math.round((100 * c.yes) / (c.yes + c.no))}%` : '–');
  const broken = x => (x.broken.length ? `<span class="pill amber" title="Show me could not find these steps on the page in the last 30 days">${x.broken.map(b => `Step ${b.step} (${b.n})`).join(', ')}</span>` : '–');
  const rows = d.guides.length ? `<div class="table-wrap"><table class="table"><thead><tr><th>Page</th><th>Guide</th><th>Steps</th><th>Opened ${info('Times people opened it from the menu. The number after the slash is how often it opened by itself on a first visit.')}</th><th>Show me</th><th>Finished</th><th>Helped ${info('Share of Yes answers to "Did this help?"')}</th><th>Reports ${info('Open reports sent from this guide: a No answer or "This step is wrong". Fix the guide, then use Tell them it\'s fixed.')}</th><th>Broken steps ${info('Steps whose part of the page Show me could not find, with how often, last 30 days. Usually a changed page or selector. Three misses in a day also post to the webhook.')}</th><th></th></tr></thead><tbody>${d.guides.map(x =>
    `<tr${g && g.page === x.page ? ' aria-current="true"' : ''}><td class="path">${esc(x.page)}</td><td>${esc(x.title)}${x.source === 'file' ? ' <span class="tag">From file</span>' : ''}${x.auto ? '' : ' <span class="tag">Menu only</span>'}</td><td>${x.steps.length}</td><td>${x.counts.open}${x.counts.auto ? ` <span class="muted">/ ${x.counts.auto}</span>` : ''}</td><td>${x.counts.show}</td><td>${x.counts.done}</td><td>${helped(x.counts)}</td><td>${x.reports.length ? `<a href="/admin/guides/?page=${encodeURIComponent(x.page)}#reports">${x.reports.length}</a>` : '0'}</td><td>${broken(x)}</td>
<td><a class="btn ghost sm" href="/admin/guides/?page=${encodeURIComponent(x.page)}#guide">${x.source === 'file' ? 'View' : 'Edit'}</a></td></tr>`).join('')}</tbody></table></div>`
    : '<div class="empty"><p>No guides yet. Write the first one for your busiest page, or point Heardback at a guides file.</p></div>';
  const next = d.next.length ? `<section class="card"><div class="card-h"><h2>Busiest pages without a guide ${info('From usage counts, last 30 days. Admin pages are left out.')}</h2></div><ul class="states">${d.next.map(n =>
    `<li><a href="/admin/guides/?new=${encodeURIComponent(n.path)}#guide"><span class="path">${esc(n.path)}</span><span class="n">${n.views} views · ${n.people} people</span></a></li>`).join('')}</ul></section>` : '';
  const src = o.source, last = src?.last;
  const lastLine = last ? (last.ok ? `Read ${ago(last.at)}: ${Number(last.added)} added, ${Number(last.updated)} changed, ${Number(last.removed)} removed, ${Number(last.kept)} unchanged${last.skipped ? `, ${Number(last.skipped)} skipped (no page, title or steps, or a page listed twice)` : ''}.` : `Last try ${ago(last.at)} failed: ${esc(last.error)}`) : 'Not read yet.';
  const source = src ? `<section class="card" id="source"><div class="card-h"><h2>Guides file ${info('Keep guides with your docs: one Markdown or JSON file that Heardback reads every hour. Its guides show here read-only and replace any written here for the same page. Your docs repo can also push the file on each merge: PUT /api/feedback/guides with the review token.')}</h2>${src.url ? `<form method="post"><input type="hidden" name="action" value="sync"><button class="btn ghost sm">Sync now</button></form>` : ''}</div>
<form method="post" class="row"><input type="hidden" name="action" value="source"><input name="guides_url" type="url" value="${esc(src.from === 'settings' ? src.url : '')}" placeholder="${esc(src.from === 'env' ? src.url : 'https://docs.example.com/heardback-guides.md')}" maxlength="500" aria-label="Guides file address"><button class="btn ghost">Save</button></form>
${src.url ? `<p class="${last && !last.ok ? 'flash warn' : 'muted'}">${lastLine}</p>` : ''}
<details><summary>File format</summary><textarea readonly rows="9" class="mono handoff">## /projects/ | Export a project list
Any text here is for your docs readers and is ignored.

1. Open **Projects**. | a[href="/projects/"]
2. Press **Export**. | [data-guide="export"]
3. Pick **Spreadsheet** and press **Download**.

## /settings/* | Change your settings
auto: no
- Open **Settings** from your name. | #user-menu</textarea></details>
<details><summary>Show a guide on a docs page</summary><p class="muted">Add your docs site under Settings &gt; Install, then put this where the steps should appear. It shows the same steps people see in the app.</p><textarea readonly rows="2" class="mono handoff">&lt;div data-heardback-guide="/projects/"&gt;&lt;/div&gt;
&lt;script src="${esc(o.origin)}/guide-embed.js" async&gt;&lt;/script&gt;</textarea></details></section>` : '';
  const form = file ? `<section class="card" id="guide"><div class="card-h"><h2>${esc(g.title)}</h2><a href="/admin/guides/#guide">New guide</a></div><p class="muted">From the guides file. Change it there; this copy updates on the next sync.</p>
<p class="path">${esc(g.page)}</p><ol>${g.steps.map(st => `<li>${esc(st.text)}${st.target ? ` <code>${esc(st.target)}</code>` : ''}</li>`).join('')}</ol></section>`
    : `<form method="post" class="card" id="guide"><div class="card-h"><h2>${g ? 'Edit guide' : 'New guide'} ${info('A guide shows under the ? button on its page: numbered steps, and Show me, which marks each step\'s part of the page and moves on when it is used.')}</h2>${g ? '<a href="/admin/guides/#guide">New guide</a>' : ''}</div>
<input type="hidden" name="action" value="save">${g ? `<input type="hidden" name="was" value="${esc(g.page)}">` : ''}
${field('Page', 'A path on your site. Use :id for any number or id, as in usage counts (/projects/:id/), or end with * for every page under it (/settings/*). An exact page wins over a * page.', `<input name="page" required maxlength="200" value="${esc(g ? g.page : fresh)}" placeholder="/projects/">`)}
${field('Title', 'What the guide helps with, in a few words.', `<input name="title" required maxlength="140" value="${esc(g?.title || '')}" placeholder="Export a project list">`)}
${field('Steps', 'One step per line, up to 12. To mark part of the page for Show me, end the line with " | " and @ plus a key, which marks the element with data-guide="key" (the steadiest choice), or any CSS selector. A report\'s Element field (Point at it on the page) gives you one. Put **words** in bold.', `<textarea name="steps" rows="8" required class="mono" placeholder="Open the project you want. | @projects&#10;Press **Export**. | button[aria-label=&quot;Export&quot;]&#10;Pick **Spreadsheet** and press **Download**.">${esc(stepsText)}</textarea>`)}
${g && !/[*:]/.test(g.page) ? `<p class="muted"><a href="${esc(g.page)}#hb-point=${encodeURIComponent(g.page)}">Point at it</a> ${info('Opens the page; click the part of the page for the next step and it is added here. Save to keep it.')}</p>` : ''}${q.get('add') || (!g && q.get('steps')) ? '<p class="flash ok" role="status">Recorded steps added. Check the wording, then save.</p>' : ''}
<label class="check"><input type="checkbox" name="auto_open" value="1"${!g || g.auto ? ' checked' : ''}> Open by itself the first time someone visits the page ${info('Once per person. Tick "Show it again" when you change it, to open it once more for people who saw it.')}</label>
${g ? `<label class="check"><input type="checkbox" name="again" value="1"> Show it again to people who have seen it ${info('Leave it off for a typo fix. Turn it on when the steps really changed.')}</label>` : ''}
<div class="actions"><button class="btn">Save guide</button>${g && !g.page.includes('*') && !g.page.includes(':') ? `<a href="${esc(g.page)}" target="_blank" rel="noopener">Open this page</a>` : ''}${g ? `<span class="muted">Last changed by ${esc(g.updated_by || '')} ${ago(g.updated_at)}</span>` : ''}</div></form>`;
  return `${o.on ? '' : '<div class="flash warn" role="status">Guides are off (FEEDBACK_GUIDES_ENABLED). People will not see them until it is turned back on.</div>'}${err ? `<div class="flash warn" role="alert">${esc(err)}</div>` : ''}
<section class="card flush">${rows}</section>
<div class="grid2">
${form}
<div class="stack"><form method="get" action="/admin/guides/record" class="card"><div class="card-h"><h2>Record a guide ${info('Opens the page with a recording bar. Do the task as normal: each click and each field you fill becomes a step. Stop brings the steps back here to edit and save. On another site with the install snippet, add #hb-record to the end of the page address instead.')}</h2></div>
<label>Page<input name="path" required maxlength="200" placeholder="/projects/" value="${esc(g && !/[*:]/.test(g.page) ? g.page : fresh)}"></label><button class="btn secondary">Record</button></form>${g && g.reports.length ? `<form method="post" class="card" id="reports"><div class="card-h"><h2>Open reports about this guide ${info('Sent from the guide by people it did not help. Tell them it\'s fixed marks them fixed and sends each person the usual "it\'s fixed" notice.')}</h2></div>
<input type="hidden" name="action" value="tell"><input type="hidden" name="page" value="${esc(g.page)}">
<ul>${g.reports.slice(0, 20).map(r => `<li><a href="/admin/feedback/${r.id}/">#${r.id}</a>${r.step ? ` <span class="tag">Step ${r.step}</span>` : ''} ${esc(r.comment)}</li>`).join('')}</ul>
<button class="btn">Tell them it’s fixed</button></form>` : ''}${g && !file ? `<form method="post" class="card"><div class="card-h"><h2>Delete this guide</h2></div><input type="hidden" name="action" value="delete"><input type="hidden" name="page" value="${esc(g.page)}"><label class="check"><input type="checkbox" name="sure" value="1" required> Yes, delete this guide and its counts</label><button class="btn ghost">Delete guide</button></form>` : ''}${source}${next}</div>
</div>`;
}

// ---- Settings ----

/** Settings > Install: the snippet, the allowed sites, and how to sign who is reporting. */
function installSection(i, sites) {
  const tag = `<script src="${i.origin}/embed.js" async></script>`;
  const signed = `<script src="${i.origin}/embed.js" async\n  data-email="{{ user.email }}"\n  data-signature="{{ hmac_sha256(IDENTITY_KEY, user.email) }}"></script>`;
  return `<div class="card-h sep" id="install"><h2>Install ${info('Add the button to any site: paste the snippet before </body>, or inject it with Cloudflare, Google Tag Manager or your host. See docs/INSTALL.md.')}</h2></div>
<label class="field"><span class="lbl">Snippet</span><textarea readonly rows="2" id="hb-snippet" class="handoff">${esc(tag)}</textarea></label>
<p><button type="button" class="btn ghost sm" data-copy="hb-snippet">Copy</button></p>
${field(FIELDS.embed_origins.label, FIELDS.embed_origins.help, `<textarea name="embed_origins" rows="3" maxlength="2000" placeholder="https://app.example.com">${esc(sites)}</textarea>`)}
${i.envOrigins.length ? `<p class="muted">Also allowed by EMBED_ORIGINS: ${i.envOrigins.map(esc).join(', ')}</p>` : ''}
<details><summary>Know who is reporting (optional)</summary>
<p class="muted">Without this, the form asks for an email. With it, people skip that step and see "your feedback is in" on your site when it ships. Have your server sign the signed-in person's email with this key (HMAC-SHA256, hex) and put both on the tag. Keep the key on the server.</p>
<label class="field"><span class="lbl">Identity key</span><input readonly value="${esc(i.key)}" id="hb-key" class="handoff"></label>
<p><button type="button" class="btn ghost sm" data-copy="hb-key">Copy</button></p>
<textarea readonly rows="3" class="handoff">${esc(signed)}</textarea></details>`;
}

export function settingsPage(s, o) {
  const f = k => FIELDS[k];
  const typed = k => (s.saved ? s.saved[k] ?? '' : s[k]);
  const input = (k, attrs = '') => field(f(k).label, f(k).help, `<input name="${k}" value="${esc(typed(k))}" placeholder="${esc(s[k])}" maxlength="${f(k).max || 200}"${attrs}>`);
  return `<div class="settings"><form method="post" enctype="multipart/form-data" class="card"><input type="hidden" name="action" value="save">
<div class="card-h"><h2>Brand</h2></div>
${input('brand_name')}
${field(f('brand_color').label, f('brand_color').help, `<span class="color"><input type="color" name="brand_color" value="${esc(s.brand_color)}" data-color-sync><code data-color-code>${esc(s.brand_color)}</code></span>`)}
${field('Logo', 'PNG, JPEG or WebP, up to 512 KB. Shown in the sidebar and at the top of emails. A wide logo about 32 pixels tall works best.', `<span class="logo-row">${s.logo_key ? `<img src="/brand/logo?v=${esc(s.logo_v)}" alt="Current logo" class="logo-prev">` : ''}<input type="file" name="logo" accept="image/png,image/jpeg,image/webp"></span>`)}
${s.logo_key ? '<label class="check"><input type="checkbox" name="logo_remove" value="1"> Remove the logo</label>' : ''}
<div class="card-h sep"><h2>Email</h2></div>
${input('email_from')}${input('email_sign')}${input('support_email', ' type="email"')}
${field(f('email_footer').label, f('email_footer').help, `<textarea name="email_footer" rows="2" maxlength="300">${esc(typed('email_footer'))}</textarea>`)}
${o.install ? installSection(o.install, typed('embed_origins')) : ''}
<div class="card-h sep"><h2>Notifications</h2></div>
${o.demo ? '<p class="muted">The webhook is turned off in the demo.</p>' : field(f('webhook_url').label, f('webhook_url').help, `<input name="webhook_url" type="url" value="${esc(typed('webhook_url'))}" placeholder="https://hooks.slack.com/services/…" maxlength="500">`)}
<div class="actions"><button class="btn">Save settings</button></div></form>
<div class="stack"><section class="card"><div class="card-h"><h2>Email preview ${info('The "fixed" email a reporter gets, with your current saved settings.')}</h2>
<form method="post"><input type="hidden" name="action" value="test"><button class="btn ghost sm">Send me a test</button></form></div>
<iframe class="preview" src="/admin/settings/preview" title="Email preview" sandbox></iframe></section></div></div>`;
}
