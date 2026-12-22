// Turn a Twinform plan into a Jira Service Management form design (Forms REST API shape:
// FormDesign { conditions, layout, questions, sections, settings }) plus the map back to
// ServiceNow variable names and choice values, which the parity engine needs.
//
// Plan:
//   questions: [{ var, label, type, choices: [{value,label}], required, description,
//                 defaultValue, cond: key|null, header: string|null }]   (form order)
//   conditions: { [key]: { t: 'sh'|'hide', dnf: [[ { var, op, values } ]] } }
//
// Check ops: in, notin (choice values); eq, neq, contains, notcontains, empty, notempty,
// gt, gte, lt, lte, between (text or number). Anything else cannot be published.

import { REQUESTER } from '../rules/engine.js';

export const JSM_QUESTION_TYPES = new Set(['at', 'cc', 'cd', 'cl', 'cm', 'cs', 'ob', 'da', 'dt', 'no', 'rt', 'te', 'tl', 'pg', 'ts', 'tu', 'ti', 'um', 'us']);
export const CHOICE_TYPES = new Set(['cd', 'cl', 'cm', 'cs']);
export const CHECK_OPS = new Set(['in', 'notin', 'eq', 'neq', 'contains', 'notcontains', 'empty', 'notempty', 'gt', 'gte', 'lt', 'lte', 'between']);

// A value written into a submitted form, in the shape its question stores (m: the question's entry
// in the published map). null when the value is not one of the question's choices. Only a
// multi-select holds several values; a single choice may contain a comma.
export function answerFor(m, value) {
  const text = value == null ? '' : String(value);
  if (CHOICE_TYPES.has(m.type)) {
    if (m.checkbox) return { choices: text === 'true' ? [m.choices.true] : [] };
    const picked = (text === '' ? [] : m.type === 'cl' || m.type === 'cm' ? text.split(',') : [text]).map((x) => m.choices[x]);
    return picked.some((x) => !x) ? null : { choices: picked };
  }
  if (m.type === 'us' || m.type === 'um') return { users: text.split(',').filter(Boolean) };
  if (m.type === 'da') return { date: text.slice(0, 10) };
  if (m.type === 'dt') return { date: text.slice(0, 10), time: text.slice(11, 16) };
  return { text };
}

const FIELD_CHECK = {
  in: 'SOME_OF', notin: 'NONE_OF', eq: 'EQUAL_TO', neq: 'DOES_NOT_EQUAL', contains: 'CONTAINS',
  notcontains: 'DOES_NOT_CONTAIN', empty: 'EMPTY', notempty: 'NOT_EMPTY', gt: 'GREATER_THAN',
  gte: 'GREATER_THAN_OR_EQUAL_TO', lt: 'LESS_THAN', lte: 'LESS_THAN_OR_EQUAL_TO', between: 'BETWEEN',
};
export const FROM_FIELD_CHECK = Object.fromEntries(Object.entries(FIELD_CHECK).map(([k, v]) => [v, k]));

const condKeyOf = (q) => q.cond || '';

// Sections: a new one starts at each header, and wherever the governing condition changes.
export function sectionsOf(plan) {
  const out = [];
  let cur = null;
  for (const q of plan.questions) {
    const key = condKeyOf(q);
    if (!cur || q.header || cur.cond !== key) {
      cur = { cond: key, header: q.header || null, questions: [] };
      out.push(cur);
    }
    cur.questions.push(q);
  }
  return out;
}

function adfText(text) {
  return { type: 'paragraph', content: [{ type: 'text', text }] };
}

// Layout: one ADF document per section, each question placed with a ProForma extension node.
// The exact node shape is confirmed against a form read back from a live site (see
// tools/live/forms-roundtrip.js); it is kept in this one function so a correction lands once.
function layoutDoc(section, qidOf, intro) {
  const content = [];
  if (intro) content.push(adfText(intro));
  if (section.header) content.push({ type: 'heading', attrs: { level: 3 }, content: [{ type: 'text', text: section.header }] });
  for (const q of section.questions) {
    content.push({
      type: 'extension',
      attrs: { extensionType: 'com.thinktilt.proforma', extensionKey: 'question', parameters: { id: Number(qidOf(q)) } },
    });
  }
  if (!content.length) content.push(adfText(''));
  return { version: 1, type: 'doc', content };
}

