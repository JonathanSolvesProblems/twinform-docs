// ServiceNow encoded queries, as used in catalog UI policy conditions
// (catalog_conditions: "IO:<variable sys_id>=value^ORIO:<id>=other^EQ").
//
// Precedence, as ServiceNow applies it: ^OR binds tighter than ^ (AND), and ^NQ
// starts a new top-level OR group. Parsed shape:
//   { groups: [ [ [term, term], [term] ], ... ] }
//   = OR over groups, each group an AND over clauses, each clause an OR over terms.

const OPERATORS = [
  'ISNOTEMPTY', 'ISEMPTY', 'EMPTYSTRING', 'ANYTHING', 'NOT LIKE', 'NOT IN', 'NSAMEAS', 'SAMEAS',
  'STARTSWITH', 'ENDSWITH', 'DOESNOTCONTAIN', 'LIKE', 'BETWEEN', 'VALCHANGES', 'CHANGESFROM',
  'CHANGESTO', 'DYNAMIC', 'IN', '!=', '>=', '<=', '=', '>', '<',
];

// Operators the simulator evaluates. Anything else is reported, never guessed.
export const SUPPORTED_OPERATORS = new Set([
  'ISNOTEMPTY', 'ISEMPTY', 'EMPTYSTRING', 'ANYTHING', 'NOT LIKE', 'NOT IN', 'STARTSWITH', 'ENDSWITH',
  'DOESNOTCONTAIN', 'LIKE', 'BETWEEN', 'IN', '!=', '>=', '<=', '=', '>', '<',
]);

const TERM_RE = new RegExp(
  `^([A-Za-z0-9_.:]+?)(${OPERATORS.map((o) => o.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(.*)$`,
  's',
);

export function parseTerm(raw) {
  const m = TERM_RE.exec(raw);
  if (!m) return { field: raw, op: '?', value: '', raw };
  return { field: m[1], op: m[2], value: m[3], raw };
}

export function parseQuery(q) {
  if (!q) return null;
  let s = q.trim();
  s = s.replace(/\^EQ$/, '').replace(/\^ORDERBY.*$/, '');
  if (!s || s === 'EQ') return null;
  const groups = [];
  for (const g of s.split('^NQ')) {
    const clauses = [];
    for (const tok of g.split('^')) {
      if (!tok || tok === 'EQ') continue;
      if (tok.startsWith('OR') && clauses.length) {
        clauses[clauses.length - 1].push(parseTerm(tok.slice(2)));
      } else {
        clauses.push([parseTerm(tok)]);
      }
    }
    if (clauses.length) groups.push(clauses);
  }
  return groups.length ? { groups } : null;
}

export function termsOf(query) {
  if (!query) return [];
  return query.groups.flat(2);
}

const num = (x) => (x === '' || x == null || Number.isNaN(Number(x)) ? null : Number(x));

// Evaluate one term against a string value. Returns true, false, or null when unsupported.
export function evalTerm(term, value) {
  const val = value == null ? '' : String(value);
  const lc = val.toLowerCase();
  const t = term.value;
  // "javascript: gs.getUserID()" in a condition is worked out by ServiceNow: no answer can be compared with it here.
  if (/^javascript:/i.test(t)) return null;
  const tl = t.toLowerCase();
  switch (term.op) {
    case '=': return val === t;
    case '!=': return val !== t;
    case 'ISEMPTY': case 'EMPTYSTRING': return val === '';
    case 'ISNOTEMPTY': return val !== '';
    case 'ANYTHING': return true;
    case 'LIKE': return lc.includes(tl);
    case 'NOT LIKE': case 'DOESNOTCONTAIN': return !lc.includes(tl);
    case 'STARTSWITH': return lc.startsWith(tl);
    case 'ENDSWITH': return lc.endsWith(tl);
    case 'IN': {
      const set = t.split(',');
      return val.split(',').some((x) => set.includes(x));
    }
    case 'NOT IN': {
      const set = t.split(',');
      return !val.split(',').some((x) => set.includes(x));
    }
    case '>': case '<': case '>=': case '<=': {
      const a = num(val);
      const b = num(t);
      if (a === null || b === null) {
        if (val === '') return false;
        return term.op === '>' ? val > t : term.op === '<' ? val < t : term.op === '>=' ? val >= t : val <= t;
      }
      return term.op === '>' ? a > b : term.op === '<' ? a < b : term.op === '>=' ? a >= b : a <= b;
    }
    case 'BETWEEN': {
      const [lo, hi] = t.split('@').map(num);
      const a = num(val);
      return a !== null && lo !== null && hi !== null && a >= lo && a <= hi;
    }
    default: return null;
  }
}

// Evaluate a parsed query. getValue(field) returns the current string value.
// Returns { result: boolean, unsupported: [term] }. An unsupported term counts as false
// and is listed, so the caller can mark the outcome as unproven.
export function evalQuery(query, getValue) {
  if (!query) return { result: true, unsupported: [] };
  const unsupported = [];
  const result = query.groups.some((clauses) =>
    clauses.every((terms) =>
      terms.some((term) => {
        const r = evalTerm(term, getValue(term.field));
        if (r === null) {
          unsupported.push(term);
          return false;
        }
        return r;
      }),
    ),
  );
  return { result, unsupported };
}
