/* Formulas for a report's calculated measures.
 *
 * A formula is parsed here and walked, never evaluated as code, so a saved
 * report cannot carry anything that runs. metrics.js owns the arithmetic of
 * rolling a column up; this file only knows the grammar.
 *
 *   net_sales / units                         a column is rolled up first
 *   sum(net_sales, channel = "Online")        only the rows that match
 *   [Gross margin] / net_sales                another measure, by name
 *   net_sales / total(net_sales)              total ignores the grouping
 *   typical_units * {{weeks}} / {{sell_through}}%     a typed input
 *   if(units > 0, net_sales / units, 0)
 */
'use strict';
(function (global) {
  const MAX_LENGTH = 1000;
  const PLAIN = /^[A-Za-z_][A-Za-z0-9_]*$/;
  // The ones that read rows, and the ones that only read numbers.
  const ROLLUPS = { sum: 'sum', average: 'avg', avg: 'avg', min: 'min', max: 'max', count: 'count' };
  const MATH = {
    min: [2, 20, (a) => Math.min(...a)], max: [2, 20, (a) => Math.max(...a)],
    abs: [1, 1, (a) => Math.abs(a[0])],
    round: [1, 2, (a) => { const p = 10 ** Math.trunc(a[1] || 0); return Math.round(a[0] * p) / p; }],
    roundup: [1, 1, (a) => Math.ceil(a[0])], rounddown: [1, 1, (a) => Math.floor(a[0])],
  };
  const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const reserved = (n) => ['if', 'total'].includes(n) || has(ROLLUPS, n) || has(MATH, n);
  const COMPARE = {
    '=': (a, b) => a === b, '<>': (a, b) => a !== b,
    '>': (a, b) => a > b, '<': (a, b) => a < b, '>=': (a, b) => a >= b, '<=': (a, b) => a <= b,
  };

  function tokenize(text) {
    const out = [];
    const re = /\s*(?:(\d+(?:\.\d+)?|\.\d+)|"([^"]*)"|\[([^\]]+)\]|\{\{\s*([A-Za-z][A-Za-z0-9_]*)\s*\}\}|([A-Za-z_][A-Za-z0-9_]*)|(<>|<=|>=|[-+*/%(),<>=]))/y;
    let at = 0;
    while (text.slice(at).trim()) {
      re.lastIndex = at;
      const m = re.exec(text);
      if (!m) throw new Error(`Can't read "${text.slice(at).trim().slice(0, 12)}"`);
      if (m[1] !== undefined) out.push({ t: 'num', v: Number(m[1]) });
      else if (m[2] !== undefined) out.push({ t: 'text', v: m[2] });
      else if (m[3] !== undefined) out.push({ t: 'name', v: m[3].trim() });
      else if (m[4] !== undefined) out.push({ t: 'input', v: m[4].toLowerCase() });
      else if (m[5] !== undefined) out.push({ t: 'word', v: m[5] });
      else out.push({ t: m[6] });
      at = re.lastIndex;
    }
    return out;
  }

  /** @returns {{ast, names: string[], inputs: string[]}|{error: string}} */
  function parse(formula) {
    const text = String(formula || '').trim();
    if (!text) return { error: 'Add a formula' };
    if (text.length > MAX_LENGTH) return { error: 'That formula is too long' };
    try {
      const tokens = tokenize(text);
      const names = new Set();
      const inputs = new Set();
      let i = 0;
      const peek = () => (tokens[i] ? tokens[i].t : null);
      const take = (...ts) => { if (ts.includes(peek())) { i += 1; return tokens[i - 1]; } return null; };
      const expect = (t) => { if (!take(t)) throw new Error(`Missing "${t}"`); };
      const name = (tok) => { names.add(tok.v); return { k: 'name', v: tok.v }; };

      const condition = () => {
        const left = take('word', 'name');
        const op = left && take(...Object.keys(COMPARE));
        const right = op && (take('text', 'num', 'input') || (take('-') && peek() === 'num' ? { t: 'num', v: -take('num').v } : null));
        if (!right) throw new Error('A filter looks like channel = "Online"');
        if (right.t === 'input') inputs.add(right.v);
        names.add(left.v);
        return { field: left.v, op: op.t, right: { k: right.t, v: right.v } };
      };
      const call = (tok) => {
        const fn = tok.v.toLowerCase();
        expect('(');
        // min and max roll a column up when given one thing, and compare
        // numbers when given several, the way a spreadsheet reads them.
        const next = tokens[i];
        const after = tokens[i + 1];
        const single = next && ['word', 'name'].includes(next.t) && after && after.t !== '(';
        const filtered = tokens[i + 2] && tokens[i + 3] && has(COMPARE, tokens[i + 3].t);
        if (has(ROLLUPS, fn) && single && (after.t === ')' || (after.t === ',' && (filtered || !has(MATH, fn))))) {
          i += 1;
          const node = { k: 'roll', fn: ROLLUPS[fn], arg: name(next), where: [] };
          while (take(',')) node.where.push(condition());
          expect(')');
          return node;
        }
        if (fn === 'count' && take(')')) return { k: 'roll', fn: 'count', arg: null, where: [] };
        if (has(ROLLUPS, fn) && !has(MATH, fn)) throw new Error(`${tok.v} takes one column, then any filters`);
        if (!reserved(fn)) throw new Error(`No function called ${tok.v}`);
        const args = [compare()];
        while (take(',')) args.push(compare());
        expect(')');
        if (fn === 'total') {
          if (args.length !== 1) throw new Error('total takes one thing');
          return { k: 'total', arg: args[0] };
        }
        if (fn === 'if') {
          if (args.length !== 3) throw new Error('if takes a test, a then and an else');
          return { k: 'if', args };
        }
        const [least, most] = MATH[fn];
        if (args.length < least || args.length > most) throw new Error(`${tok.v} takes ${least === most ? least : `${least} to ${most}`} value${most === 1 ? '' : 's'}`);
        return { k: 'math', fn, args };
      };
      const atom = () => {
        const tok = tokens[i];
        if (!tok) throw new Error('Add a column or a number at the end');
        i += 1;
        let node;
        if (tok.t === 'num') node = { k: 'num', v: tok.v };
        else if (tok.t === '-') return { k: 'neg', arg: atom() };
        else if (tok.t === '(') { node = compare(); expect(')'); }
        else if (tok.t === 'input') { inputs.add(tok.v); node = { k: 'input', v: tok.v }; }
        else if (tok.t === 'word' && peek() === '(') node = call(tok);
        else if (tok.t === 'word' || tok.t === 'name') node = name(tok);
        else if (tok.t === 'text') throw new Error(`"${tok.v}" can only be used in a filter`);
        else throw new Error(`"${tok.t}" is out of place`);
        while (take('%')) node = { k: 'pct', arg: node };
        return node;
      };
      const chain = (next, ops) => () => {
        let l = next();
        for (let op = take(...ops); op; op = take(...ops)) l = { k: 'op', op: op.t, l, r: next() };
        return l;
      };
      const sum = chain(chain(atom, ['*', '/']), ['+', '-']);
      const compare = () => {
        const l = sum();
        const op = take(...Object.keys(COMPARE));
        return op ? { k: 'cmp', op: op.t, l, r: sum() } : l;
      };
      const ast = compare();
      if (i < tokens.length) throw new Error(`Something is missing before "${tokens[i].v === undefined ? tokens[i].t : tokens[i].v}"`);
      if (ast.k === 'cmp') throw new Error('Put a comparison inside if( )');
      return { ast, names: Array.from(names), inputs: Array.from(inputs) };
    } catch (e) { return { error: e.message }; }
  }

  const fold = (v) => String(v === null || v === undefined ? '' : v).trim().toLowerCase();

  function rowMatches(row, c, input) {
    const want = c.right.k === 'input' ? input(c.right.v) : c.right.v;
    if (want === null || want === undefined) return false;
    const cell = row[c.field];
    const a = cell === null || cell === undefined || cell === '' ? NaN : Number(cell);
    const b = c.right.k === 'text' ? NaN : Number(want);
    if (Number.isFinite(a) && Number.isFinite(b)) return COMPARE[c.op](a, b);
    // ISO dates order correctly as text, so a date filter works here too.
    if ((cell === null || cell === undefined) && !['=', '<>'].includes(c.op)) return false;
    return COMPARE[c.op](fold(cell), fold(want));
  }

  /**
   * Work a formula out over a set of rows. A missing number stays missing
   * all the way through, and a division by zero is missing, never a zero.
   *
   * @param env { roll(rows, name, fn), input(key), all }
   */
  function evaluate(node, rows, env) {
    const at = (n) => evaluate(n, rows, env);
    const both = (n, fn) => { const a = at(n.l); const b = a === null ? null : at(n.r); return b === null ? null : fn(a, b); };
    switch (node.k) {
      case 'num': return node.v;
      case 'input': return env.input(node.v);
      case 'name': return env.roll(rows, node.v, null);
      case 'pct': { const v = at(node.arg); return v === null ? null : v / 100; }
      case 'neg': { const v = at(node.arg); return v === null ? null : -v; }
      case 'cmp': return both(node, COMPARE[node.op]);
      case 'if': { const t = at(node.args[0]); return t === null ? null : at(t ? node.args[1] : node.args[2]); }
      case 'total': {
        // The same for every group, so it is worked out once.
        if (!env.totals.has(node)) env.totals.set(node, evaluate(node.arg, env.all, env));
        return env.totals.get(node);
      }
      case 'math': {
        const vals = node.args.map(at);
        return vals.includes(null) ? null : finite(MATH[node.fn][2](vals));
      }
      case 'roll': {
        const used = node.where.length ? rows.filter((r) => node.where.every((c) => rowMatches(r, c, env.input))) : rows;
        if (!node.arg) return env.count ? env.count(used) : used.length;
        // Nothing matched a filter: that part really is zero, not unknown.
        if (!used.length) return node.where.length && ['sum', 'count'].includes(node.fn) ? 0 : null;
        return env.roll(used, node.arg.v, node.fn);
      }
      default: return both(node, (a, b) => finite(node.op === '+' ? a + b : node.op === '-' ? a - b
        : node.op === '*' ? a * b : b === 0 ? null : a / b));
    }
  }
  const finite = (v) => (Number.isFinite(v) ? v : null);

  /** Does every reading of this give the same number, whatever the rows? */
  function isConstant(n) {
    if (['num', 'input', 'total'].includes(n.k)) return true;
    if (n.k === 'pct' || n.k === 'neg') return isConstant(n.arg);
    if (n.k === 'op') return isConstant(n.l) && isConstant(n.r);
    return false;
  }

  /** Can the values of two groups be added to give the value of both? */
  function addsUp(n, nameAddsUp) {
    const up = (x) => addsUp(x, nameAddsUp);
    if (n.k === 'name') return nameAddsUp(n.v);
    if (n.k === 'roll') return n.fn === 'count' || (n.fn === 'sum' && nameAddsUp(n.arg.v));
    if (n.k === 'pct' || n.k === 'neg') return up(n.arg);
    if (n.k !== 'op') return false;
    if (n.op === '+' || n.op === '-') return up(n.l) && up(n.r);
    if (n.op === '/') return up(n.l) && isConstant(n.r);
    return (up(n.l) && isConstant(n.r)) || (isConstant(n.l) && up(n.r));
  }

  /** How a name is written inside a formula. */
  const nameIn = (n) => (PLAIN.test(n) && !reserved(n.toLowerCase()) ? n : `[${n}]`);

  /** The same formula after something it names was renamed. */
  function rename(formula, from, to) {
    const same = (n) => n.trim().toLowerCase() === from.trim().toLowerCase();
    // Quoted text and {{inputs}} are not names, so they are matched first and kept.
    return String(formula).replace(/"[^"]*"|\{\{[^}]*\}\}|\[([^\]]+)\]|[A-Za-z_]\w*(?!\w|\s*\()/g,
      (hit, bracketed) => (same(bracketed || hit) ? nameIn(to) : hit));
  }

  global.SiloFormula = { parse, evaluate, addsUp, nameIn, rename, reserved };
})(window);
