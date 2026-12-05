// Heardback guide recorder: write a guide by doing the task once.
//
// An admin opens a page with #hb-record on the address (the Guides page has a Record button). A small
// bar shows "Recording a guide"; each click on the page becomes a step, "Press **Export**. | selector",
// and a changed field becomes "Fill in **Name**. | selector". Clicks still work as normal, so the admin
// can move through pages; the draft is kept in sessionStorage until Stop. Stop opens the Guides page
// with the page and steps filled in, for the admin to edit and save. Nothing is sent or stored on the
// server until that save, which needs an admin sign-in.
//
// #hb-point records one click and adds it as a step to the guide being edited ("Point at it").
// Imported by feedback.js, which passes its own selector and label helpers.

const KEY = 'hb-recording';
const MAX = 12;

/** Starts recording when the address asks for it, or carries on a recording from an earlier page. */
export function guideRecorder({ root, selectorOf, textOf, ours }) {
  if (!root) return;
  const ask = location.hash.match(/^#hb-(record|point)(?:=(.*))?$/);
  let rec = null;
  try { rec = JSON.parse(sessionStorage.getItem(KEY) || 'null'); } catch { /* none */ }
  if (ask) {
    rec = { mode: ask[1], page: location.pathname, edit: ask[2] ? decodeURIComponent(ask[2]) : '', steps: [] };
    history.replaceState(history.state, '', location.pathname + location.search);
  }
  if (!rec) return;
  const save = () => { try { sessionStorage.setItem(KEY, JSON.stringify(rec)); } catch { /* private mode */ } };
  save();

  const admin = root.dataset.fbGuidesAdmin || new URL('/admin/guides/', new URL(root.dataset.fbSend || '/', location.href)).href;
  const bar = document.createElement('div');
  bar.className = 'fb-rec';
  bar.setAttribute('role', 'status');
  const label = document.createElement('span');
  const stop = document.createElement('button'), cancel = document.createElement('button');
  stop.type = cancel.type = 'button';
  stop.className = 'btn-small'; cancel.className = 'btn-small secondary';
  cancel.textContent = 'Cancel';
  bar.append(label, stop, cancel);
  root.append(bar);
  const show = () => {
    label.textContent = rec.mode === 'point' ? 'Click the part of the page this step is about.' : `Recording a guide: ${rec.steps.length} step${rec.steps.length === 1 ? '' : 's'}. Do the task as normal.`;
    stop.textContent = rec.mode === 'point' ? 'Back to the guide' : 'Stop and edit';
  };
  show();

  const words = s => String(s || '').replace(/\*\*/g, '').replace(/\s+/g, ' ').trim().slice(0, 60);
  const isField = el => el.matches('input:not([type=button]):not([type=submit]):not([type=checkbox]):not([type=radio]), select, textarea');
  const fieldName = el => words(el.labels?.[0]?.textContent || el.getAttribute('aria-label') || el.placeholder || el.name);
  function add(text, target) {
    const last = rec.steps[rec.steps.length - 1];
    if (last && last.target === target) return; // the same part twice in a row is one step
    if (rec.steps.length >= MAX) return;
    rec.steps.push({ text, target });
    save(); show();
    if (rec.mode === 'point') finish();
  }
  const clicked = e => {
    const el = e.composedPath().find(n => n instanceof Element);
    if (!el || ours(el)) return;
    const target = el.closest('a, button, [role=button], [role=tab], [role=menuitem], label, summary, input, select, textarea, [data-guide], [data-testid]') || el;
    if (isField(target)) return; // a field becomes a step when it is changed
    const name = words(textOf(target) || target.getAttribute('title') || target.getAttribute('aria-label'));
    add(name ? `Press **${name}**.` : 'Press here.', selectorOf(target));
  };
  const changed = e => {
    const el = e.composedPath().find(n => n instanceof Element);
    if (!el || ours(el) || !isField(el)) return;
    const name = fieldName(el);
    add(el.matches('select') ? `Pick ${name ? `**${name}**` : 'an option'}.` : `Fill in ${name ? `**${name}**` : 'this field'}.`, selectorOf(el));
  };
  addEventListener('click', clicked, true);
  addEventListener('change', changed, true);

  function finish() {
    sessionStorage.removeItem(KEY);
    const lines = rec.steps.map(st => `${st.text} | ${st.target}`).join('\n');
    const u = new URL(admin);
    if (rec.mode === 'point' && rec.edit) { u.searchParams.set('page', rec.edit); u.searchParams.set('add', lines); }
    else { u.searchParams.set('new', rec.page); if (lines) u.searchParams.set('steps', lines); }
    u.hash = 'guide';
    location.assign(u.href);
  }
  stop.addEventListener('click', finish);
  cancel.addEventListener('click', () => {
    sessionStorage.removeItem(KEY);
    removeEventListener('click', clicked, true); removeEventListener('change', changed, true);
    bar.remove();
  });
}
