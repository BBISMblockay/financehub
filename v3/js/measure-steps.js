/* A measure as a row of steps: Total of Net Sales, ÷, Total of Orders.
 *
 * Steps are only a way to write a formula. The formula is what is saved, and
 * steps are read back out of it, so the two can never disagree. A formula that
 * says something steps cannot (an if, a nested bracket) comes back as null and
 * is edited as text.
 *
 *   { op, agg, field, where: { field, value } }    a column
 *   { op, input: 'growth', label, value, isNew }   a number people can change
 *   { op, number: 12 }                             a number that stays put
 */
'use strict';
(function (global) {
  const AGGS = [['sum', 'Total'], ['avg', 'Average'], ['max', 'Highest'], ['min', 'Lowest'], ['total', 'Grand total']];
  const OPS = [['/', '÷ divide by'], ['*', '× multiply by'], ['+', '+ add'], ['-', '− subtract']];
  const WRITTEN = { avg: 'average', max: 'max', min: 'min' };

  const filled = (s) => (s.field !== undefined ? !!s.field
    : s.input !== undefined ? !s.isNew || (s.value !== '' && Number.isFinite(Number(s.value)))
      : s.number !== '' && Number.isFinite(Number(s.number)));

  function stepText(s) {
    if (s.input !== undefined) return `{{${s.input}}}`;
    if (s.field === undefined) return Number(s.number) < 0 ? `(${Number(s.number)})` : String(Number(s.number));
    const name = global.SiloFormula.nameIn(s.field);
    // A quote inside a value cannot be written in a formula, so it is not offered.
    const where = s.where ? `, ${global.SiloFormula.nameIn(s.where.field)} = "${s.where.value}"` : '';
    if (s.agg === 'total') return `total(${where ? `sum(${name}${where})` : name})`;
    if (s.agg === 'sum' || !s.agg) return where ? `sum(${name}${where})` : name;
    return `${WRITTEN[s.agg]}(${name}${where})`;
  }

  /** The formula these steps write, worked left to right. '' until every step is filled. */
  function toFormula(steps) {
    if (!steps.length || !steps.every(filled)) return '';
    return steps.reduce((text, s, i) => {
      if (!i) return stepText(s);
      const left = i > 1 ? `(${text})` : text;
      return `${left} ${s.op} ${stepText(s)}`;
    }, '');
  }

  function readStep(n) {
    if (n.k === 'num') return { number: n.v };
    if (n.k === 'neg' && n.arg.k === 'num') return { number: -n.arg.v };
    if (n.k === 'input') return { input: n.v };
    if (n.k === 'name') return { agg: 'sum', field: n.v, where: null };
    if (n.k === 'total') {
      const inner = readStep(n.arg);
      return inner && inner.agg === 'sum' ? { ...inner, agg: 'total' } : null;
    }
    if (n.k !== 'roll' || !n.arg || !['sum', 'avg', 'min', 'max'].includes(n.fn) || n.where.length > 1) return null;
    const c = n.where[0];
    if (c && (c.op !== '=' || c.right.k !== 'text')) return null;
    return { agg: n.fn, field: n.arg.v, where: c ? { field: c.field, value: c.right.v } : null };
  }

  /** The steps a formula is made of, or null when it says more than steps can. */
  function fromFormula(formula) {
    const parsed = global.SiloFormula.parse(formula);
    if (parsed.error) return null;
    const out = [];
    let n = parsed.ast;
    for (; n.k === 'op'; n = n.l) {
      const s = readStep(n.r);
      if (!s) return null;
      out.unshift({ op: n.op, ...s });
    }
    const first = readStep(n);
    return first ? [first].concat(out) : null;
  }

  // ── Ready-made ─────────────────────────────────────────────────────────
  const one = (label) => (/(ss|us|is)$/i.test(label) || !/s$/i.test(label) ? label
    : /ies$/i.test(label) ? label.replace(/ies$/i, 'y') : /(ch|sh|x)es$/i.test(label) ? label.replace(/es$/i, '') : label.replace(/s$/i, ''));
  const lower = (label) => (/^[A-Z0-9]+$/.test(label) ? label : label.toLowerCase());

  /**
   * Measures worth starting from, made out of the columns this tile has.
   *
   * @param columns [{ name, label, semantic, group }] the ones that add up;
   *   `group` tells which report a column came from.
   * @param main  the money column the tile is about
   * @param split { field, value, label } the biggest value of a short text column
   */
  function readyMade({ columns, main, split }) {
    const out = [];
    const col = (c, x) => ({ agg: 'sum', field: c.name, where: null, ...x });
    const add = (label, semantic, steps) => { if (!out.some((m) => m.label === label)) out.push({ label, semantic, steps }); };
    const money = columns.filter((c) => c.semantic === 'currency');
    const counts = columns.filter((c) => c.semantic === 'count');
    const lead = columns.find((c) => c.name === main) || money[0] || columns[0];
    if (!lead) return out;
    const others = money.filter((c) => c !== lead);
    const brought = others.filter((c) => c.group !== lead.group);

    if (lead.semantic === 'currency') {
      for (const c of brought.slice(0, 2)) {
        add(`${lead.label} per $1 of ${c.label}`, 'currency', [col(lead), col(c, { op: '/' })]);
        add(`${c.label} % of ${lead.label}`, 'fraction', [col(c), col(lead, { op: '/' })]);
      }
      for (const n of counts.filter((c) => c.group === lead.group).slice(0, 2)) {
        add(`${lead.label} per ${lower(one(n.label))}`, 'currency', [col(lead), col(n, { op: '/' })]);
      }
    }
    if (split) add(`${split.label} share of ${lead.label}`, 'fraction', [col(lead, { where: { field: split.field, value: split.value } }), col(lead, { op: '/' })]);
    add(`Share of ${lead.label}`, 'fraction', [col(lead), col(lead, { op: '/', agg: 'total' })]);
    for (const c of others.filter((x) => x.group === lead.group).slice(0, 2)) {
      add(`${c.label} % of ${lead.label}`, 'fraction', [col(c), col(lead, { op: '/' })]);
    }
    for (const c of brought.slice(0, 2)) {
      for (const n of counts.filter((x) => x.group === c.group).slice(0, 1)) {
        add(`${c.label} per ${lower(one(n.label))}`, 'currency', [col(c), col(n, { op: '/' })]);
      }
    }
    return out.slice(0, 8);
  }

  global.SiloMeasureSteps = { AGGS, OPS, filled, toFormula, fromFormula, readyMade };
})(window);
