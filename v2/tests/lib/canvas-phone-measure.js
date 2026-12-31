/* What the canvas looks like on a phone, measured in the page: the browser suite
 * and the signed-in play (scripts/beacon-bank/live/phone.mjs) ask the same. */
'use strict';

/** What a person sees on the screen now, measured in the page. */
const measure = () => {
  const W = innerWidth, H = innerHeight, box = (n) => { const r = n.getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right) }; };
  const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 1 && r.height > 1 && e.checkVisibility({ visibilityProperty: true, opacityProperty: true }); };
  const root = document.querySelector('dialog[open]') || document.getElementById('silo-app');
  const name = (e) => (e.getAttribute('aria-label') || e.textContent || e.placeholder || e.className || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  const hits = [...root.querySelectorAll('button, a.bcn-btn, input, select, textarea, summary, [data-silo-tabbar] a')].filter(vis).filter((e) => !e.closest('.silo-sidebar, .tc-chats, [inert]'));
  const small = hits.filter((e) => { const r = (e.type === 'checkbox' && e.closest('label') || e).getBoundingClientRect(); return r.width < 43.5 || r.height < 43.5; }).map(name);
  const fields = [...root.querySelectorAll('input:not([type=checkbox]), select, textarea')].filter(vis);
  const letters = fields.filter((e) => parseFloat(getComputedStyle(e).fontSize) < 16).map(name);
  const main = document.querySelector('.silo-main'), scrolls = (e) => { for (let n = e.parentElement; n && n !== main; n = n.parentElement) if (/auto|scroll/.test(getComputedStyle(n).overflowX)) return true; return false; };
  const off = hits.filter((e) => { const r = e.getBoundingClientRect(); return (r.left < -1 || r.right > W + 1) && !scrolls(e); }).map(name);
  const ask = [...document.querySelectorAll('.tc-bottom .tc-cmd')].find(vis), bar = document.querySelector('[data-silo-tabbar]'), head = document.querySelector('.tc-bar-top');
  const m0 = main.getBoundingClientRect();
  return { W, H, small, letters, off, sideways: Math.max(document.documentElement.scrollWidth - W, main.scrollWidth - main.clientWidth, main.scrollLeft), ask: ask && box(ask), bar: bar && vis(bar) ? box(bar) : null, head: head && vis(head) ? box(head) : null, main: { top: m0.top, bottom: m0.bottom, left: m0.left } };
};
/** Down the page a screen at a time: is Ask always whole, and the header there? */
const downThePage = async () => {
  const main = document.querySelector('.silo-main'), out = [];
  for (let y = 0, n = 0; n < 40; y += main.clientHeight / 2, n++) {
    main.scrollTop = y;
    await new Promise((r) => requestAnimationFrame(r));
    const a = document.querySelector('.tc-bottom .tc-cmd input').getBoundingClientRect(), h = document.querySelector('.tc-bar-top').getBoundingClientRect();
    const at = (x, yy) => document.elementFromPoint(x, yy);
    // What stands there instead, for whoever reads the failure.
    const under = (r, x, yy) => { const n = at(x, yy); return ` (${Math.round(r.left)},${Math.round(r.top)}, under ${n ? n.tagName.toLowerCase() + '.' + n.className : 'nothing'})`; };
    if (!(a.height > 20 && a.bottom <= innerHeight && at(a.left + 20, a.top + a.height / 2)?.closest('.tc-bottom'))) out.push('Ask is gone at ' + Math.round(main.scrollTop) + under(a, a.left + 20, a.top + a.height / 2));
    if (!(h.top >= -0.5 && at(h.left + 60, h.top + 26)?.closest('.tc-bar-top'))) out.push('the header is gone at ' + Math.round(main.scrollTop) + under(h, h.left + 60, h.top + 26));
    if (main.scrollTop + main.clientHeight >= main.scrollHeight - 1) break;
  }
  main.scrollTop = 0;
  return out.join('; ');
};
const problems = (m) => [m.sideways > 1 && 'sideways ' + m.sideways, m.small.length && 'small: ' + m.small.join(', '), m.letters.length && 'letters: ' + m.letters.join(', '), m.off.length && 'off the side: ' + m.off.join(', ')].filter(Boolean).join('; ');

/** A review's foot ends its form, or stands on Ask while the form goes on under
 * it; anywhere else and it covers what is being filled in. */
const footPlace = () => {
  const foot = [...document.querySelectorAll('.tc-review-foot')].find((n) => n.checkVisibility()), ask = document.querySelector('.tc-bottom').getBoundingClientRect();
  if (!foot) return 'no foot';
  const f = foot.getBoundingClientRect(), form = foot.closest('.tc-review').getBoundingClientRect(), want = Math.min(form.bottom, ask.top);
  if (Math.abs(f.bottom - want) > 2) return `the send's line ends at ${Math.round(f.bottom)}, not ${Math.round(want)}`;
  // Every field, and the send, can be brought to where a thumb lands on it.
  const main = document.querySelector('.silo-main'), was = main.scrollTop, out = [];
  for (const n of foot.closest('.tc-review').querySelectorAll('input, select, textarea, .tc-review-foot button')) {
    if (!n.checkVisibility()) continue;
    n.scrollIntoView({ block: 'center' });
    const r = n.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + Math.min(r.height / 2, 22));
    if (hit !== n && !n.contains(hit)) out.push(`${n.getAttribute('aria-label') || n.name || n.className} is under ${hit ? hit.className || hit.tagName : 'nothing'}`);
  }
  main.scrollTop = was;
  return out.join('; ');
};

module.exports = { measure, downThePage, problems, footPlace };
