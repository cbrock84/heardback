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
