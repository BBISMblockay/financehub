// ADJUSTING A PURCHASE-ORDER EMAIL FROM THE CHAT (plan change Y).
//
// Blake, 2026-12-08: "ask silo should train up and know how to queue the po
// email itself, adjust draft as needed and send accordingly." Queueing it was
// already here. This is the adjusting: who it goes to, who is copied, the
// subject, the wording. A change is applied to the QUEUED email, as the
// person, under the queue's own policy -- the same write the Factories page
// makes -- and the card is rebuilt from what was saved, so what a person
// presses is always what SILO holds.
//
// This file only decides what a usable change IS. It knows nothing about a
// vendor, a company or the database.

export const CHANGE_SUBJECT_MAX = 200;
export const CHANGE_BODY_MAX = 8000;
export const CHANGE_CC_MAX = 10;

const EMAIL = /^[^\s@<>(),;:"']+@[^\s@<>(),;:"']+\.[^\s@<>(),;:"']{2,}$/;
const address = (value) => String(value ?? '').trim().toLowerCase();

/**
 * @param {unknown} input  `{ to?, cc?, subject?, body? }` as the chat sent it
 * @returns {{ ok: true, changes: null | { to?: string, cc?: string[], subject?: string, body?: string } }
 *          | { ok: false, reason: string }}
 *   `changes: null` means nothing was asked for. A field that is present and
 *   unusable is a refusal, never a silent drop: sending the old wording after
 *   being asked to change it is the worst outcome here.
 */
export function cleanDraftChanges(input) {
  if (input === undefined || input === null) return { ok: true, changes: null };
  if (typeof input !== 'object' || Array.isArray(input)) return { ok: false, reason: 'the changes to that email could not be read' };
  const out = {};
  if (input.to !== undefined && input.to !== null) {
    const to = address(input.to);
    if (!EMAIL.test(to)) return { ok: false, reason: `"${String(input.to).slice(0, 80)}" is not an email address` };
    out.to = to;
  }
  if (input.cc !== undefined && input.cc !== null) {
    const list = (Array.isArray(input.cc) ? input.cc : [input.cc]).map(address).filter(Boolean);
    const bad = list.find((entry) => !EMAIL.test(entry));
    if (bad) return { ok: false, reason: `"${bad.slice(0, 80)}" is not an email address` };
    const unique = [...new Set(list)];
    if (unique.length > CHANGE_CC_MAX) return { ok: false, reason: `an email can copy at most ${CHANGE_CC_MAX} people` };
    out.cc = unique;
  }
  if (input.subject !== undefined && input.subject !== null) {
    const subject = String(input.subject).replace(/[\r\n]+/g, ' ').trim();
    if (!subject) return { ok: false, reason: 'the subject cannot be empty' };
    if (subject.length > CHANGE_SUBJECT_MAX) return { ok: false, reason: `the subject is longer than ${CHANGE_SUBJECT_MAX} characters` };
    out.subject = subject;
  }
  if (input.body !== undefined && input.body !== null) {
    const body = String(input.body).replace(/\r\n/g, '\n').trim();
    if (!body) return { ok: false, reason: 'the message cannot be empty' };
    if (body.length > CHANGE_BODY_MAX) return { ok: false, reason: `the message is longer than ${CHANGE_BODY_MAX} characters` };
    out.body = body;
  }
  return { ok: true, changes: Object.keys(out).length ? out : null };
}

/** Whether a reference means "the newest one" rather than naming one. */
export function meansNewest(ref) {
  return /^(?:the\s+|my\s+|our\s+)?(?:latest|newest|last|most\s+recent)(?:\s+(?:po|purchase\s+order|one))?$/i.test(String(ref ?? '').trim());
}
