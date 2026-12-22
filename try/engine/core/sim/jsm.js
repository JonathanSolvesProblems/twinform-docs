// A stand-in for a Jira Service Management portal form, evaluating the form design exactly
// as it is published (conditions, sections, required questions, default answers), then the
// creation-time rules Twinform installs. Graded against the live JSM portal.

import { CHOICE_TYPES, FROM_FIELD_CHECK } from '../jsm/forms.js';
import { runRules } from '../rules/engine.js';

export const ASSUMPTIONS = {
  J1: 'A condition that has both a choice input (co) and field-check groups is met only when both are met; an empty co is ignored.',
  J2: 'An answer inside a hidden section counts as empty, for other conditions and on submit.',
  J3: 'Field checks compare text exactly for EQUAL_TO / DOES_NOT_EQUAL and case-insensitively for CONTAINS / DOES_NOT_CONTAIN.',
  J4: 'A required question blocks submission only while its section is shown.',
  J5: 'A section with no condition is always shown; a section with a "sh" condition is shown when it is met.',
  J6: 'A "hide" condition is not applied: the section stays shown (seen on the live portal, 7 Dec 2026). Twinform writes every hide as a show of its negation (src/core/jsm/forms.js showOf).',
  J7: 'A NONE_OF check is met by an empty answer (it has none of the listed choices).',
};

const num = (x) => (x === '' || x == null || Number.isNaN(Number(x)) ? null : Number(x));

