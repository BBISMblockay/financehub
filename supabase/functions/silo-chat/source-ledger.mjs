// The sources of one answer, as they are really read.
//
// Every entry starts from a read that was actually sent and ends with what came
// back. Nothing here is planned, guessed or timed: a source the model only
// thought about is never listed. People see labels (silo_chat_schema_catalog
// .label), never a table, a statement or an id.
//
// States: checking    a read is out
//         read        at least one read came back, and the latest did
//         partial     some of it was read, and the latest read was refused or failed
//         unavailable nothing of it was read
// `empty` marks a source whose every finished read matched no rows.

export const OTHER_SOURCE = 'Other SILO records';
export const MAX_SOURCES = 40;

const clean = (v) => String(v ?? '').replace(/[\s\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 80);

/** relname -> label, from catalog rows. */
export function labelMap(rows) {
  const out = new Map();
  for (const r of Array.isArray(rows) ? rows : []) {
    const label = clean(r?.label);
    if (typeof r?.relname === 'string' && label) out.set(r.relname, label);
  }
  return out;
}

/** @param {{ publish?: ((sources: unknown[]) => PromiseLike<unknown>) | null, now?: () => Date }} [o] */
export function createSourceLedger({ publish = null, now = () => new Date() } = {}) {
  const entries = new Map();
  const list = () => [...entries.values()].map((e) => ({
    label: e.label,
    state: e.open ? 'checking' : !e.ok ? 'unavailable' : e.lastOk ? 'read' : 'partial',
    ...(e.at && e.ok && !e.open ? { read_at: e.at } : {}),
    ...(e.ok && !e.rows && !e.open ? { empty: true } : {}),
  }));

  // Writes go out one at a time, newest list only, and never hold a read up.
  let sending = null;
  let dirty = false;
  let closed = false;
  const pump = async () => {
    while (dirty && !closed) {
      dirty = false;
      try { await publish(list()); } catch { /* the answer never depends on it */ }
    }
    sending = null;
  };
  const changed = () => {
    if (!publish || closed) return;
    dirty = true;
    if (!sending) sending = pump();
  };

  return {
    list,
    /** A read is going out. Call the returned function once, with what came back. */
    start(labels) {
      const mine = [];
      for (const raw of new Set((labels || []).map(clean).filter(Boolean))) {
        let e = entries.get(raw);
        if (!e) {
          if (entries.size >= MAX_SOURCES) continue;
          entries.set(raw, e = { label: raw, open: 0, ok: 0, rows: 0, lastOk: false, at: null });
        }
        e.open += 1;
        mine.push(e);
      }
      if (mine.length) changed();
      let settled = false;
      return ({ ok, rows = null }) => {
        if (settled) return;
        settled = true;
        for (const e of mine) {
          e.open -= 1;
          e.lastOk = ok === true;
          if (ok === true) {
            e.ok += 1;
            e.rows += rows == null ? 1 : rows;
            e.at = now().toISOString();
          }
        }
        if (mine.length) changed();
      };
    },
    /** No more writes: the last one in flight is waited for. */
    async close() {
      closed = true;
      if (sending) await sending;
    },
  };
}