// intro: a line of text that opens the form for every requester (the item's price). When the first
// section only shows under a condition, the line gets a section of its own ahead of it.
export function buildFormDesign(plan, { intro = null } = {}) {
  const questions = {};
  const map = { vars: {}, sections: [] };
  let qn = 0;
  for (const q of plan.questions) {
    const id = String(++qn);
    const choiceIds = {};
    // "-- None --" is no answer in ServiceNow; as a choice of a JSM list it would be one, and satisfy "required".
    const choices = (q.choices || []).filter((c) => c.value !== '').map((c, i) => {
      const cid = String(i + 1);
      choiceIds[c.value] = cid;
      return { id: cid, label: c.label || c.value };
    });
    const fq = { type: q.type, label: q.label || q.var, questionKey: q.var.slice(0, 50) };
    if (q.description) fq.description = q.description;
    if (CHOICE_TYPES.has(q.type)) fq.choices = choices;
    const validation = {};
    if (q.required) validation.rq = true;
    if (q.regex) validation.rgx = { m: q.regex.message || 'Invalid value', p: q.regex.pattern };
    fq.validation = validation;
    // The stand-ins' symbol for the person filling the form is no answer a JSM form can start on.
    if (q.defaultValue != null && q.defaultValue !== '' && q.defaultValue !== REQUESTER) {
      if (CHOICE_TYPES.has(q.type)) {
        const vals = String(q.defaultValue).split(',');
        const cids = vals.map((v) => choiceIds[v]).filter(Boolean);
        if (cids.length) fq.defaultAnswer = { choices: cids };
      } else if (q.type === 'da') fq.defaultAnswer = { date: q.defaultValue };
      else fq.defaultAnswer = { text: String(q.defaultValue) };
    }
    questions[id] = fq;
    map.vars[q.var] = { qid: id, type: q.type, choices: choiceIds, checkbox: !!q.checkbox };
  }
  const qidOf = (q) => map.vars[q.var].qid;

  const secs = sectionsOf(plan);
  if (intro && (!secs.length || secs[0].cond)) secs.unshift({ cond: '', header: null, questions: [] });
  const sections = {};
  const conditions = {};
  const layout = [];
  let cn = 0;
  const problems = [];
  secs.forEach((s, i) => {
    const sid = String(i);
    layout.push(layoutDoc(s, qidOf, i === 0 ? intro : null));
    const sec = { sectionType: 'b', name: s.header || `Section ${i + 1}` };
    if (s.cond) {
      const c = plan.conditions[s.cond] && showOf(plan.conditions[s.cond]);
      const built = !c ? { error: `unknown condition ${s.cond}` } : c.error ? c : conditionInput(c, map);
      if (built.error) {
        problems.push({ section: sid, error: built.error });
      } else {
        const cid = String(++cn);
        conditions[cid] = { i: built.input, o: { sIds: [sid], t: c.t } };
        sec.conditions = [cid];
      }
    }
    sections[sid] = sec;
    map.sections.push({ sid, vars: s.questions.map((q) => q.var), cond: s.cond || null });
  });

  const design = {
    conditions,
    layout,
    questions,
    sections,
    settings: { name: (plan.requestType?.name || plan.item?.name || 'Form').slice(0, 255), submit: { lock: false, pdf: false }, language: 'en' },
  };
  return { design, map, problems };
}

// The JSM customer portal does not apply "hide" conditions: the Forms API accepts and stores one,
// and the section stays on screen (tools/live-jsm.js, Developer Laptop, 7 Dec 2026: hidden for
// Linux in the design, shown on the portal). So a hide condition is written as "show when not":
// the negation of an OR of ANDs is an AND of ORs, multiplied out back into an OR of ANDs. A check
// that is false on an empty answer (a number or range compare) gets "or empty" in its negation,
// so an empty answer still shows the section, as it did before it was hidden.
const NEGATE = { in: 'notin', notin: 'in', eq: 'neq', neq: 'eq', contains: 'notcontains', notcontains: 'contains', empty: 'notempty', notempty: 'empty', gt: 'lte', lte: 'gt', gte: 'lt', lt: 'gte' };
const MAX_GROUPS = 64;

