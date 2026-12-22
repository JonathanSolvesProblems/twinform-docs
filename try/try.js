// The public "try both forms" page. The two forms, the comparison and the publish verdict are the app's own
// modules (engine/, copied from src/core by tools/build-site.js); this file only draws them. Nothing the
// visitor types leaves the page.

import { ITEMS } from './items.js';
import { twinState, simplestScenario, firstDifferentAnswers, inWords } from './engine/core/parity/twin.js';
import { parityForItem, afterAccepting, acceptLossInPlan, canAccept, flagId, PUBLISHABLE } from './engine/core/parity/run.js';
import { choicesOf } from './engine/core/sim/snow.js';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k in e && k !== 'list') e[k] = v;
    else e.setAttribute(k, v);
  }
  e.append(...kids.filter((x) => x !== null && x !== undefined));
  return e;
};
const slug = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// step: how much of the agent's run the JSM form shows (0 is the copy it started from).
const state = { at: 0, copy: 'literal', step: 0, answers: {} };
const checks = new Map(); // key() -> the parity result, worked out once
const accepted = new Map(); // key() -> the form's plan with what the visitor accepted on it
const current = () => ITEMS[state.at];
const key = (step = state.step) => `${state.at}|${state.copy}|${step}`;
const planOf = (step = state.step) => accepted.get(key(step)) || (state.copy === 'literal' ? current().literal : current().plans[step]);
const LISTS = new Set(['select', 'multiple_choice', 'yes_no', 'numeric_scale', 'lookup_select']);

const WHY = {
  visible: (r) => (r.snow.shown ? 'ServiceNow asks this. This form does not.' : r.snow.held ? 'ServiceNow fills this in itself and never asks it.' : 'ServiceNow does not ask this with these answers.'),
  mandatory: (r) => (r.snow.required ? 'ServiceNow requires an answer here.' : 'ServiceNow does not require an answer here.'),
  readOnly: (r) => (r.snow.readOnly ? 'ServiceNow locks this field.' : 'ServiceNow lets the requester change this field.'),
  value_live: (r) => (r.snow.value ? `ServiceNow shows "${r.snow.value}" here.` : 'ServiceNow leaves this empty.'),
};

function answer(name, value) {
  state.answers = { ...state.answers, [name]: value };
  setTimeout(draw); // after a Tab has moved the focus, so draw() can give it back
}

// One question on one form, as a control the visitor can answer. Both forms take the same answers.
function control(v, side, id) {
  const common = { id, disabled: !!side.readOnly };
  if (side.table) return el('div', { className: 'table' }, 'A table with several rows');
  if (!v) return el('textarea', { ...common, rows: 2, placeholder: 'One row per line' });
  if (v.type === 'checkbox') {
    return el('label', { className: 'tick' }, el('input', { ...common, type: 'checkbox', checked: side.value === 'Ticked', onchange: (e) => answer(v.name, String(e.target.checked)) }), ' Yes');
  }
  if (LISTS.has(v.type)) {
    const choices = choicesOf(v);
    const chosen = choices.find((c) => c.label === side.value);
    const s = el('select', { ...common, onchange: (e) => answer(v.name, e.target.value) });
    if (v.includeNone || !chosen) s.append(el('option', { value: '', textContent: 'Select...', selected: !chosen }));
    for (const c of choices) if (c.value !== '') s.append(el('option', { value: c.value, textContent: c.label, selected: c === chosen }));
    return s;
  }
  const typed = { ...common, value: side.value, onchange: (e) => answer(v.name, e.target.value) };
  if (v.type === 'date') return el('input', { ...typed, type: 'date' });
  if (v.type === 'attachment') return el('input', { ...typed, type: 'text', placeholder: 'A file. Here, type any name' });
  if (v.type === 'multi_line') return el('textarea', { ...typed, rows: 2 });
  return el('input', { ...typed, type: 'text' });
}

// Red is a difference nobody has explained; amber is one Twinform named, which waits for a person.
function question(v, side, label, where, marks, named = false) {
  const id = `${where}-${v ? v.name : label}`;
  const mark = marks.length ? (named ? ' named' : ' wrong') : '';
  const notes = marks.map((m) => el('p', { className: 'why' }, m));
  if (!side.shown) {
    return el('div', { className: `q gone${mark}` }, el('p', {}, `Not shown: ${label}${side.held ? `, which ServiceNow would hold as "${side.held}"` : ''}`), ...notes);
  }
  return el('div', { className: `q${mark}` },
    el(v?.type === 'checkbox' || side.table ? 'div' : 'label', { className: 'name', ...(v?.type === 'checkbox' || side.table ? {} : { htmlFor: id }) }, label, side.required ? el('span', { className: 'star', title: 'required' }, ' *') : null, side.readOnly ? el('span', { className: 'note' }, ' read-only') : null),
    control(v, side, id), ...notes);
}

