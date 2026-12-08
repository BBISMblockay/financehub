// NEXT STEPS AS BUTTONS (plan change F).
//
// "NO GENERIC FOLLOW-UP OFFERS" was being read as "offer nothing", so a "no"
// ended the conversation: 161 of 529 answers in 60 days carried "I can't"
// wording and nearly none said what WOULD work. An answer may now end with up
// to two next steps, each one a thing the person can press and SILO will take
// as their next message. The model writes them in a fenced block; this file
// takes the block OUT of the answer and decides which lines may be shown.
//
// A step is a message the person sends by pressing, in their own name. So it
// is held to what a person could type, and anything that reads like a place
// to go, a thing to paste or a promise is dropped rather than shown: a button
// that leads nowhere is the dead end this exists to remove.

export const NEXT_STEPS_MAX = 2;
export const NEXT_LABEL_MAX = 48;
export const NEXT_ASK_MAX = 240;

/** What the bubble says when the model wrote nothing but the block. */
export const NEXT_ONLY_ANSWER = 'Here is what I can do next.';
export const NOTHING_TO_SAY = 'I do not have an answer for that yet. Try asking it another way.';

/** The instruction, for the request block. Short on purpose. */
export const NEXT_STEPS_RULE = [
  '## Next steps the person can press',
  'You MAY end an answer with up to two next steps, each something you can actually do here if they press it: a',
  'follow-up you can answer from this workspace\'s data, an action listed above, or a read of a connected system.',
  'Offer one where it moves the work forward, and ALWAYS where you had to say no to something: "not that, but',
  'this". Write them as the LAST thing in the answer, in exactly this form, and do not mention them in the prose:',
  '```silo-next',
  'Short button label | the full request, worded as the person would type it',
  '```',
  'Never a step that sends the person somewhere else, asks them for an id, or that you could not carry out.',
].join('\n');

const BLOCK = /\n?```silo-next[ \t]*\n([\s\S]*?)(?:\n```|$)/g;

// A press must be something SILO runs, never an errand for the person.
const ERRAND = /\b(?:go to|open the|visit|navigate|log ?in to|sign in to|contact|reach out|ask (?:your|the|an) (?:admin|manager|team)|paste|copy|https?:\/\/|www\.)/i;
const clean = (value) => String(value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();

/** Take the next-step block out of an answer.
 *
 *  @param {string} text
 *  @param {{ max?: number, allow?: boolean }} [opts]  allow false strips the
 *         block and returns no steps (a workspace the feature is off for).
 *  @returns {{ text: string, steps: Array<{ label: string, ask: string }> }} */
export function takeNextSteps(text, { max = NEXT_STEPS_MAX, allow = true } = {}) {
  const source = String(text ?? '');
  const lines = [];
  const stripped = source.replace(BLOCK, (_m, body) => {
    for (const line of String(body).split('\n')) lines.push(line);
    return '';
  }).replace(/\s+$/, '');
  if (!allow) return { text: stripped || NOTHING_TO_SAY, steps: [] };

  const steps = [];
  const seen = new Set();
  for (const raw of lines) {
    if (steps.length >= max) break;
    const line = clean(raw).replace(/^[-*\d.)\s]+/, '');
    if (!line) continue;
    const cut = line.indexOf('|');
    const label = clean(cut === -1 ? line : line.slice(0, cut));
    const ask = clean(cut === -1 ? line : line.slice(cut + 1));
    if (label.length < 3 || label.length > NEXT_LABEL_MAX) continue;
    if (ask.length < 3 || ask.length > NEXT_ASK_MAX) continue;
    if (ERRAND.test(label) || ERRAND.test(ask)) continue;
    const key = ask.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    steps.push({ label, ask });
  }
  // AN ANSWER THAT WAS ONLY A BLOCK. The block still never reaches the person
  // as text (review, cycle 1: stripping the fences left the raw
  // `label | request` line in the bubble and no button). The buttons that
  // passed are kept under one neutral line; with none, the line says so.
  if (!stripped) return { text: steps.length ? NEXT_ONLY_ANSWER : NOTHING_TO_SAY, steps };
  return { text: stripped, steps };
}