function negatedCheck(ch) {
  if (ch.op === 'between') return [{ ...ch, op: 'lt', values: [ch.values[0]] }, { ...ch, op: 'gt', values: [ch.values[1]] }, { var: ch.var, op: 'empty', values: [] }];
  if (!NEGATE[ch.op]) return null;
  const neg = { ...ch, op: NEGATE[ch.op] };
  return ['gt', 'gte', 'lt', 'lte'].includes(ch.op) ? [neg, { var: ch.var, op: 'empty', values: [] }] : [neg];
}

export function showOf(c) {
  if (c.t !== 'hide') return c;
  let dnf = [[]];
  for (const group of c.dnf || []) {
    const alts = [];
    for (const ch of group) {
      const n = negatedCheck(ch);
      if (!n) return { error: `operator ${ch.op} has no JSM form equivalent` };
      alts.push(...n);
    }
    if (!alts.length) return { error: 'empty condition' };
    dnf = dnf.flatMap((g) => alts.map((a) => [...g, a]));
    if (dnf.length > MAX_GROUPS) return { error: `the hide condition becomes ${dnf.length}+ groups when written as a show condition (the JSM portal does not apply hide conditions)` };
  }
  return { ...c, t: 'sh', dnf };
}

// A condition with one check on one choice question uses the plain choice input (co);
// anything else uses groups of field checks: OR across groups, AND inside a group.
const notAChoice = (ch) => `${ch.values.map((v) => (v === '' ? '(empty)' : `"${v}"`)).join(', ')}: a condition reads this value of ${ch.var}, which is not one of its choices`;
function conditionInput(c, map) {
  const dnf = c.dnf || [];
  if (!dnf.length) return { error: 'empty condition' };
  for (const group of dnf) {
    for (const ch of group) {
      if (!CHECK_OPS.has(ch.op)) return { error: `operator ${ch.op} has no JSM form equivalent` };
      if (!map.vars[ch.var]) return { error: `condition reads ${ch.var}, which is not a question on this form` };
    }
  }
  // Compared with no answer at all: "-- None --" is not one of the list's choices.
  const isNone = (ch) => CHOICE_TYPES.has(map.vars[ch.var].type) && ch.values?.length === 1 && ch.values[0] === '' && ['in', 'eq', 'notin', 'neq'].includes(ch.op);
  const only = dnf.length === 1 && dnf[0].length === 1 ? dnf[0][0] : null;
  if (only && only.op === 'in' && !isNone(only) && CHOICE_TYPES.has(map.vars[only.var].type)) {
    const m = map.vars[only.var];
    const cids = only.values.map((v) => m.choices[v]).filter(Boolean);
    if (cids.length !== only.values.length) return { error: notAChoice(only) };
    return { input: { co: { cIds: { [m.qid]: cids } } } };
  }
  const groups = [];
  for (const g of dnf) {
    const checks = [];
    for (const ch of g) {
      const m = map.vars[ch.var];
      if (isNone(ch)) { checks.push({ fieldId: m.qid, type: ['in', 'eq'].includes(ch.op) ? FIELD_CHECK.empty : FIELD_CHECK.notempty, constraint: [] }); continue; }
      let constraint = (ch.values || []).map(String);
      if (CHOICE_TYPES.has(m.type) && (ch.op === 'in' || ch.op === 'notin' || ch.op === 'eq' || ch.op === 'neq')) {
        constraint = constraint.map((v) => m.choices[v]);
        if (constraint.some((x) => !x)) return { error: notAChoice(ch) };
      }
      checks.push({ fieldId: m.qid, type: FIELD_CHECK[ch.op], constraint });
    }
    groups.push({ operator: 'AND', checks });
  }
  return { input: { co: { cIds: {} }, groups, operator: 'OR' } };
}
