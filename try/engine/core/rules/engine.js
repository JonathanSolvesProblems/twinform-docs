// Creation-time rules: what Twinform installs when a form behaviour has no native JSM
// equivalent (a computed value, a cleared field). A rule runs once, when the request is
// created, on the submitted answers, and writes its result back to the request.
//
// Rules are data, not code: a condition in the same check format as form conditions, and
// expressions in a small language with no access to anything but the answers. That keeps
// a model-written rule inspectable, and lets the parity engine run it exactly as the app will.
//
// Rule: { id, name, source, when: [[check]] | null, set: [{ var, expr, onlyIfEmpty }] }
// Expression language: numbers, 'strings', variable names, + - * / ( ), comparisons
// (== != < <= > >=), && || !, and functions num, str, round, concat, if, empty, min, max,
// lower, upper, trim, and requester() (the person who raised the request). Arithmetic and
// string coercion follow JavaScript, as the client scripts being replaced did.

// The stand-ins compare this symbol; on a real request the app binds requester() to the
// reporter's Atlassian account.
export const REQUESTER = '@requester';

const FUNCS = {
  num: (x) => Number(x),
  str: (x) => String(x),
  round: (x, n = 0) => { const f = 10 ** Number(n); return Math.round(Number(x) * f) / f; },
  concat: (...xs) => xs.map(String).join(''),
  if: (c, a, b) => (c ? a : b),
  empty: (x) => x === '' || x == null,
  min: (...xs) => Math.min(...xs.map(Number)),
  max: (...xs) => Math.max(...xs.map(Number)),
  lower: (x) => String(x).toLowerCase(),
  upper: (x) => String(x).toUpperCase(),
  trim: (x) => String(x).trim(),
  requester: () => REQUESTER,
};