function draw() {
  const { item } = current();
  const focus = document.activeElement?.id;
  const t = twinState(item, planOf(), state.answers);
  const named = (r) => (state.copy === 'rebuilt' || accepted.has(key())) && !!r.explained;
  const by = new Map(item.variables.map((v) => [v.name, v]));
  $('twin').replaceChildren(
    el('h3', {}, 'ServiceNow'), el('h3', {}, state.copy === 'literal' ? 'JSM, copied field for field' : state.step < last() ? `JSM, after step ${state.step} of ${last()}` : 'JSM, rebuilt by the agent'),
    ...t.rows.flatMap((r) => [
      question(by.get(r.var), r.snow, r.label, 'snow', []),
      question(by.get(r.var), r.jsm, r.jsmLabel, 'jsm', r.rowsNotCompared ? [] : [...r.differs.map((d) => WHY[d](r)), ...(named(r) ? [r.explained.accepted ? 'You accepted this.' : r.explained.decided ? 'The owner decided this. It waits to be accepted.' : 'The agent named this one. It waits for a person to accept it.'] : [])], named(r)),
    ]),
  );
  $('verdict').className = !t.differ ? 'good' : t.rows.every((r) => !r.differs.length || named(r)) ? 'waits' : 'bad';
  $('verdict').textContent = t.differ ? `${count(t.differ, 'question differs', 'questions differ')} with these answers` : 'Both forms ask, require and show the same with these answers';
  if (state.copy === 'literal' && current().run) $('verdict').append('. ', el('button', { type: 'button', className: 'link', onclick: () => { open(state.at, 'rebuilt'); $('play').focus(); } }, 'See what the agent did with this form'));
  $('unproven').textContent = t.unproven.length ? `This form also calls ServiceNow's server (${t.unproven.join(', ')}), which nothing outside ServiceNow can run, so the left side may be missing what the server would fill in.` : '';
  if (focus && focus !== document.activeElement?.id) document.getElementById(focus)?.focus();
}

// The whole check: every combination of answers that changes the form, on this page, in the visitor's browser.
function check(step = state.step) {
  const { item } = current();
  const k = key(step);
  if (!checks.has(k)) {
    const t0 = performance.now();
    const plan = planOf(step);
    const result = { ...parityForItem(item, plan), plan };
    const words = inWords(item);
    const ms = performance.now() - t0;
    // What is sent differs because what is shown does: one line for the two.
    const shown = new Set(result.diffs.filter((d) => d.dim === 'value_live').map((d) => d.var));
    checks.set(k, { result, ms, diffs: result.diffs.filter((d) => d.dim !== 'value_submitted' || !shown.has(d.var)).map((d) => {
      const s = simplestScenario(item, plan, d, { until: Date.now() + 1500 });
      return { ...d, answers: s.scenario, when: Object.entries(s.scenario).map(([k, v]) => words(k, v)).join(' and ') };
    }) });
  }
  return checks.get(k);
}

const DIM = { visible: 'asked on one form only', mandatory: 'required on one form only', readOnly: 'locked on one form only', value_live: 'shows a different answer', value_submitted: 'sent with a different answer', submit: 'one form cannot be sent' };

// A question by its label where the app's note uses its variable name.
const labelled = (text) => current().item.variables.reduce((s, v) => s.replace(new RegExp(`\\b${v.name}\\b`, 'g'), () => (/_/.test(v.name) ? `"${v.label}"` : v.name)), text);

