// One look for every review on the canvas: the record as its page shows it
// (what it is, its name, a few facts), the fields being changed with the
// current value beside the new one, what the change does, and one press that
// says what it will do. The result replaces the press.
//
//   const card = reviewCard(doc, { kind: 'Payment request', title: 'Change an amount' });
//   card.body.append(...)          // rows, pickers, tables
//   card.setRecord('BANK-491', ['Approved', 'Due Jan 1'])
//   card.setEffect(['Amount due $125 → $140'])
//   card.done('BANK-491 is now $140')   /   card.problem('…')

const pad = (n) => String(n).padStart(2, '0');

export function reviewCard(d, { kind = '', title = '', who = 'Saved as you' } = {}) {
  const node = (tag, text = '', cls = '') => { const n = d.createElement(tag); if (text) n.textContent = text; if (cls) n.className = cls; return n; };
  const el = node('section', '', 'tc-sheet tc-native-work tc-review');
  const head = node('header', '', 'tc-review-head');
  const mark = node('span', initials(kind || title), 'tc-review-mark'); mark.setAttribute('aria-hidden', 'true');
  const words = node('div', '', 'tc-review-words');
  const kindEl = node('p', kind, 'tc-review-kind'); kindEl.hidden = !kind;
  const titleEl = node('h2', title, 'tc-review-title');
  const chips = node('div', '', 'tc-review-chips'); chips.hidden = true;
  words.append(kindEl, titleEl, chips);
  head.append(mark, words);
  const body = node('div', '', 'tc-review-body');
  const effect = node('div', '', 'tc-review-effect'); effect.hidden = true;
  const note = node('p', '', 'tc-review-note'); note.setAttribute('aria-live', 'polite'); note.hidden = true;
  const foot = node('footer', '', 'tc-review-foot');
  const whoEl = node('span', who, 'tc-review-who');
  const actions = node('div', '', 'tc-review-actions');
  foot.append(whoEl, actions);
  const outcome = node('div', '', 'tc-review-outcome'); outcome.hidden = true; outcome.setAttribute('role', 'status');
  el.append(head, body, effect, note, foot, outcome);

  function setChips(list) {
    chips.replaceChildren();
    for (const c of (list || []).filter(Boolean).slice(0, 4)) {
      const status = typeof c === 'object' && c.status;
      chips.append(node('span', String(typeof c === 'object' ? c.text : c).slice(0, 60), 'tc-review-chip' + (status ? ' tc-review-chip--status' : '')));
    }
    chips.hidden = !chips.children.length;
  }
  return {
    el, head, body, foot, actions, note,
    setKind(k) { kindEl.textContent = k || ''; kindEl.hidden = !k; mark.textContent = initials(k || titleEl.textContent); },
    setTitle(t) { titleEl.textContent = t || title; },
    setRecord(name, facts) { titleEl.textContent = name || title; setChips(facts); },
    setChips,
    setEffect(lines) {
      effect.replaceChildren();
      for (const l of (lines || []).filter(Boolean).slice(0, 6)) effect.append(node('span', l, 'tc-review-effect-item'));
      effect.hidden = !effect.children.length;
    },
    setNote(text) { note.textContent = text || ''; note.hidden = !text; },
    working(on) { el.toggleAttribute?.('data-working', !!on); if (on) { outcome.hidden = true; } },
    done(line, links = []) {
      outcome.className = 'tc-review-outcome tc-review-outcome--done';
      const now = new Date();
      outcome.replaceChildren(node('span', '✓', 'tc-review-check'));
      const t = node('span', '', 'tc-review-outcome-words');
      t.append(node('b', line), node('small', 'Changed by you through SILO · ' + now.getHours() + ':' + pad(now.getMinutes())));
      outcome.append(t);
      for (const a of links) if (a) outcome.append(a);
      outcome.hidden = false; foot.hidden = true; effect.hidden = true;
      el.setAttribute('data-review-state', 'done');
    },
    problem(text) {
      outcome.className = 'tc-review-outcome tc-review-outcome--problem';
      outcome.replaceChildren(node('span', '!', 'tc-review-check'), node('span', text, 'tc-review-outcome-words'));
      outcome.hidden = false;
      el.setAttribute('data-review-state', 'problem');
    },
    clearOutcome() { outcome.hidden = true; outcome.replaceChildren(); foot.hidden = false; el.removeAttribute?.('data-review-state'); },
  };
}

// A field being changed: its name, the value it has now, and the new value.
export function changeRow(d, { label, control, wide = false }) {
  const node = (tag, text = '', cls = '') => { const n = d.createElement(tag); if (text) n.textContent = text; if (cls) n.className = cls; return n; };
  const el = node('label', '', 'tc-review-row' + (wide ? ' tc-review-row--wide' : ''));
  const name = node('span', label, 'tc-review-label');
  const was = node('span', '', 'tc-review-was'); was.hidden = true;
  const arrow = node('span', '→', 'tc-review-arrow'); arrow.hidden = true; arrow.setAttribute('aria-hidden', 'true');
  el.append(name, was, arrow, control);
  let current = null;
  const row = {
    el, name,
    setWas(v) {
      current = v == null ? null : String(v);
      was.textContent = current === null || current === '' ? '—' : current;
      // A long text is edited in place: its current words are already in it.
      was.hidden = current === null || wide; arrow.hidden = current === null || wide;
      row.mark();
    },
    mark() {
      const changed = current !== null && String(control.value ?? '').trim() !== current;
      if (el.classList) el.classList.toggle('is-changed', changed);
      return changed;
    },
    get was() { return current; },
  };
  return row;
}

// The words a press uses: what it will do, not "Confirm".
export function pressWords(changes, fallback) {
  if (changes.length === 1) {
    const [c] = changes;
    const v = String(c.to ?? '').trim();
    return v && v.length <= 24 ? 'Change ' + c.title.toLowerCase() + ' to ' + v : 'Save ' + c.title.toLowerCase();
  }
  if (changes.length > 1) return 'Save ' + changes.length + ' changes';
  return fallback;
}

// "payment_requests" -> "Payment request"
export function kindOf(table) {
  const w = String(table || '').replace(/^beacon_|_v$/g, '').replace(/_/g, ' ').trim();
  if (!w) return '';
  const one = /ies$/.test(w) ? w.replace(/ies$/, 'y') : /(ss|us)$/.test(w) ? w : w.replace(/s$/, '');
  return one.charAt(0).toUpperCase() + one.slice(1);
}

function initials(s) {
  const w = String(s || '').trim().split(/\s+/).filter(Boolean);
  return ((w[0]?.[0] || '') + (w[1]?.[0] || '')).toUpperCase() || '·';
}
