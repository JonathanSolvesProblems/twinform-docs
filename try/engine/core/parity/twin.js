// The twin view: one requester's answers played into the ServiceNow form and the JSM form, and what
// each of them shows at that moment, question by question. It runs the same two simulators and the
// same comparison as the parity check (run.js), one scenario at a time, so what a person sees here
// is what the check saw. Nothing is stored and no model is called.

import { createSnowForm, choicesOf } from '../sim/snow.js';
import { createJsmForm } from '../sim/jsm.js';
import { buildFormDesign } from '../jsm/forms.js';
import { INPUT_TYPES } from '../snow/catalog.js';
import { REQUESTER } from '../rules/engine.js';
import { scenariosFor, triggerVariables, domainOf } from './scenarios.js';
import { play, compare, liveDiffs, tablesOf, heldBy, lossesOf, explainer, DECIDED } from './run.js';

const inputsOf = (item) => item.variables.filter((v) => INPUT_TYPES.has(v.type));
const jsmFormOf = (plan) => {
  const built = buildFormDesign(plan);
  return { design: built.design, map: built.map, rules: plan.rules || [] };
};

// A stored value in the words the form uses: a choice's label, not its value.
export function shownValue(v, value) {
  if (value === REQUESTER) return 'the person filling in the form';
  if (v.type === 'checkbox') return value === 'true' ? 'Ticked' : 'Not ticked';
  if (value === '' || value == null) return '';
  const choices = choicesOf(v);
  const label = (x) => choices.find((c) => c.value === x)?.label || x;
  return ['list_collector', 'lookup_multiple_choice'].includes(v.type) ? String(value).split(',').map(label).join(', ') : label(String(value));
}

// One answer of a scenario in the form's own words: "Operating system" is Linux.
export function inWords(item) {
  const by = new Map(item.variables.map((v) => [v.name, v]));
  return (name, value) => {
    const v = by.get(name);
    if (!v) return `${name} = ${value || '(empty)'}`;
    const said = shownValue(v, value);
    return `"${v.label || name}" is ${v.type === 'checkbox' ? said.toLowerCase() : said || 'empty'}`;
  };
}

// The questions whose answers change the form, with the answers worth trying in each.
// Those the JSM form's own conditions read count too, whether or not ServiceNow looks at them.
export function controlsOf(item, plan = null) {
  return triggerVariables(item, plan).map((v) => ({
    var: v.name,
    label: v.label || v.name,
    options: domainOf(v, item, plan).slice(0, 60).map((value) => ({ value, label: shownValue(v, value) || '(left empty)' })),
  }));
}

// Both forms after these answers, given in the order the form asks them. A difference somebody has
// explained (a decision of the owner, a flag) is told apart from one nobody has.
export function twinState(item, plan, answers = {}) {
  const snowForm = createSnowForm(item);
  const jsmForm = createJsmForm(jsmFormOf(plan));
  const taken = {};
  const held = heldBy(item, plan);
  for (const v of inputsOf(item)) {
    if (!Object.hasOwn(answers, v.name)) continue;
    taken[v.name] = { snow: held.has(v.name) ? snowForm.hold(v.name, answers[v.name]) : snowForm.fill(v.name, answers[v.name]), jsm: jsmForm.fill(v.name, answers[v.name]) };
  }
  const snow = snowForm.observe();
  const jsm = jsmForm.observe();
  const labels = new Map(plan.questions.map((q) => [q.var, q.label]));
  const side = (v, o) => (o && o.visible ? { shown: true, required: !!o.mandatory, readOnly: !!o.readOnly, value: shownValue(v, o.value) } : { shown: false });
  const rows = inputsOf(item).map((v) => ({
    var: v.name,
    label: v.label || v.name,
    jsmLabel: labels.get(v.name) || v.label || v.name,
    snow: held.has(v.name) ? { shown: false, held: shownValue(v, snow[v.name].value) || '(empty)' } : side(v, snow[v.name]),
    jsm: side(v, jsm[v.name]),
    differs: liveDiffs(v, snow[v.name], jsm[v.name]).map((d) => d.dim),
  }));
  // A table with several rows, asked as text: whether each form shows it is compared, its rows are not.
  for (const t of tablesOf(item)) {
    const label = labels.get(t.name) || t.title || t.name;
    const [s, j] = [snowForm.isVisible(t.name), !!jsm[t.name]?.visible];
    const table = (shown, more) => (shown ? { shown, required: false, readOnly: false, value: '', ...more } : { shown });
    rows.push({ var: t.name, label, jsmLabel: label, snow: table(s, { table: true }), jsm: table(j, { required: !!jsm[t.name]?.mandatory }), differs: s === j ? [] : ['visible'], rowsNotCompared: s && j });
  }
  const flagOf = explainer(lossesOf(item, plan));
  for (const r of rows.filter((x) => x.differs.length)) {
    const flags = r.differs.map((dim) => flagOf(r.var, dim));
    r.explained = flags.every(Boolean) ? { decided: flags.some((f) => f.kind === DECIDED), accepted: flags.every((f) => f.acceptedBy) } : null;
  }
  return { rows, taken, differ: rows.filter((r) => r.differs.length).length, open: rows.filter((r) => r.differs.length && !r.explained).length, unproven: [...new Set(snowForm.log.unproven.map((u) => u.api || u.kind))] };
}

