// Requester scenarios for one catalog item: which values to try in which variables.
//
// The variables that change behaviour are the ones a UI policy condition reads, the ones an
// onChange client script watches, the ones a script reads with g_form.getValue, and, on the other
// side, the ones the JSM form's own conditions and rules read: a rebuilt form that depends on a
// question ServiceNow never looks at is wrong exactly when that question is varied. Each gets a
// small domain: every choice, plus the values the conditions compare against, plus empty. When the
// full product of domains is small it is used whole; otherwise every pair of values across
// variables is covered (all-pairs), plus each value of each variable alone, plus the answers that make
// true, together, every condition that needs three or more of them.
// Deterministic: the same item and form always yield the same scenarios.

import { termsOf, evalTerm } from '../snow/query.js';
import { INPUT_TYPES } from '../snow/catalog.js';
import { choicesOf, boxGroups, sectionsAround } from '../sim/snow.js';
import { parseExpr, varsOf, checkValue } from '../rules/engine.js';

const TEXTUAL = new Set(['single_line', 'wide_single_line', 'multi_line', 'html', 'email', 'url', 'ip_address', 'duration', 'masked']);
const NUMBER_HINT = /amount|value|price|cost|number|qty|quantity|count|payment|salary|income|total|rate/i;

// The checks a JSM form's conditions and creation-time rules make, and the variables its rules read.
function checksOf(plan) {
  if (!plan) return [];
  return [
    ...(plan.questions || []).filter((q) => q.cond && plan.conditions?.[q.cond]).flatMap((q) => plan.conditions[q.cond].dnf.flat()),
    ...(plan.rules || []).flatMap((r) => (r.when || []).flat()),
  ];
}
const readByRules = (plan) => (plan?.rules || []).flatMap((r) => r.set || [])
  .flatMap((x) => String(x.expr || '').replace(/'(?:\\.|[^'\\])*'/g, ' ').match(/[A-Za-z_][A-Za-z0-9_]*/g) || []);

// The values a rule's expression names, for each question it reads: if(lower(team) == 'sales', ...) is
// only exercised by the answer "sales". A number is tried with its neighbours.
function literalsInRules(plan, name) {
  const out = new Set();
  const walk = (t) => {
    if (!t) return;
    if (t.k === 'lit' && typeof t.v === 'string' && t.v.trim()) out.add(t.v);
    if (t.k === 'lit' && typeof t.v === 'number') for (const n of [-1, 0, 1]) out.add(String(t.v + n));
    for (const x of [t.a, t.b, ...(t.args || [])]) walk(x);
  };
  for (const x of (plan?.rules || []).flatMap((r) => r.set || [])) {
    let tree;
    try { tree = parseExpr(x.expr); } catch { continue; } // a rule that does not parse is refused elsewhere
    if (varsOf(tree).has(name)) walk(tree);
  }
  return [...out].slice(0, 12);
}

// The scripts a UI policy runs when its condition turns true or false.
const policyScripts = (item) => item.policies.filter((p) => p.runScripts).flatMap((p) => [p.scriptTrue, p.scriptFalse]).filter(Boolean);

