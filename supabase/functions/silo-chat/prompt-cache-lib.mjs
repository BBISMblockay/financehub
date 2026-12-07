// The cached prefix of an Ask SILO request, and how to keep it warm.
//
// WHY THIS EXISTS. Measured on production 2026-12-06: a typed question whose
// cache had gone cold wrote 41,599 tokens at the one-hour rate and cost ~41c;
// the same question 42 seconds later read them back and cost ~7.5c. The write
// is 33c of that 41c. Anthropic's caching docs settle what to do about it: a
// cache READ refreshes the entry's timer at no extra cost, on either TTL. So a
// cheap request that reads the prefix while a workspace is being used keeps the
// next question on the read price instead of the write price.
//
// WHAT THE PREFIX IS. The provider renders tools -> system -> messages, so the
// first cache_control breakpoint covers the TOOL DEFINITIONS as well as the
// system blocks before it. buildSystemBlocks sends three blocks -- core (1h),
// workspace (1h), request (5m) -- so the hour-long entry is
// tools + core + workspace. That, and only that, is what a keep-alive may
// send: appending the request block would make the keep-alive write a
// different, useless entry.
//
// WHY A FINGERPRINT. The keep-alive runs in its own function and builds the
// prefix from its own reads. If anything it builds differs by one byte -- a
// stale deploy, a view that returns nothing without a signed-in caller, a
// workspace whose relation list has just changed -- it writes an entry no
// question will ever read, and that failure is invisible: the keep-alive
// succeeds, the next question still pays 41c, and nothing reports it. So every
// answered question records the fingerprint of its own prefix, and the
// keep-alive sends nothing unless its fingerprint is one a real question has
// just used. A mismatch is recorded and costs nothing.

/** Placeholder user message for a keep-alive. Any non-whitespace string works:
 *  it is read during prefill and never answered, because max_tokens is 0. */
export const WARM_PLACEHOLDER = 'warmup';

/** The blocks cached for an hour, in order -- the ones a keep-alive replays.
 *  Identified by their TTL rather than by position, so adding a block cannot
 *  silently change what the keep-alive sends. */
export function cachedPrefixBlocks(blocks) {
  return (Array.isArray(blocks) ? blocks : [])
    .filter((b) => b && b.cache_control && b.cache_control.ttl === '1h' && typeof b.text === 'string');
}

/** What a keep-alive sends as `system`: the hour-long blocks exactly as the
 *  answer path built them, so the last breakpoint still sits on the last block
 *  a real question shares. Returns [] when there is no hour-long block, which
 *  is the caller's signal to send nothing at all. */
export function warmSystemBlocks(blocks) {
  return cachedPrefixBlocks(blocks).map((b) => ({ ...b, cache_control: { ...b.cache_control } }));
}

/** The exact bytes the provider caches, as one string: the tool definitions as
 *  they are serialised onto the wire, then each hour-long block's text. The
 *  separator is a NUL so no block's content can fake a boundary. */
export function prefixPayload({ tools, blocks }) {
  return [JSON.stringify(Array.isArray(tools) ? tools : []),
    ...cachedPrefixBlocks(blocks).map((b) => b.text)].join('\u0000');
}

/** The fingerprint of each PIECE of the prefix: the tool list, then each
 *  hour-long block in order. One hash says the two paths disagree; these say
 *  WHERE. Measured need, 2026-12-07: the keep-alive's first production window
 *  reported a mismatch and the single hash could not say whether the tools,
 *  the core or the workspace block had moved, which left the only diagnosis
 *  available a guess. */
export async function prefixBlockHashes({ tools, blocks }) {
  const parts = [JSON.stringify(Array.isArray(tools) ? tools : []),
    ...cachedPrefixBlocks(blocks).map((b) => b.text)];
  const labels = ['tools', ...cachedPrefixBlocks(blocks).map((_, i) => `block_${i}`)];
  const out = {};
  for (const [i, part] of parts.entries()) out[labels[i]] = await sha256Hex(part);
  return out;
}

/** SHA-256 of a string, hex. */
async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** SHA-256 of that payload, hex. Both the answer path (Deno) and the
 *  keep-alive (Deno, and node under test) have Web Crypto, so one
 *  implementation serves all three. */
export async function promptPrefixSha256({ tools, blocks }) {
  return sha256Hex(prefixPayload({ tools, blocks }));
}