// The fewest answers that still show one difference: "operating_system = linux", not that and
// every other question at its first value. Answers are dropped one at a time while the same
// question still differs in the same way.
//
// The check also fills in whatever a form requires, so an answer it gave by itself can be what causes
// the difference: those count as answers here. A difference on screen is looked for with exactly the
// answers listed and nothing else, which is also how "Show it above" plays them. One on the submitted
// request needs the required questions filled in, so there an answer is listed when another one in
// its place makes the difference go away, or changes what either form sends.
export function simplestScenario(item, plan, diff, { until = Infinity } = {}) {
  const published = jsmFormOf(plan);
  const inputs = inputsOf(item);
  const held = heldBy(item, plan);
  const both = (values, required) => [play(createSnowForm(item), item, { values }, inputs, held, { required }), play(createJsmForm(published), item, { values }, inputs, null, { required })];
  const sent = ['submit', 'value_submitted'].includes(diff.dim);
  const seen = (values, required = sent) => compare(item, ...both(values, required)).find((d) => d.var === diff.var && d.dim === diff.dim) || null;
  const [snow, jsm] = both(diff.example.scenario, true);
  const given = { ...jsm.answered, ...snow.answered };
  const all = Object.fromEntries(inputs.filter((v) => v.name in diff.example.scenario || v.name in given).map((v) => [v.name, diff.example.scenario[v.name] ?? given[v.name]]));
  // A value that differs only because the check filled the question in on one side cannot be shown by
  // answering both the same: then the scenario it was found in stands.
  let values = !sent && seen(all) ? all : { ...diff.example.scenario };
  const required = sent || values !== all;
  let last = seen(values, required);
  if (!last) return diff.example;
  for (const k of Object.keys(values)) {
    if (Date.now() > until) break;
    const fewer = { ...values };
    delete fewer[k];
    const still = seen(fewer, required);
    if (still) { values = fewer; last = still; }
  }
  if (required) {
    const [s, j] = both(values, true);
    const alone = { ...j.answered, ...s.answered };
    const needed = {};
    for (const v of inputs.filter((x) => x.name in alone)) {
      if (Date.now() > until) break;
      const other = domainOf(v, item, plan).find((x) => x !== alone[v.name] && x !== '');
      if (other === undefined || v.name === diff.var) continue;
      const then = seen({ ...values, [v.name]: other }, true);
      if (!then || then.snow !== last.snow || then.jsm !== last.jsm) needed[v.name] = alone[v.name];
    }
    values = Object.fromEntries(inputs.filter((v) => v.name in values || v.name in needed).map((v) => [v.name, values[v.name] ?? needed[v.name]]));
  }
  return { scenario: values, snow: last.snow, jsm: last.jsm };
}

// The answers to open the view on: the simplest ones where this plan differs from ServiceNow on
// screen (a question shown or hidden counts before a value), or none when it never does.
export function firstDifferentAnswers(item, plan, { budgetMs = 2500 } = {}) {
  const until = Date.now() + budgetMs;
  let best = null;
  for (const sc of scenariosFor(item, { plan }).scenarios) {
    if (Date.now() > until) break;
    const { rows } = twinState(item, plan, sc.values);
    const hidden = rows.find((r) => r.differs.includes('visible'));
    const any = hidden || rows.find((r) => r.differs.length);
    if (!any) continue;
    if (!best || hidden) best = { values: sc.values, var: any.var, dim: hidden ? 'visible' : any.differs[0] };
    if (hidden) break;
  }
  if (!best) return {};
  let values = { ...best.values };
  for (const k of Object.keys(values)) {
    if (Date.now() > until) break;
    const fewer = { ...values };
    delete fewer[k];
    if (twinState(item, plan, fewer).rows.some((r) => r.var === best.var && r.differs.includes(best.dim))) values = fewer;
  }
  return values;
}