function drawCheck() {
  const { result, ms, diffs } = check();
  const ok = PUBLISHABLE.has(result.status);
  const { differs, unproven } = result.counts;
  const found = [differs ? `${differs === result.scenarios ? 'Every one' : differs} ${differs === 1 || differs === result.scenarios ? 'gives' : 'give'} a different form.` : '', unproven ? `${unproven} cannot be decided without ServiceNow's server, so Twinform does not call them the same.` : ''].filter(Boolean);
  $('played').textContent = `Twinform filled in both forms with ${count(result.scenarios, 'combination', 'combinations')} of answers, here in your browser, in ${Math.max(1, Math.round(ms))} ms. ${found.join(' ') || 'All of them behave the same.'}`;
  $('diffs').replaceChildren(...diffs.map((d) => el('li', {},
    el('strong', {}, d.label || (d.var === '(form)' ? 'The form' : d.var)), `: ${DIM[d.dim] || d.dim}${d.when ? `, when ${d.when}` : ''}. `,
    el('button', { type: 'button', className: 'link', onclick: () => { state.answers = { ...d.answers }; draw(); $('verdict').scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); } }, 'Show it above'))));
  const waits = result.losses.length;
  $('gate').className = ok ? 'good' : result.unexplained.length ? 'bad' : 'waits';
  $('gate').textContent = ok ? (result.status === 'accepted' ? 'Publish: allowed. A person accepted everything that changed, so it can go on the portal.' : 'Publish: allowed. It behaves the same, so it can go on the portal.')
    : result.unexplained.length ? 'Publish: refused. It behaves differently and nobody has explained why.'
      : `Publish: refused until a person decides. ${count(waits, 'decision waits', 'decisions wait')}. Here, that person is you.`;
  $('waits').replaceChildren(...(ok || result.unexplained.length ? [] : result.losses.map((l) => el('li', {}, labelled(l.detail), l.proposal ? ` It suggests: ${labelled(l.proposal)}` : '', canAccept(l) ? el('button', { type: 'button', className: 'act accept', onclick: () => accept(l) }, 'Accept') : null))));
}

// The person's part. As in the app, an acceptance goes on that one difference, and what still waits is
// worked out again.
function accept(loss) {
  const k = key();
  const { result } = check();
  const plan = structuredClone(result.plan);
  if (!acceptLossInPlan(current().item, plan, flagId(loss), { accountId: 'you', at: new Date().toISOString() })) return;
  accepted.set(k, plan);
  checks.set(k, { ...checks.get(k), result: afterAccepting(current().item, { ...result, plan }) });
  drawRun(playing ? state.step : last()); draw(); drawCheck();
  (document.querySelector('#waits button') || $('gate')).focus();
}

// The agent's recorded run, one tool call at a time.
const last = () => current().plans.length - 1;
const labelOf = (name) => `"${current().item.variables.find((v) => v.name === name)?.label || name}"`;
const either = (list) => list.join(' or ');
const checkWords = (c) => (c.op === 'in' ? either(c.values.map((x) => inWords(current().item)(c.variable, x))) : `${labelOf(c.variable)} ${c.op} ${c.values.join(', ')}`);
const whenWords = (dnf) => either(dnf.map((g) => g.map(checkWords).join(' and ')));
function stepWords({ tool, input: i }) {
  if (tool === 'set_visibility') return i.mode === 'always' ? `Ask ${labelOf(i.variable)} every time` : `${i.mode === 'hide_when' ? 'Hide' : 'Ask'} ${labelOf(i.variable)} ${i.mode === 'hide_when' ? '' : 'only '}when ${whenWords(i.when)}`;
  if (tool === 'set_question') return i.remove ? `Take ${labelOf(i.variable)} off the form` : `Change ${labelOf(i.variable)}`;
  if (tool === 'add_rule') return `Add a rule that runs when the request is created and sets ${[...new Set(i.set.map((x) => labelOf(x.variable)))].join(' and ')}${i.when ? `, when ${whenWords(i.when)}` : ''}`;
  return `${i.kind === 'person_decision' ? 'Write down what the owner decided about' : 'Tell the owner what changes for'} ${i.variables.map(labelOf).join(' and ')}`;
}
function afterWords(step) {
  const { result } = check(step);
  const { differs, unproven } = result.counts;
  const now = step ? 'now ' : '';
  if (result.status === 'accepted') return ['good', 'You accepted everything that changed. It can be published.'];
  if (PUBLISHABLE.has(result.status)) return ['good', `All ${result.scenarios} combinations of answers ${now}give the same form. It can be published.`];
  if (!result.unexplained.length) return ['waits', differs || unproven ? `${count(result.losses.length, 'decision waits', 'decisions wait')} for a person. Nothing differs without a reason given.` : `All ${result.scenarios} combinations of answers ${now}give the same form. ${count(result.losses.length, 'decision waits', 'decisions wait')} for a person.`];
  if (unproven) return ['bad', `${differs ? `${differs} of ${result.scenarios} combinations of answers ${differs === 1 ? 'gives' : 'give'} a different form, ` : ''}${unproven} cannot be decided without ServiceNow's server, and nothing says so yet.`];
  return ['bad', differs === result.scenarios ? `Every combination of answers ${step ? 'still ' : ''}gives a different form, and nothing says why.` : `${differs} of ${result.scenarios} combinations of answers ${differs === 1 ? 'gives' : 'give'} a different form, and nothing says why.`];
}

