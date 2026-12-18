/* Contextual action discovery. This is a review entry point, never a runner. */
(function (global) {
  'use strict';
  const actionKey = /^[a-z][a-z0-9_]{0,95}$/;
  // Only universally declared record-draft actions; never infer a connector is usable.
  const limit = 3;
  const plain = (value, n) => typeof value === 'string' ? value.trim().slice(0,n) : '';

  function isQuestion(question) {
    return /^(?:(?:what (?:can|could) i (?:do|review) (?:here|with this)|what actions are available(?: here)?|what can you (?:do|build)(?: here)?|(?:show|list)(?: me)? (?:the )?(?:available|reviewable) actions(?: here)?))[?!.]*$/i
      .test(plain(question, 100).replace(/\s+/g,' '));
  }

  // Source inputs are live capability rows, the already-open record card, and
  // each module's existing button copy. The planning inventory is not read.
  function collect(offers, recordFor, titleFor) {
    const result = [], seen = new Set();
    for (const offer of Array.isArray(offers) ? offers : []) {
      const cap = offer?.cap, rec = offer?.rec;
      if (!cap || cap.active !== true || !actionKey.test(String(cap.capability || ''))
          || !plain(cap.target_table, 128) || (!cap.record_write || typeof cap.record_write !== 'object' || Array.isArray(cap.record_write)
            || !actionKey.test(String(cap.record_write.column || '')))
          || !plain(rec?.type, 100) || !plain(rec?.key, 200)) continue;
      const card = recordFor(rec);
      const name = plain(card?.name, 160), title = plain(titleFor(cap), 100);
      if (!name || !title || String(card.key) !== rec.key) continue;
      const key = plain(offer.key, 300);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      result.push({ key, capability:cap.capability, recordType:rec.type, recordKey:rec.key, targetTable:cap.target_table,
        title, name });
      if (result.length >= limit) break;
    }
    return result;
  }

  async function verify(options, readChoices) {
    const distinct = new Map();
    for (const row of options.slice(0,limit)) {
      if (!distinct.has(row.capability)) {
        distinct.set(row.capability,Promise.resolve().then(() => readChoices(row.capability))
          .then(result => !result?.error && Array.isArray(result?.data)
            && result.data.some(x => typeof x?.value === 'string' && x.value.trim()), () => false));
      }
    }
    const allowed = new Set();
    await Promise.all([...distinct].map(async ([key,pending]) => { if (await pending) allowed.add(key); }));
    return options.slice(0,limit).filter(row => allowed.has(row.capability));
  }

  function sameAction(a, b) {
    return a.capability === b.capability && a.recordType === b.recordType && a.recordKey === b.recordKey
      && a.targetTable === b.targetTable && a.key === b.key;
  }

  function restoreFocus(section, key, reveal) {
    const controls = Array.from(section.querySelectorAll('[data-action-choice-focus]'));
    const target = controls.find(el => el.getAttribute('data-action-choice-focus') === key && !el.disabled && !el.closest('[hidden]')) || section;
    target.focus({ preventScroll:true });
    if (reveal) section.scrollIntoView({ block:'nearest', inline:'nearest' });
  }

  function mount(host, { getOptions, review, close, pending, build }) {
    const doc = host.ownerDocument;
    const node = (tag, text, cls) => {
      const e = doc.createElement(tag);
      if (text) e.textContent = text;
      if (cls) e.className = cls;
      return e;
    };
    const section = node('section', '', 'tc-sheet tc-sheet--story');
    section.setAttribute('aria-label', 'Reviewable actions');
    section.setAttribute('data-beacon-action-choices','');
    section.tabIndex=-1;
    section.appendChild(node('h3', 'Reviewable actions'));
    section.appendChild(node('p', 'Choose an action to prepare its review card. SILO will check access and show any missing details before approval.', 'tc-muted'));
    const actions = node('div', '', 'tc-row');
    const status = node('p', '', 'tc-muted');
    status.setAttribute('role', 'status');
    const available = getOptions();
    if (pending) status.textContent = 'Checking what can be prepared for these records…';
    else if (!available.length) status.textContent = 'No reviewable actions were verified for the current records.';
    let selecting = false;
    for (const action of available) {
      const btn = node('button', 'Review: ' + action.title + ' · ' + action.name, 'bcn-btn tc-gh');
      btn.type = 'button';
      btn.setAttribute('data-action-choice-focus','review:'+action.key);
      btn.addEventListener('click', () => {
        if (selecting) return;
        const current = getOptions().find(row => sameAction(action,row));
        if (!current) {
          btn.disabled = true;
          status.textContent = 'This action is no longer available for that record. Ask again to refresh.';
          return;
        }
        selecting = true;
        btn.disabled = true;
        try {
          if (review(current) === false) {
            selecting = false;
            status.textContent = 'This record changed. Ask again to refresh the action choices.';
          }
        } catch {
          selecting = false;
          status.textContent = 'Could not open this review.';
          btn.disabled = false;
        }
      });
      actions.appendChild(btn);
    }
    if (typeof build === 'function') {
      const tracker = node('button','Start a private tracker','bcn-btn tc-gh');
      tracker.type = 'button';
      tracker.setAttribute('data-action-choice-focus','start-tracker');
      tracker.addEventListener('click',build);
      actions.appendChild(tracker);
    }
    const cancel = node('button','Close action choices','bcn-btn tc-gh');
    cancel.type = 'button';
    cancel.setAttribute('data-action-choice-focus','close');
    cancel.addEventListener('click',close);
    actions.appendChild(cancel);
    section.append(actions,status);
    host.prepend(section);
    return section;
  }
  global.SiloBeaconAvailableActions = Object.freeze({ isQuestion, collect, verify, sameAction, mount, restoreFocus });
})(window);
