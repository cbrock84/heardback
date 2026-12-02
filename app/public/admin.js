// Admin dashboard behavior. Every page works without it; this adds conveniences only.
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

// Chart bars: heights come from data-h (inline styles are blocked by the CSP).
requestAnimationFrame(() => { for (const b of $$('.bar-f[data-h]')) b.style.height = `${Math.max(0, Math.min(100, Number(b.dataset.h) || 0))}%`; });

// Board: changing the state select submits the move.
for (const s of $$('select[data-autosubmit]')) s.addEventListener('change', () => s.form.requestSubmit());

// Copy the hand-off prompt.
for (const b of $$('[data-copy]')) {
  b.addEventListener('click', async () => {
    const el = document.querySelector(b.dataset.copy);
    if (!el) return;
    try { await navigator.clipboard.writeText(el.value ?? el.textContent); } catch { el.select?.(); document.execCommand?.('copy'); }
    const label = b.lastChild.textContent;
    b.lastChild.textContent = 'Copied';
    setTimeout(() => { b.lastChild.textContent = label; }, 1600);
  });
}

// Reports list: the bulk bar shows once something is selected.
const bulk = document.querySelector('[data-bulk]');
if (bulk) {
  const boxes = $$('input[name="ids"][form="bulk"]'), all = document.querySelector('[data-check-all]'), count = bulk.querySelector('[data-bulk-count]');
  const update = () => {
    const n = boxes.filter(b => b.checked).length;
    bulk.hidden = n === 0;
    count.textContent = `${n} selected`;
    if (all) { all.checked = n > 0 && n === boxes.length; all.indeterminate = n > 0 && n < boxes.length; }
  };
  for (const b of boxes) b.addEventListener('change', update);
  all?.addEventListener('change', () => { for (const b of boxes) b.checked = all.checked; update(); });
  update();
}

// Settings: show the hex code next to the color picker.
for (const c of $$('[data-color-sync]')) {
  const code = c.parentElement.querySelector('[data-color-code]');
  c.addEventListener('input', () => { if (code) code.textContent = c.value; });
}

// "i" hovers near the right edge open to the left, so they stay on screen.
const place = e => { const i = e.target.closest?.('.i'); if (i) i.classList.toggle('flip', i.getBoundingClientRect().left > window.innerWidth - 150); };
document.addEventListener('mouseover', place);
document.addEventListener('focusin', place);

// Reports list: Shift-click selects a range, like a file manager.
{
  const boxes = $$('input[name="ids"][form="bulk"]');
  let last = -1;
  boxes.forEach((b, i) => b.addEventListener('click', e => {
    if (e.shiftKey && last >= 0 && last !== i) {
      const [a, z] = last < i ? [last, i] : [i, last];
      for (let k = a; k <= z; k++) boxes[k].checked = b.checked;
      b.dispatchEvent(new Event('change'));
    }
    last = i;
  }));
}

const STATES = ['new', 'known', 'planned', 'fixed', 'closed'];
const typing = () => /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || '') || document.activeElement?.isContentEditable;

/** Post a state change through the report's move route, then come back here. */
function moveReport(id, status) {
  const f = document.createElement('form');
  f.method = 'post'; f.action = `/admin/feedback/${Number(id)}/move`; f.hidden = true;
  for (const [k, v] of [['status', status], ['back', location.pathname + location.search]]) {
    const i = document.createElement('input'); i.type = 'hidden'; i.name = k; i.value = v; f.append(i);
  }
  document.body.append(f);
  f.requestSubmit();
}