let playing = 0;
function stop() { clearTimeout(playing); playing = 0; $('play').textContent = 'Play the run'; }

function drawRun(upTo = last()) {
  const { run } = current();
  $('run').hidden = state.copy === 'literal' || !run;
  if ($('run').hidden) return;
  $('ask').hidden = !run.ask;
  $('ask').textContent = run.ask ? `The owner of the form had decided: "${run.ask}"` : '';
  $('record').textContent = `Claude on Forge LLM, inside the app, ${new Date(`${run.at}T12:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })}. The whole run took ${(run.ms / 1000).toFixed(1)} seconds. Pick a step to see the form as it was then.`;
  const row = (step, at, what, because) => {
    const [tone, then] = afterWords(step);
    return el('li', {}, el('button', { type: 'button', ...(step === state.step ? { 'aria-current': 'step' } : {}), onclick: () => { stop(); show(step); document.querySelector('#steps [aria-current=step]')?.focus(); } },
      el('span', { className: 'at' }, at), el('span', { className: 'what' }, what), because ? el('span', { className: 'because' }, because) : null, el('span', { className: `then ${tone}` }, then)));
  };
  $('steps').replaceChildren(
    row(0, 'Start', 'The form copied field for field, with nothing explained yet', null),
    ...run.steps.slice(0, upTo).map((s, i) => row(i + 1, `${(s.ms / 1000).toFixed(1)} s`, stepWords(s), s.input.reason || `${labelled(s.input.what_differs)} It suggests: ${labelled(s.input.proposal)}`)),
    ...(upTo < last() ? [el('li', { className: 'busy' }, 'Claude is choosing the next step...')] : []),
  );
}

function show(step, upTo = last()) {
  state.step = step;
  drawRun(upTo); draw(); drawCheck();
}

// Each step appears after the time the run took to reach it, cut to two and a half seconds.
function play() {
  if (playing) { stop(); show(last()); return; }
  $('play').textContent = 'Skip to the end';
  const { steps } = current().run;
  // On a phone the steps would appear below the screen.
  if ($('play').getBoundingClientRect().bottom > innerHeight - 320) $('play').scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  const next = (n) => {
    show(n, n);
    if (n === last()) { stop(); return; }
    playing = setTimeout(() => next(n + 1), Math.min(2500, Math.max(1200, steps[n].ms - (steps[n - 1]?.ms || 0))));
  };
  next(0);
}

function open(at, copy) {
  stop();
  Object.assign(state, { at, copy, step: copy === 'rebuilt' ? ITEMS[at].plans.length - 1 : 0 });
  for (const b of document.querySelectorAll('#items button')) b.setAttribute('aria-pressed', String(+b.dataset.at === at));
  for (const b of document.querySelectorAll('#copies button')) b.setAttribute('aria-pressed', String(b.dataset.copy === copy));
  const none = !ITEMS[at].run;
  Object.assign(document.querySelector('[data-copy=rebuilt]'), { disabled: none, textContent: none ? 'Rebuilt by the agent (not needed)' : 'Rebuilt by the agent' });
  $('about').textContent = current().about;
  history.replaceState(null, '', `#${slug(current().item.name)}${copy === 'rebuilt' ? '/agent' : ''}`);
  draw();
  drawRun();
  $('played').textContent = 'Playing every combination of answers on both forms...';
  $('diffs').replaceChildren(); $('waits').replaceChildren();
  $('gate').className = ''; $('gate').textContent = '';
  setTimeout(() => { if (state.at === at && state.copy === copy && !playing) drawCheck(); }, 30);
}

$('items').replaceChildren(...ITEMS.map((x, i) => el('button', { type: 'button', 'data-at': String(i), onclick: () => { state.answers = firstDifferentAnswers(x.item, x.literal); open(i, 'literal'); } }, x.item.name)));
for (const b of document.querySelectorAll('#copies button')) b.addEventListener('click', () => open(state.at, b.dataset.copy));
$('again').addEventListener('click', () => { state.answers = {}; draw(); });
$('play').addEventListener('click', play);
// try.html#software-purchase opens that form, and #software-purchase/agent the agent's run on it.
const [form, what] = location.hash.slice(1).split('/');
const first = Math.max(0, ITEMS.findIndex((x) => slug(x.item.name) === form));
state.answers = firstDifferentAnswers(ITEMS[first].item, ITEMS[first].literal);
open(first, what === 'agent' && ITEMS[first].run ? 'rebuilt' : 'literal');
document.body.dataset.ready = 'yes';
