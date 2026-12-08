// SETUP IS A PICK, NOT A PARAGRAPH (plan changes D and K).
//
// Live, 2026-12-07: a card went out carrying team "Silo" for a tracker whose
// team is "SIL", and the app refused it. The same night "which board should
// this go on?" was asked in prose of an account that has one board. Both are
// the same fault: a value that has to be one of the APP'S OWN values was
// treated as free text. Two things here, and neither knows a vendor:
//
//   fitToAllowed  -- before a card is raised, every argument the app's own
//                    published schema limits to a list is matched against that
//                    list. One fit is taken (and reported, so the card can say
//                    so). No fit, or several, is a choice for the person.
//   cleanChoice   -- the one shape a choice travels in, whoever raised it: the
//                    check above, or the model's offer_choice tool.
//
// A choice is buttons under the answer. Pressing one sends its words as the
// person's next message.

export const CHOICE_MAX_OPTIONS = 6;
export const CHOICE_LABEL_MAX = 60;
export const CHOICE_QUESTION_MAX = 140;

const clean = (value, max) => String(value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const fold = (value) => String(value ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '');

/** The values a schema property allows, or null where it allows anything. */
export function allowedValues(property) {
  if (!property || typeof property !== 'object') return null;
  const listed = Array.isArray(property.enum) ? property.enum
    : Array.isArray(property.oneOf) ? property.oneOf.map((o) => o?.const)
      : Array.isArray(property.anyOf) ? property.anyOf.map((o) => o?.const)
        : null;
  if (!listed) return null;
  const values = listed.filter((v) => typeof v === 'string' && v.trim());
  return values.length && values.length === listed.length ? values : null;
}

/** Which allowed value a given one means: the exact one, else the only one
 *  that is the same apart from case and punctuation, else the only one that
 *  contains it or is contained by it. Null when none or several fit. */
export function matchAllowed(given, allowed) {
  const text = typeof given === 'string' ? given.trim() : '';
  if (!text) return null;
  if (allowed.includes(text)) return text;
  const key = fold(text);
  if (!key) return null;
  const same = allowed.filter((v) => fold(v) === key);
  if (same.length === 1) return same[0];
  if (same.length > 1 || key.length < 3) return null;
  const near = allowed.filter((v) => { const k = fold(v); return k.length >= 3 && (k.includes(key) || key.includes(k)); });
  return near.length === 1 ? near[0] : null;
}

/**
 * Fit a proposed call's arguments to what the app's own schema allows.
 *
 * @param {Record<string, unknown>} args
 * @param {{ properties?: Record<string, unknown>, required?: string[] } | null | undefined} inputSchema
 * @returns {{ arguments: Record<string, unknown>,
 *             taken: Array<{ argument: string, from: unknown, to: string, only: boolean }>,
 *             choice: null | { argument: string, given: string | null, options: string[] } }}
 */
export function fitToAllowed(args, inputSchema) {
  const out = { ...(args && typeof args === 'object' ? args : {}) };
  const taken = [];
  const properties = inputSchema && typeof inputSchema === 'object' && inputSchema.properties
    && typeof inputSchema.properties === 'object' ? inputSchema.properties : {};
  const required = new Set(Array.isArray(inputSchema?.required) ? inputSchema.required : []);
  for (const [argument, property] of Object.entries(properties)) {
    const allowed = allowedValues(property);
    if (!allowed) continue;
    const has = Object.prototype.hasOwnProperty.call(out, argument) && out[argument] !== null && out[argument] !== '';
    if (!has) {
      if (!required.has(argument)) continue;
      // THE ONLY OPTION IS TAKEN, and said so, rather than asked about.
      if (allowed.length === 1) {
        out[argument] = allowed[0];
        taken.push({ argument, from: null, to: allowed[0], only: true });
        continue;
      }
      return { arguments: out, taken, choice: { argument, given: null, options: allowed } };
    }
    if (typeof out[argument] !== 'string') continue; // not this check's business
    const fit = matchAllowed(out[argument], allowed);
    if (fit === null) {
      return { arguments: out, taken, choice: { argument, given: clean(out[argument], CHOICE_LABEL_MAX), options: allowed } };
    }
    if (fit !== out[argument]) {
      taken.push({ argument, from: out[argument], to: fit, only: false });
      out[argument] = fit;
    }
  }
  return { arguments: out, taken, choice: null };
}

/** How an argument's name reads to a person: `team_id` -> "team". */
export function argumentNoun(argument) {
  const words = String(argument ?? '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_\-.]+/g, ' ')
    .toLowerCase().split(/\s+/).filter((w) => w && !['id', 'ids', 'key', 'name', 'uuid'].includes(w));
  return clean(words.join(' '), 40) || 'option';
}

/**
 * The one shape a choice travels in, or null where there is nothing to pick
 * from. Two to six options; one option is not a choice (take it), and more
 * than six is a list to read, not buttons.
 *
 * @param {{ question?: unknown, options?: unknown }} input
 * @returns {null | { question: string, options: Array<{ label: string, ask: string }> }}
 */
export function cleanChoice(input) {
  const question = clean(input?.question, CHOICE_QUESTION_MAX);
  const seen = new Set();
  const options = [];
  for (const raw of Array.isArray(input?.options) ? input.options : []) {
    const label = clean(typeof raw === 'string' ? raw : raw?.label, CHOICE_LABEL_MAX);
    const ask = clean(typeof raw === 'string' ? raw : (raw?.ask || raw?.label), 240);
    if (!label || !ask || seen.has(label.toLowerCase())) continue;
    seen.add(label.toLowerCase());
    options.push({ label, ask });
  }
  if (!question || options.length < 2 || options.length > CHOICE_MAX_OPTIONS) return null;
  return { question, options };
}