// The questions a script reads: by name, with or without the "variables." in front, and every question
// it names in quotes when it hands g_form a name it holds somewhere else.
function readByScript(item, script) {
  const out = new Set();
  const call = 'g_form\\.get(?:Value|IntValue|DecimalValue|BooleanValue|DisplayValue)\\(\\s*';
  for (const m of script.matchAll(new RegExp(`${call}['"](?:variables\\.)?([A-Za-z0-9_]+)['"]`, 'g'))) out.add(m[1]);
  if (new RegExp(`${call}[^'"\\s)]`).test(script)) {
    for (const m of script.matchAll(/(['"])(?:variables\.)?([A-Za-z0-9_]+)\1/g)) if (item.variables.some((v) => v.name === m[2])) out.add(m[2]);
  }
  return out;
}

// The typed values a client script compares the question with: `if (newValue == 'VIP')` only does
// something for the answer "VIP", and a check on the length only for a long one. Read from the scripts
// that watch the question or read it, comments left out.
function literalsInScripts(item, v) {
  const out = new Set();
  const own = item.clientScripts.map((cs) => ({ script: cs.script || '', watches: cs.type === 'onChange' ? cs.variable : '' }));
  const reads = new RegExp(`g_form\\.get\\w*Value\\(\\s*['"](?:variables\\.)?${v.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}['"]`);
  for (const cs of [...own, ...policyScripts(item).map((script) => ({ script, watches: '' }))]) {
    if (cs.watches !== v.name && !reads.test(cs.script)) continue;
    const code = cs.script.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:\\])\/\/[^\n]*/g, '$1');
    const text = (x) => { if (x && x.length <= 60 && !['true', 'false', 'undefined', 'object', 'string', 'function'].includes(x)) out.add(x); };
    for (const m of code.matchAll(/(?:[=!]==?|\bcase)\s*(['"])((?:(?!\1)[^\\\n])*)\1/g)) text(m[2]);
    for (const m of code.matchAll(/(['"])((?:(?!\1)[^\\\n])*)\1\s*[=!]==?/g)) text(m[2]);
    for (const m of code.matchAll(/\.(?:indexOf|includes|startsWith|endsWith)\(\s*(['"])((?:(?!\1)[^\\\n])*)\1/g)) { text(m[2]); if (m[2].trim()) out.add(`x ${m[2]} x`); }
    for (const m of code.matchAll(/\.length\s*(?:[<>]=?|[=!]==?)\s*(\d{1,4})\b/g)) for (const n of [-1, 0, 1]) if (+m[1] + n > 0) out.add('x'.repeat(+m[1] + n));
    if (/\bparse(?:Int|Float)\b|\bNumber\s*\(|get(?:Int|Decimal)Value/.test(code) || NUMBER_HINT.test(`${v.name} ${v.label}`)) {
      for (const m of code.replace(/\.length\s*[<>=!]+\s*\d+/g, ' ').matchAll(/[<>]=?\s*(\d+(?:\.\d+)?)\b/g)) for (const n of [-1, 0, 1]) out.add(String(+m[1] + n));
    }
  }
  return [...out].slice(0, 12);
}

export function triggerVariables(item, plan = null) {
  const names = new Set();
  for (const p of item.policies) for (const t of termsOf(p.condition)) names.add(t.variable);
  for (const cs of item.clientScripts) {
    if (cs.type === 'onChange' && cs.variable) names.add(cs.variable);
  }
  for (const s of [...item.clientScripts.map((cs) => cs.script || ''), ...policyScripts(item)]) for (const n of readByScript(item, s)) names.add(n);
  for (const c of checksOf(plan)) names.add(c.var);
  for (const n of readByRules(plan)) names.add(n);
  // A tick box that may have to be ticked is tried unticked too, with the others of its group: one ticked
  // box answers for them all on ServiceNow's portal, and only for itself on a JSM form.
  const groups = boxGroups(item);
  const around = sectionsAround(item);
  const code = [...item.clientScripts.map((cs) => cs.script), ...policyScripts(item)].filter((s) => /setMandatory\s*\(/.test(s || ''));
  for (const v of item.variables.filter((x) => x.type === 'checkbox')) {
    // Required by itself, or with the section it stands in.
    const called = [v.name, ...around.get(v.name)];
    const required = v.mandatory || (plan?.questions || []).some((q) => q.var === v.name && q.required)
      || item.policies.some((p) => p.actions.some((a) => called.includes(a.variable) && a.mandatory !== 'ignore'))
      || code.some((s) => called.some((n) => s.includes(n)));
    if (required) for (const n of groups.get(v.name).boxes) names.add(n);
  }
  const byName = new Map(item.variables.map((v) => [v.name, v]));
  return [...names].map((n) => byName.get(n)).filter((v) => v && INPUT_TYPES.has(v.type));
}

// Whether a requester can leave a choice question empty, or empty it: a select box or Yes/No only
// with "Include none", a multiple choice only when it starts on nothing (seen on the live portal:
// a select without "-- None --" keeps its first choice).
export function canBeEmpty(v) {
  if (['select', 'lookup_select', 'yes_no'].includes(v.type)) return !!v.includeNone;
  if (v.type === 'multiple_choice') return !!v.doNotSelectFirst;
  return !!v.includeNone || !v.mandatory;
}

// The day before, the day itself and the day after a date a condition compares with.
const DAY = /^(\d{4}-\d{2}-\d{2})( \d{2}:\d{2}:\d{2})?$/;
function around(value) {
  const m = DAY.exec(value);
  if (!m) return [];
  const at = Date.parse(`${m[1]}T00:00:00Z`);
  return Number.isNaN(at) ? [] : [-1, 0, 1].map((d) => new Date(at + d * 86400000).toISOString().slice(0, 10) + (m[2] || ''));
}

export function domainOf(v, item, plan = null) {
  const vals = new Set();
  const choices = choicesOf(v);
  if (choices.length) {
    for (const c of choices) vals.add(c.value);
    if (v.type !== 'checkbox' && canBeEmpty(v)) vals.add('');
  } else {
    vals.add('');
    for (const p of item.policies) {
      for (const t of termsOf(p.condition)) {
        if (t.variable !== v.name) continue;
        if (t.op === '=' || t.op === '!=') vals.add(t.value);
        else if (t.op === 'LIKE' || t.op === 'NOT LIKE') vals.add(`x ${t.value} x`);
        else if (t.op === 'STARTSWITH') vals.add(`${t.value} x`);
        else if (t.op === 'ENDSWITH') vals.add(`x ${t.value}`);
        else if (['>', '>=', '<', '<='].includes(t.op) && t.value !== '' && !Number.isNaN(Number(t.value))) {
          const n = Number(t.value);
          vals.add(String(n - 1)); vals.add(String(n)); vals.add(String(n + 1));
        } else if (['>', '>=', '<', '<='].includes(t.op)) for (const x of around(t.value)) vals.add(x);
        else if (t.op === 'IN') for (const x of t.value.split(',')) vals.add(x);
      }
    }
    for (const c of checksOf(plan)) {
      if (c.var !== v.name) continue;
      for (const x of c.values || []) {
        if (['contains', 'notcontains'].includes(c.op)) vals.add(`x ${x} x`);
        else if (['gt', 'gte', 'lt', 'lte', 'between'].includes(c.op) && x !== '' && !Number.isNaN(Number(x))) for (const n of [-1, 0, 1]) vals.add(String(Number(x) + n));
        else vals.add(String(x));
      }
    }
    if (TEXTUAL.has(v.type)) for (const x of [...literalsInRules(plan, v.name), ...literalsInScripts(item, v)]) vals.add(x);
    if (v.type === 'date') vals.add('2027-01-15');
    else if (v.type === 'date_time') vals.add('2027-01-15 09:30:00');
    else if (v.type === 'reference' || v.type === 'requested_for') vals.add('ref-1');
    else if (TEXTUAL.has(v.type) && NUMBER_HINT.test(`${v.name} ${v.label}`)) { vals.add('250000'); vals.add('40000'); }
    else vals.add('sample text');
  }
  return [...vals];
}

// A long list, cut for the all-pairs search: its first values, and every value a condition or a
// script names. Never the reason a named value goes untried.
const LONG = 16;
function shorten(domain, v, item, plan) {
  if (domain.length <= LONG) return domain;
  const named = new Set([
    ...item.policies.flatMap((p) => termsOf(p.condition)).filter((t) => t.variable === v.name).flatMap((t) => [t.value, ...String(t.value).split(',')]),
    ...checksOf(plan).filter((c) => c.var === v.name).flatMap((c) => c.values || []),
  ]);
  const code = [...item.clientScripts.map((c) => c.script), ...item.policies.flatMap((p) => [p.scriptTrue, p.scriptFalse])].join('\n');
  return domain.filter((x, i) => i < LONG || x === '' || named.has(x) || code.includes(`'${x}'`) || code.includes(`"${x}"`));
}

// The value used to answer a mandatory question the scenario does not vary.
export function fillerFor(v) {
  const choices = choicesOf(v);
  if (v.type === 'checkbox') return 'true';
  if (choices.length) return choices[0].value;
  if (v.type === 'date') return '2027-01-15';
  if (v.type === 'date_time') return '2027-01-15 09:30:00';
  if (v.type === 'email') return 'requester@example.com';
  if (v.type === 'url') return 'https://example.com';
  if (v.type === 'reference' || v.type === 'requested_for') return 'ref-1';
  if (NUMBER_HINT.test(`${v.name} ${v.label}`)) return '1000';
  return 'filled';
}

function allPairs(domains, maxRows) {
  // Greedy all-pairs: keep adding the row that covers the most uncovered pairs.
  const n = domains.length;
  const uncovered = new Set();
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    for (let a = 0; a < domains[i].length; a++) for (let b = 0; b < domains[j].length; b++) uncovered.add(`${i}:${a}|${j}:${b}`);
  }
  const rows = [];
  while (uncovered.size && rows.length < maxRows) {
    const row = new Array(n).fill(0);
    // Seed with the first uncovered pair, then pick each remaining value greedily.
    const [first] = uncovered;
    const [[i0, a0], [j0, b0]] = first.split('|').map((s) => s.split(':').map(Number));
    row[i0] = a0; row[j0] = b0;
    for (let k = 0; k < n; k++) {
      if (k === i0 || k === j0) continue;
      let best = 0;
      let bestScore = -1;
      for (let a = 0; a < domains[k].length; a++) {
        let score = 0;
        for (let m = 0; m < n; m++) {
          if (m === k) continue;
          const key = m < k ? `${m}:${row[m]}|${k}:${a}` : `${k}:${a}|${m}:${row[m]}`;
          if (uncovered.has(key)) score++;
        }
        if (score > bestScore) { bestScore = score; best = a; }
      }
      row[k] = best;
    }
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) uncovered.delete(`${i}:${row[i]}|${j}:${row[j]}`);
    rows.push(row);
  }
  return rows;
}

// The answers that make one group of a condition true, for a condition that needs several at once: a pair
// of values is always tried together, three are not. What a question needs to be on screen at all (the
// policy that shows it, or its section) is answered too. Returns one set of answers per group of three
// or more questions, or none when no answer tried would do.
function togetherIn(item, plan, valuesOf) {
  const around = sectionsAround(item);
  const ofTerms = (clauses) => clauses.map((terms) => terms.map((t) => ({ name: t.variable, holds: (x) => evalTerm(t, x) === true })));
  const ofChecks = (group) => group.map((c) => [{ name: c.var, holds: (x) => checkValue(c, x) }]);
  const shows = new Map();
  for (const p of item.policies.filter((x) => x.condition)) for (const a of p.actions.filter((x) => x.visible === 'true')) shows.set(a.variable, [...(shows.get(a.variable) || []), ...p.condition.groups.map(ofTerms)]);
  let steps = 0;
  // Every clause true: one of its questions gets an answer that makes it so, and is on screen.
  const solve = (clauses, given, deep) => {
    if (!clauses.length) return given;
    if (++steps > 4000) return null;
    const [now, ...rest] = clauses;
    for (const { name, holds } of now) {
      if (given.has(name)) { if (holds(given.get(name))) { const r = solve(rest, given, deep); if (r) return r; } continue; }
      const seenWhen = deep < 4 ? [name, ...(around.get(name) || [])].flatMap((n) => (shows.has(n) ? [shows.get(n)] : [])) : [];
      for (const value of (valuesOf.get(name) || []).filter(holds)) {
        let ways = [new Map([...given, [name, value]])];
        for (const groups of seenWhen) ways = ways.flatMap((g) => groups.map((c) => solve(c, g, deep + 1)).filter(Boolean).slice(0, 2));
        for (const g of ways) { const r = solve(rest, g, deep); if (r) return r; }
      }
    }
    return null;
  };
  const wanted = [
    ...item.policies.filter((p) => p.condition).flatMap((p) => p.condition.groups.map(ofTerms)),
    ...(plan?.questions || []).filter((q) => q.cond && plan.conditions?.[q.cond]).flatMap((q) => plan.conditions[q.cond].dnf.map(ofChecks)),
    ...(plan?.rules || []).flatMap((r) => (r.when || []).map(ofChecks)),
  ];
  return wanted.map((clauses) => { steps = 0; return solve(clauses, new Map(), 0); }).filter((g) => g && g.size > 2);
}

// method: 'none' (nothing the requester answers changes the form), 'exhaustive' (every combination),
// 'all-pairs', or 'sampled' (all pairs, with a long list cut to its first values and the named ones).
export function scenariosFor(item, { maxFull = 1024, maxPairs = 600, plan = null } = {}) {
  const vars = triggerVariables(item, plan);
  let domains = vars.map((v) => domainOf(v, item, plan));
  const out = [{ name: 'as loaded', values: {} }];
  if (!vars.length) return { vars: [], scenarios: out, method: 'none' };
  const size = domains.reduce((a, d) => a * d.length, 1);
  let rows;
  let method;
  let cut = false;
  if (size > maxFull) {
    const short = domains.map((d, i) => shorten(d, vars[i], item, plan));
    cut = short.some((d, i) => d.length < domains[i].length);
    domains = short;
  }
  if (size <= maxFull) {
    rows = [[]];
    for (const d of domains) {
      const next = [];
      for (const r of rows) for (let a = 0; a < d.length; a++) next.push([...r, a]);
      rows = next;
    }
    method = 'exhaustive';
  } else {
    rows = allPairs(domains, maxPairs);
    // Each value of each variable alone, the rest left as loaded.
    method = 'all-pairs';
  }
  const seen = new Set();
  for (const r of rows) {
    const values = {};
    vars.forEach((v, i) => { values[v.name] = domains[i][r[i]]; });
    const key = JSON.stringify(values);
    if (!seen.has(key)) { seen.add(key); out.push({ name: `#${out.length}`, values }); }
  }
  if (method === 'all-pairs') {
    if (cut) method = 'sampled';
    vars.forEach((v, i) => domains[i].forEach((val) => {
      const values = { [v.name]: val };
      const key = JSON.stringify(values);
      if (!seen.has(key)) { seen.add(key); out.push({ name: `${v.name}=${val}`, values }); }
    }));
    const order = vars.map((v) => v.name);
    for (const g of togetherIn(item, plan, new Map(vars.map((v) => [v.name, domainOf(v, item, plan)])))) {
      const values = Object.fromEntries([...g].sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0])));
      const key = JSON.stringify(values);
      if (!seen.has(key)) { seen.add(key); out.push({ name: `together: ${Object.keys(values).join(', ')}`, values }); }
    }
  }
  return { vars: vars.map((v) => v.name), domains: Object.fromEntries(vars.map((v, i) => [v.name, domains[i]])), scenarios: out, method, space: size };
}