function tokenize(src) {
  const toks = [];
  const re = /\s*(?:(\d+(?:\.\d+)?)|'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"|([A-Za-z_][A-Za-z0-9_]*)|(==|!=|<=|>=|&&|\|\||[-+*/(),<>!]))/gy;
  let m;
  let pos = 0;
  while (pos < src.length) {
    re.lastIndex = pos;
    m = re.exec(src);
    if (!m) {
      if (/^\s*$/.test(src.slice(pos))) break;
      throw new Error(`cannot read expression at "${src.slice(pos, pos + 20)}"`);
    }
    pos = re.lastIndex;
    if (m[1] != null) toks.push({ t: 'num', v: Number(m[1]) });
    else if (m[2] != null) toks.push({ t: 'str', v: m[2].replace(/\\(.)/g, '$1') });
    else if (m[3] != null) toks.push({ t: 'str', v: m[3].replace(/\\(.)/g, '$1') });
    else if (m[4] != null) toks.push({ t: 'id', v: m[4] });
    else toks.push({ t: 'op', v: m[5] });
  }
  return toks;
}

const BIN = { '||': 1, '&&': 2, '==': 3, '!=': 3, '<': 4, '<=': 4, '>': 4, '>=': 4, '+': 5, '-': 5, '*': 6, '/': 6 };

export function parseExpr(src) {
  const toks = tokenize(String(src));
  let i = 0;
  const peek = () => toks[i];
  const take = (v) => {
    const t = toks[i];
    if (!t || (v && t.v !== v)) throw new Error(`expected ${v || 'a value'} in expression`);
    i++;
    return t;
  };
  function primary() {
    const t = take();
    if (t.t === 'num' || t.t === 'str') return { k: 'lit', v: t.v };
    if (t.t === 'op' && t.v === '(') { const e = expr(0); take(')'); return e; }
    if (t.t === 'op' && (t.v === '-' || t.v === '!')) return { k: 'un', op: t.v, a: primary() };
    if (t.t === 'id') {
      if (t.v === 'true' || t.v === 'false') return { k: 'lit', v: t.v === 'true' };
      if (peek() && peek().v === '(') {
        if (!FUNCS[t.v]) throw new Error(`unknown function ${t.v}`);
        take('(');
        const args = [];
        if (peek() && peek().v !== ')') {
          args.push(expr(0));
          while (peek() && peek().v === ',') { take(','); args.push(expr(0)); }
        }
        take(')');
        return { k: 'call', f: t.v, args };
      }
      return { k: 'var', name: t.v };
    }
    throw new Error(`unexpected "${t.v}" in expression`);
  }
  function expr(minPrec) {
    let left = primary();
    while (peek() && peek().t === 'op' && BIN[peek().v] > minPrec) {
      const op = take().v;
      const right = expr(BIN[op]);
      left = { k: 'bin', op, a: left, b: right };
    }
    return left;
  }
  const tree = expr(0);
  if (i < toks.length) throw new Error(`unexpected "${toks[i].v}" at the end of the expression`);
  return tree;
}

export function varsOf(tree, out = new Set()) {
  if (!tree) return out;
  if (tree.k === 'var') out.add(tree.name);
  for (const k of ['a', 'b']) if (tree[k]) varsOf(tree[k], out);
  for (const a of tree.args || []) varsOf(a, out);
  return out;
}

export function evalExpr(tree, values, ctx = {}) {
  switch (tree.k) {
    case 'lit': return tree.v;
    case 'var': return values[tree.name] ?? '';
    case 'un': { const a = evalExpr(tree.a, values, ctx); return tree.op === '-' ? -a : !a; }
    case 'call':
      if (tree.f === 'requester' && ctx.requester) return ctx.requester;
      return FUNCS[tree.f](...tree.args.map((a) => evalExpr(a, values, ctx)));
    case 'bin': {
      if (tree.op === '&&') return evalExpr(tree.a, values, ctx) && evalExpr(tree.b, values, ctx);
      if (tree.op === '||') return evalExpr(tree.a, values, ctx) || evalExpr(tree.b, values, ctx);
      const a = evalExpr(tree.a, values, ctx);
      const b = evalExpr(tree.b, values, ctx);
      switch (tree.op) {
        /* eslint-disable eqeqeq */
        case '==': return a == b;
        case '!=': return a != b;
        /* eslint-enable eqeqeq */
        case '<': return a < b;
        case '<=': return a <= b;
        case '>': return a > b;
        case '>=': return a >= b;
        case '+': return a + b;
        case '-': return a - b;
        case '*': return a * b;
        case '/': return a / b;
        default: throw new Error(`operator ${tree.op}`);
      }
    }
    default: throw new Error(`node ${tree.k}`);
  }
}

const num = (x) => (x === '' || x == null || Number.isNaN(Number(x)) ? null : Number(x));

// The same check semantics as form conditions, over ServiceNow-style string values.
export function checkValue(ch, value) {
  const v = value == null ? '' : String(value);
  const vals = (ch.values || []).map(String);
  switch (ch.op) {
    case 'in': return vals.includes(v) || v.split(',').some((x) => vals.includes(x));
    case 'notin': return !(vals.includes(v) || v.split(',').some((x) => vals.includes(x)));
    case 'eq': return v === vals[0];
    case 'neq': return v !== vals[0];
    case 'contains': return v.toLowerCase().includes((vals[0] || '').toLowerCase());
    case 'notcontains': return !v.toLowerCase().includes((vals[0] || '').toLowerCase());
    case 'empty': return v === '';
    case 'notempty': return v !== '';
    case 'gt': return num(v) !== null && num(v) > num(vals[0]);
    case 'gte': return num(v) !== null && num(v) >= num(vals[0]);
    case 'lt': return num(v) !== null && num(v) < num(vals[0]);
    case 'lte': return num(v) !== null && num(v) <= num(vals[0]);
    case 'between': return num(v) !== null && num(v) >= num(vals[0]) && num(v) <= num(vals[1]);
    default: return false;
  }
}

export function dnfMet(dnf, values) {
  if (!dnf || !dnf.length) return true;
  return dnf.some((g) => g.every((ch) => checkValue(ch, values[ch.var])));
}

// Validate a rule before it is accepted: every expression parses and reads only known variables.
export function validateRule(rule, knownVars) {
  const errors = [];
  for (const s of rule.set || []) {
    if (!knownVars.has(s.var)) errors.push(`sets ${s.var}, which is not on the form`);
    try {
      for (const v of varsOf(parseExpr(s.expr))) if (!knownVars.has(v)) errors.push(`reads ${v}, which is not on the form`);
    } catch (e) {
      errors.push(`expression for ${s.var}: ${e.message}`);
    }
  }
  for (const g of rule.when || []) for (const ch of g) if (!knownVars.has(ch.var)) errors.push(`condition reads ${ch.var}, which is not on the form`);
  return errors;
}

const toStr = (x) => (x === true ? 'true' : x === false ? 'false' : x == null ? '' : String(x));

// ctx.requester: the reporter's account on a real request; the symbol REQUESTER otherwise.
export function runRules(rules, values, ctx = {}) {
  const out = { ...values };
  const log = [];
  for (const r of rules || []) {
    if (!dnfMet(r.when, out)) { log.push({ rule: r.id, ran: false }); continue; }
    for (const s of r.set || []) {
      if (s.onlyIfEmpty && out[s.var] !== '' && out[s.var] != null) continue;
      try {
        const val = toStr(evalExpr(parseExpr(s.expr), out, ctx));
        out[s.var] = val;
        log.push({ rule: r.id, set: s.var, value: val });
      } catch (e) {
        log.push({ rule: r.id, error: e.message });
      }
    }
  }
  return { values: out, log };
}