// Board: drag a card to another column, or Alt+Left/Right with the keyboard. Uses the card's own move form.
const cols = $$('.col[data-status]');
function moveTile(tile, status) {
  const sel = tile.querySelector('select[name="status"]');
  if (!sel || sel.value === status) return;
  sel.value = status;
  tile.classList.add('moving');
  sel.form.requestSubmit();
}
{
  let dragged = null;
  for (const t of $$('.tile[draggable="true"]')) {
    t.addEventListener('dragstart', e => { dragged = t; t.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', t.dataset.id); });
    t.addEventListener('dragend', () => { t.classList.remove('dragging'); dragged = null; for (const c of cols) c.classList.remove('drop'); });
    t.addEventListener('keydown', e => {
      if (!e.altKey || !['ArrowLeft', 'ArrowRight'].includes(e.key) || e.target.tagName === 'SELECT') return;
      const i = cols.indexOf(t.closest('.col')), next = cols[i + (e.key === 'ArrowRight' ? 1 : -1)];
      if (next) { e.preventDefault(); moveTile(t, next.dataset.status); }
    });
  }
  for (const c of cols) {
    c.addEventListener('dragover', e => { if (!dragged || dragged.closest('.col') === c) return; e.preventDefault(); c.classList.add('drop'); });
    c.addEventListener('dragleave', e => { if (!c.contains(e.relatedTarget)) c.classList.remove('drop'); });
    c.addEventListener('drop', e => { e.preventDefault(); c.classList.remove('drop'); if (dragged) moveTile(dragged, c.dataset.status); });
  }
}

// Keyboard triage on the list and the board: j/k move, Enter or o opens, e edits, x selects, 1-5 set the state.
{
  const rows = $$('.table tbody tr').filter(r => r.querySelector('.id a'));
  const tiles = $$('.board:not(.roadmap) .tile[data-id]');
  const items = rows.length ? rows : tiles;
  const idOf = el => el.dataset.id || el.querySelector('.id a')?.textContent.replace('#', '');
  let cur = -1;
  const focus = i => {
    if (!items.length) return;
    cur = Math.max(0, Math.min(items.length - 1, i));
    items.forEach((el, k) => el.classList.toggle('kb-active', k === cur));
    items[cur].scrollIntoView({ block: 'nearest' });
  };
  document.addEventListener('keydown', e => {
    if (e.metaKey || e.ctrlKey || e.altKey || typing() || document.querySelector('dialog[open]')) return;
    const k = e.key;
    if (items.length && (k === 'j' || k === 'k')) { e.preventDefault(); focus(cur < 0 ? 0 : cur + (k === 'j' ? 1 : -1)); return; }
    if (cur < 0 || !items[cur]) return;
    const el = items[cur], id = idOf(el);
    if ((k === 'Enter' && !/^(A|BUTTON)$/.test(document.activeElement?.tagName || '')) || k === 'o') { e.preventDefault(); location.href = `/admin/feedback/${id}/`; }
    else if (k === 'e') { e.preventDefault(); location.href = `/admin/feedback/${id}/#triage`; }
    else if (k === 'x' && rows.length) { e.preventDefault(); const b = el.querySelector('input[name="ids"]'); if (b) { b.checked = !b.checked; b.dispatchEvent(new Event('change')); } }
    else if (/^[1-5]$/.test(k)) { e.preventDefault(); const st = STATES[Number(k) - 1]; tiles.length ? moveTile(el, st) : moveReport(id, st); }
  });
}

// Report page: e (or arriving from the list with e) jumps to triage; 1-5 pick the state there.
{
  const triage = document.getElementById('triage');
  if (triage) {
    const state = triage.querySelector('select[name="status"]');
    const go = () => { triage.scrollIntoView({ block: 'start' }); state?.focus(); };
    if (location.hash === '#triage') requestAnimationFrame(go);
    document.addEventListener('keydown', e => {
      if (e.metaKey || e.ctrlKey || e.altKey || typing() || document.querySelector('dialog[open]')) return;
      if (e.key === 'e') { e.preventDefault(); go(); }
      else if (/^[1-5]$/.test(e.key) && state) { e.preventDefault(); state.value = STATES[Number(e.key) - 1]; go(); }
    });
  }
}

// Command menu (Cmd/Ctrl+K or /) and the shortcuts sheet (?).
{
  const dlg = document.querySelector('dialog.cmd'), keys = document.querySelector('dialog.keys');
  const input = dlg?.querySelector('input'), list = dlg?.querySelector('#cmd-list');
  const mac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
  for (const k of $$('[data-mod]')) k.textContent = mac ? '⌘' : 'Ctrl';
  for (const k of $$('.kbd[data-cmd]')) k.textContent = mac ? '⌘K' : 'Ctrl K';
  const showKeys = () => { dlg?.open && dlg.close(); keys?.showModal(); };
  for (const d of [dlg, keys]) d?.addEventListener('click', e => { if (e.target === d) d.close(); });
  if (dlg && input && list) {
    const pages = $$('.side nav a').map(a => ({ label: a.querySelector('span')?.textContent || a.textContent.trim(), hint: 'Page', href: a.getAttribute('href') }));
    const extra = [
      { label: 'New reports', hint: 'Filter', href: '/admin/feedback/?status=new' },
      { label: 'Assigned to me', hint: 'Filter', href: '/admin/feedback/?assignee=me' },
      { label: 'Unassigned', hint: 'Filter', href: '/admin/feedback/?assignee=none' },
      { label: 'P1 urgent', hint: 'Filter', href: '/admin/feedback/?priority=p1' },
      { label: 'Open the sample page', hint: 'Page', href: '/' },
      ...(document.querySelector('a[href="/admin/feedback/feedback.csv"]') ? [{ label: 'Export CSV', hint: 'Action', href: '/admin/feedback/feedback.csv' }] : []),
      ...(keys ? [{ label: 'Keyboard shortcuts', hint: 'Help', run: showKeys }] : []),
    ];
    let items = [], active = 0;
    const mark = () => {
      $$('li', list).forEach((li, i) => li.setAttribute('aria-selected', String(i === active)));
      input.setAttribute('aria-activedescendant', items.length ? `cmd-${active}` : '');
      list.children[active]?.scrollIntoView({ block: 'nearest' });
    };
    const go = i => { const x = items[i]; if (!x) return; if (x.run) x.run(); else location.href = x.href; };
    const render = () => {
      const q = input.value.trim(), ql = q.toLowerCase(), num = q.replace(/^#/, '');
      items = [];
      if (/^\d{1,9}$/.test(num)) items.push({ label: `Open report #${num}`, hint: 'Report', href: `/admin/feedback/${num}/` });
      items.push(...[...pages, ...extra].filter(x => !ql || x.label.toLowerCase().includes(ql)));
      if (q) items.push({ label: `Search reports for “${q}”`, hint: 'Search', href: `/admin/feedback/?q=${encodeURIComponent(q)}` });
      active = Math.min(active, Math.max(0, items.length - 1));
      list.replaceChildren(...items.map((x, i) => {
        const li = document.createElement('li');
        li.id = `cmd-${i}`; li.setAttribute('role', 'option');
        const a = document.createElement('span'); a.textContent = x.label;
        const h = document.createElement('span'); h.className = 'cmd-hint'; h.textContent = x.hint;
        li.append(a, h);
        li.addEventListener('mousemove', () => { if (active !== i) { active = i; mark(); } });
        li.addEventListener('click', () => go(i));
        return li;
      }));
      mark();
    };
    const open = () => { if (dlg.open) return; keys?.open && keys.close(); input.value = ''; active = 0; render(); dlg.showModal(); input.focus(); };
    input.addEventListener('input', () => { active = 0; render(); });
    input.addEventListener('keydown', e => {
      if (e.key === 'ArrowDown') { e.preventDefault(); active = (active + 1) % Math.max(1, items.length); mark(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); active = (active - 1 + items.length) % Math.max(1, items.length); mark(); }
      else if (e.key === 'Enter') { e.preventDefault(); go(active); }
    });
    for (const k of $$('[data-cmd]')) k.addEventListener('click', open);
    for (const k of $$('[data-keys]')) k.addEventListener('click', showKeys);
    document.addEventListener('keydown', e => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); dlg.open ? dlg.close() : open(); }
      else if (!typing() && !document.querySelector('dialog[open]') && e.key === '/') { e.preventDefault(); open(); }
      else if (!typing() && e.key === '?' && keys && !keys.open) { e.preventDefault(); showKeys(); }
    });
  }
}