export function createJsmForm(published) {
  const { design, map } = published;
  const rules = published.rules || [];
  const qToVar = new Map(Object.entries(map.vars).map(([v, m]) => [m.qid, v]));
  const answers = new Map();
  for (const [qid, q] of Object.entries(design.questions)) {
    if (q.defaultAnswer) answers.set(qid, structuredClone(q.defaultAnswer));
  }
  const sectionOfQ = new Map();
  map.sections.forEach((s) => s.vars.forEach((v) => sectionOfQ.set(map.vars[v].qid, s.sid)));

  const isEmpty = (a) => !a || ((!a.text || a.text === '') && (!a.choices || !a.choices.length) && !a.date && !a.time && !(a.users && a.users.length));

  function check(ch, ans) {
    const q = design.questions[ch.fieldId];
    const empty = isEmpty(ans);
    const isChoice = q && CHOICE_TYPES.has(q.type);
    const picked = (ans && ans.choices) || [];
    const text = ans ? ans.text ?? ans.date ?? '' : '';
    const c = ch.constraint || [];
    switch (FROM_FIELD_CHECK[ch.type]) {
      case 'empty': return empty;
      case 'notempty': return !empty;
      case 'in': return isChoice ? picked.some((x) => c.includes(x)) : c.includes(text);
      case 'notin': return isChoice ? !picked.some((x) => c.includes(x)) : !c.includes(text);
      case 'eq': return isChoice ? picked.length === 1 && picked[0] === c[0] : text === c[0];
      case 'neq': return isChoice ? !(picked.length === 1 && picked[0] === c[0]) : text !== c[0];
      case 'contains': return String(text).toLowerCase().includes(String(c[0] || '').toLowerCase());
      case 'notcontains': return !String(text).toLowerCase().includes(String(c[0] || '').toLowerCase());
      case 'gt': case 'gte': case 'lt': case 'lte': {
        const a = num(text);
        const b = num(c[0]);
        if (a === null || b === null) return false;
        const op = FROM_FIELD_CHECK[ch.type];
        return op === 'gt' ? a > b : op === 'gte' ? a >= b : op === 'lt' ? a < b : a <= b;
      }
      case 'between': {
        const a = num(text);
        return a !== null && a >= num(c[0]) && a <= num(c[1]);
      }
      default: return false;
    }
  }

  // Visible sections, to a fixed point: a hidden answer counts as empty (J2).
  function visibleSections() {
    let visible = new Set(Object.keys(design.sections));
    for (let round = 0; round < 10; round++) {
      const effective = (qid) => (visible.has(sectionOfQ.get(qid)) ? answers.get(qid) : undefined);
      const next = new Set();
      for (const [sid, sec] of Object.entries(design.sections)) {
        const conds = sec.conditions || [];
        if (!conds.length) { next.add(sid); continue; } // J5
        let shown = true;
        for (const cid of conds) {
          const c = design.conditions[cid];
          if (!c) continue;
          const met = conditionMet(c.i, effective);
          if (c.o.t === 'sh' && !met) shown = false;
          // J6: a "hide" condition is not applied by the portal.
        }
        if (shown) next.add(sid);
      }
      const same = next.size === visible.size && [...next].every((x) => visible.has(x));
      visible = next;
      if (same) break;
    }
    return visible;
  }

  function conditionMet(input, effective) {
    let coMet = true;
    const cIds = (input.co && input.co.cIds) || {};
    const keys = Object.keys(cIds);
    if (keys.length) {
      coMet = keys.every((qid) => {
        const a = effective(qid);
        return !!a && (a.choices || []).some((x) => cIds[qid].includes(x));
      });
    }
    if (!input.groups || !input.groups.length) return coMet; // J1
    const res = input.groups.map((g) => {
      const r = g.checks.map((ch) => check(ch, effective(ch.fieldId)));
      return g.operator === 'OR' ? r.some(Boolean) : r.every(Boolean);
    });
    const gMet = input.operator === 'AND' ? res.every(Boolean) : res.some(Boolean);
    return coMet && gMet;
  }

  const toAnswer = (v, value) => {
    const m = map.vars[v];
    if (CHOICE_TYPES.has(m.type)) {
      if (m.checkbox) return value === 'true' ? { choices: [m.choices.true] } : { choices: [] };
      // Only multi-select answers carry several values; a single choice may contain a comma.
      const multi = m.type === 'cl' || m.type === 'cm';
      const parts = value === '' ? [] : multi ? String(value).split(',') : [String(value)];
      const cids = parts.map((p) => m.choices[p]);
      if (cids.some((x) => !x)) return null;
      return { choices: cids };
    }
    if (m.type === 'da') return value === '' ? {} : { date: value };
    return { text: String(value) };
  };

  const fromAnswer = (v, a) => {
    const m = map.vars[v];
    if (!a) return m.checkbox ? 'false' : '';
    if (CHOICE_TYPES.has(m.type)) {
      const inv = Object.fromEntries(Object.entries(m.choices).map(([val, cid]) => [cid, val]));
      if (m.checkbox) return (a.choices || []).length ? 'true' : 'false';
      return (a.choices || []).map((c) => inv[c]).join(',');
    }
    return a.text ?? a.date ?? '';
  };

  function fill(v, value) {
    const m = map.vars[v];
    if (!m) return false;
    const vis = visibleSections();
    if (!vis.has(sectionOfQ.get(m.qid))) return false;
    const a = toAnswer(v, value);
    if (!a) return false;
    answers.set(m.qid, a);
    return true;
  }

  function observe() {
    const vis = visibleSections();
    const out = {};
    for (const [v, m] of Object.entries(map.vars)) {
      const visible = vis.has(sectionOfQ.get(m.qid));
      const q = design.questions[m.qid];
      out[v] = {
        visible,
        mandatory: visible && !!(q.validation && q.validation.rq), // J4
        readOnly: false,
        value: visible ? fromAnswer(v, answers.get(m.qid)) : fromAnswer(v, undefined), // J2
      };
    }
    return out;
  }

  function submit() {
    const obs = observe();
    const missing = Object.entries(obs)
      .filter(([n, o]) => o.mandatory && (o.value === '' || (map.vars[n].checkbox && o.value === 'false')))
      .map(([n]) => n);
    const values = Object.fromEntries(Object.entries(obs).map(([n, o]) => [n, o.value]));
    const ruled = runRules(rules, values);
    return { ok: !missing.length, missing, values: ruled.values, ruleLog: ruled.log };
  }

  return { fill, observe, submit, visibleSections };
}
