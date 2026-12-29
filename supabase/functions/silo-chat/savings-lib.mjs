// Ways to send less with each question, each behind its own name so they can
// be compared on the same asks before any is switched on for people.
//
// LIVE_SAVINGS is what every ordinary question gets: the two that send the
// model the same words for less (measured 2026-12-29). A scenario-bank ask may
// name others (bank_savings), only in a workspace that allows the bank.
//
//   transcript  cache the growing conversation, so a later round reads the
//               earlier query results back instead of paying for them again.
//               The model sees the same words.
//   steady      move the instructions that do not depend on the question into
//               the hour-long block. The same words, in a different place.
//   apps        list connected tools by name, and fetch how to call one when
//               it is needed (describe_connected_tools).
//   index       list tables without their column names; the full card comes
//               from describe_relations.

import { buildConnectionsSection, mayCall, mayPropose, resolveConnection } from './connections-lib.mjs';

export const SAVINGS = Object.freeze(['transcript', 'steady', 'apps', 'index']);
export const LIVE_SAVINGS = Object.freeze(['transcript', 'steady']);

/** Whether a workspace lets the scenario bank choose how it is answered.
 *  @param {unknown} meta the active workspace's entities.meta */
export function bankAllowed(meta) {
  return Boolean(meta) && typeof meta === 'object'
    && /** @type {Record<string, unknown>} */ (meta).scenario_bank === 'allowed';
}

/** The savings one request runs with.
 *  @param {unknown} asked the request's bank_savings (an array replaces the live set)
 *  @param {unknown} meta the active workspace's entities.meta
 *  @returns {Set<string>} */
export function requestSavings(asked, meta) {
  if (!Array.isArray(asked) || !bankAllowed(meta)) return new Set(LIVE_SAVINGS);
  return new Set(SAVINGS.filter((s) => asked.includes(s)));
}

// Blocks the API accepts a cache marker on. A thinking block is not one.
const CACHEABLE = new Set(['text', 'tool_result', 'image', 'document']);

/** The transcript with a cache marker on its newest user turn. A copy: the
 *  caller's own messages never carry the marker, so it moves forward with each
 *  round instead of piling up past the API's limit of four.
 *  @param {Array<{ role: string, content: unknown }>} messages */
export function cacheTranscript(messages) {
  const last = messages[messages.length - 1];
  // An assistant turn left open to be resumed must go back exactly as it came.
  if (!last || last.role !== 'user') return messages;
  const blocks = typeof last.content === 'string' ? [{ type: 'text', text: last.content }]
    : Array.isArray(last.content) ? last.content : [];
  const end = blocks[blocks.length - 1];
  if (!end || !CACHEABLE.has(end.type) || (end.type === 'text' && !String(end.text || '').trim())) return messages;
  return [...messages.slice(0, -1),
    { ...last, content: [...blocks.slice(0, -1), { ...end, cache_control: { type: 'ephemeral' } }] }];
}

export const DESCRIBE_CONNECTED_TOOL = Object.freeze({
  name: 'describe_connected_tools',
  description: 'How to call the tools of ONE connected system: what each does and the arguments it takes. "Connected systems" lists only their names, so call this before the first call to, or proposal for, a system in an answer. It reads nothing from that system.',
  input_schema: {
    type: 'object',
    properties: { connection: { type: 'string', description: 'The connection\'s label, exactly as it appears under "Connected systems".' } },
    required: ['connection'],
  },
});

/** The Connected systems section with each tool by name only. The rules above
 *  the list are the full section's own, so the two cannot drift.
 *  @param {Array<any>} connections */
export function briefConnectionsSection(connections) {
  const full = buildConnectionsSection(connections);
  if (!full) return '';
  const lines = [full.split('\n\n### ')[0],
    'Tools are listed by name. Call describe_connected_tools for a system before the first time you use one of its tools; never guess an argument.'];
  for (const c of (connections || []).filter((x) => x.enabled && (x.tool_allowlist || []).length)) {
    const names = c.tool_allowlist;
    const reads = names.filter((n) => mayCall(c, n).ok);
    const writes = names.filter((n) => mayPropose(c, n).ok);
    const off = names.filter((n) => !reads.includes(n) && !writes.includes(n));
    lines.push('', `### ${c.label}`);
    if (c.last_error) lines.push(`Last check failed: ${String(c.last_error).slice(0, 200)}. A call may well fail; say so plainly rather than guessing.`);
    if (reads.length) lines.push(`Read: ${reads.join(', ')}`);
    if (writes.length) lines.push(`Changes something, propose only: ${writes.join(', ')}`);
    if (off.length) lines.push(`Disabled until marked as changing something in Tools: ${off.join(', ')}`);
  }
  return lines.join('\n');
}

/** What describe_connected_tools answers.
 *  @param {Array<any>} connections @param {unknown} label */
export function describeConnectedTools(connections, label) {
  const found = resolveConnection(connections, label);
  const section = found ? buildConnectionsSection([found]) : '';
  if (!section) return 'Error: no connected system by that name. Use a label exactly as it appears under "Connected systems".';
  return section.slice(section.indexOf('### '));
}

/** The table index without column names.
 *  @param {string} indexText what buildSchemaIndex returned */
export function namesOnlyIndex(indexText) {
  const text = String(indexText || '');
  if (!text) return '';
  const lines = text.split('\n').filter((l) => !l.startsWith('    columns: '));
  const partial = lines[0].includes('THIS LIST IS NOT THE WHOLE DATABASE');
  lines[0] = `${partial
    ? 'The tables and views this workspace\'s own questions use. THIS LIST IS NOT THE WHOLE DATABASE: a name missing from it is a reason to call find_relations with the words of the question, never proof that SILO holds no such data.'
    : 'Everything available in this workspace\'s database. If a name you expected is not in the list, it does not exist.'
  } Column names are NOT listed here. Before you query a relation that has no full card above, call describe_relations for it (several at once), and use only the column names its card gives. Never guess a column:`;
  return lines.join('\n');
}
