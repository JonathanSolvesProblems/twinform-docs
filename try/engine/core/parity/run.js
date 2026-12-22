// Parity: play the same requester through the ServiceNow form and the rebuilt JSM form,
// then compare what each shows, requires and submits.
//
// Per scenario the outcome is one of:
//   same            every variable is shown, required and valued the same, before and after submit
//   same_on_submit  the submitted request is the same, but a value appears only after
//                   submission in JSM (a creation-time rule) where ServiceNow showed it live
//   differs         something a requester sees or submits is different
//   unproven        the ServiceNow side called something the stand-in cannot run (a server
//                   call, the page), so only the live check can decide
//
// An item is "same" only when every scenario is same (or same_on_submit, counted apart),
// and nothing the scenarios cannot measure was lost on the way: a flag of a LOSS_KINDS kind
// (a table turned into text, a read-only field made editable, a script not carried over)
// holds the item at "same_except_flagged" until a person accepts it by name.

import { createSnowForm, boxGroups, effectKey, isRequesterDefault } from '../sim/snow.js';
import { createJsmForm } from '../sim/jsm.js';
import { unseenIn } from '../sim/unseen.js';
import { buildFormDesign, CHOICE_TYPES } from '../jsm/forms.js';
import { INPUT_TYPES, LAYOUT_TYPES } from '../snow/catalog.js';
import { termsOf } from '../snow/query.js';
import { scenariosFor, fillerFor } from './scenarios.js';

const norm = (v, isCheckbox) => (isCheckbox && (v === 'false' || v === '') ? '' : v ?? '');

// Exported for tools/live-snow.js, which plays the same requester on the live portal.
// held: the questions ServiceNow fills in itself and the JSM form asks (heldBy); the ServiceNow form
// is given the same answer, as if its own lookup had found it.
// required: false plays only the answers given, without filling in what the form still requires;
// answered lists what was filled in that way.
export function play(form, item, scenario, inputs, held = null, { required = true } = {}) {
  const filled = {};
  const answered = {};
  // In form order, then again for a question that only a later answer put on screen.
  for (let pass = 0, more = true; more && pass < 4; pass++) {
    more = false;
    for (const v of inputs) {
      if (filled[v.name] || !Object.prototype.hasOwnProperty.call(scenario.values, v.name)) continue;
      const value = scenario.values[v.name];
      filled[v.name] = held?.has(v.name) && form.hold ? form.hold(v.name, value) : form.fill(v.name, value);
      if (filled[v.name]) more = true;
    }
  }
  for (let pass = 0; required && pass < 3; pass++) {
    const obs = form.observe();
    let changed = false;
    for (const v of inputs) {
      const o = obs[v.name];
      if (!o || !o.mandatory) continue;
      if (Object.prototype.hasOwnProperty.call(scenario.values, v.name)) continue;
      if (o.value === '' || (v.type === 'checkbox' && o.value === 'false')) {
        const answer = fillerFor(v);
        if (form.fill(v.name, answer)) { changed = true; answered[v.name] = answer; }
      }
    }
    if (!changed) break;
  }
  const observed = form.observe();
  // Read before the submit scripts run, as the questions are. Only the ServiceNow form has sets.
  const tables = form.state ? Object.fromEntries(tablesOf(item).map((t) => [t.name, form.isVisible(t.name)])) : undefined;
  const submitted = form.submit();
  return { observed, submitted, filled, answered, ...(tables ? { tables } : {}) };
}

const ABSENT = { visible: false, mandatory: false, readOnly: false, value: '' };

// What one question shows differently while the form is being filled in. A question hidden on one
// side only differs in that alone; one hidden on both does not differ.
export function liveDiffs(v, s, j = ABSENT) {
  const cb = v.type === 'checkbox';
  if (s.visible !== j.visible) return [{ var: v.name, dim: 'visible', snow: s.visible, jsm: j.visible }];
  if (!s.visible) return [];
  const diffs = [];
  if (s.mandatory !== j.mandatory) diffs.push({ var: v.name, dim: 'mandatory', snow: s.mandatory, jsm: j.mandatory });
  if (s.readOnly !== j.readOnly) diffs.push({ var: v.name, dim: 'readOnly', snow: s.readOnly, jsm: j.readOnly });
  if (norm(s.value, cb) !== norm(j.value, cb)) diffs.push({ var: v.name, dim: 'value_live', snow: s.value, jsm: j.value });
  return diffs;
}

// A table with several rows (a multi-row variable set) is asked as one text question in JSM, and the
// form always waits for a person because of it (multi_row_set). Where the table is shown on one form
// and not on the other is told to that person beside the result. It is not scored: what fills a
// table's condition is often the page link or the server, which no scenario can play, so scoring it
// would reward a form that simply never shows the table.
export const tablesOf = (item) => (item.sets || []).filter((s) => s.type === 'one_to_many');

export function compare(item, snow, jsm) {
  const inputs = item.variables.filter((v) => INPUT_TYPES.has(v.type));
  const diffs = inputs.flatMap((v) => liveDiffs(v, snow.observed[v.name], jsm.observed[v.name]));
  if (snow.submitted.ok !== jsm.submitted.ok) {
    diffs.push({ var: '(form)', dim: 'submit', snow: snow.submitted.ok ? 'accepted' : `blocked: ${snow.submitted.missing.join(', ') || 'script'}`, jsm: jsm.submitted.ok ? 'accepted' : `blocked: ${jsm.submitted.missing.join(', ')}` });
  } else if (snow.submitted.ok) {
    for (const v of inputs) {
      const cb = v.type === 'checkbox';
      const a = norm(snow.submitted.values[v.name], cb);
      const b = norm(jsm.submitted.values[v.name], cb);
      // Hidden on both forms: an answer JSM does not have is told beside the result (hiddenValues), but
      // one a rule writes there, where ServiceNow stores nothing or something else, is a difference.
      // A question only JSM asks differs in that already (visible). What the requester typed there is
      // not a second difference; a rule that replaces it on creation is.
      const typed = jsm.observed[v.name]?.visible ? norm(jsm.observed[v.name].value, cb) : '';
      if (!snow.observed[v.name].visible && b === typed) continue;
      if (a !== b) diffs.push({ var: v.name, dim: 'value_submitted', snow: a, jsm: b });
    }
    // The scenarios answer no table, so whatever JSM stores for one was written by a rule or a default.
    for (const t of tablesOf(item)) {
      const b = norm(jsm.submitted.values[t.name]);
      if (b) diffs.push({ var: t.name, dim: 'value_submitted', snow: '', jsm: b });
    }
  }
  return diffs;
}

export function gradeScenario(diffs, unproven) {
  if (diffs.some((d) => d.dim !== 'value_live')) return unproven ? 'unproven' : 'differs';
  if (diffs.length) return unproven ? 'unproven' : 'same_on_submit';
  return unproven ? 'unproven' : 'same';
}

// A difference a person decided on (src/agent/decision.js).
export const DECIDED = 'person_decision';

// The questions ServiceNow always hides and fills in itself, which the owner decided requesters answer
// on the JSM form ("ask Has Co-Borrower as a tick box"). Asking it is a difference, and stays one. What
// follows from the answer is compared with ServiceNow holding the same answer: a section both forms
// show when there is a co-borrower is not a second difference.
export function heldBy(item, plan) {
  const always = new Set(item.policies.filter((p) => !termsOf(p.condition).length).flatMap((p) => p.actions.filter((a) => a.visible === 'false').map((a) => a.variable)));
  const decided = new Set((plan.flags || []).filter((f) => f.kind === DECIDED).flatMap((f) => f.variables || []));
  return new Set((plan.questions || []).map((q) => q.var).filter((n) => always.has(n) && decided.has(n)));
}

// Flags for behaviour the scenarios do not compare, so parity alone cannot clear them.
export const LOSS_KINDS = new Set([
  'multi_row_set', 'read_only', 'masked', 'reference', 'table_choices', 'unsupported_type',
  'client_script', 'policy_script', 'always_hidden', 'protected_script', 'requester_default', 'script_unseen', 'server_default', 'policy_condition', 'tick_group',
  'policy_unseen', 'note_condition', 'attachment', 'format_check',
]);
// A required question whose list of choices is empty on the JSM form: nobody could send that form. No
// person can accept it away; the form has to change first.
export const CANNOT_ANSWER = 'cannot_answer';
export const canAccept = (f) => f.kind !== CANNOT_ANSWER;
// Flags no converter change can clear: losses the scenarios cannot see at all, and the one a
// requester default leaves (JSM cannot tell a field left as is from one cleared).
export const STRUCTURAL_KINDS = new Set(['multi_row_set', 'masked', 'reference', 'table_choices', 'unsupported_type', 'always_hidden', 'requester_default', 'policy_unseen', 'note_condition', 'attachment', 'format_check']);

const PORTAL = new Set(['1', '10']);
const ASKS_SERVER = /GlideAjax|GlideRecord|getReference/;
// A default ServiceNow works out on its server when the form opens ("javascript: ..."). The one that
// means the person filling the form is carried over (requester_default).
const serverDefault = (v) => /^javascript:/i.test(v.defaultValue || '') && !isRequesterDefault(v);
// Whether words the agent or a person wrote on a question speak of its default. A flag about a script
// never does, whatever question it names.
const saysDefault = (f) => f.kind === 'server_default'
  || (!f.script && /\bdefaults?\b|\bpre-?fill|\bfill(?:s|ed)? in\b/i.test([f.by === 'agent' || f.kind === DECIDED ? f.detail : '', ...(f.notes || []).map((n) => n.detail)].join(' ')));
// What the translation says about how a question is asked. It says nothing once the question is off
// the form: that it is not asked is what a person has to know then.
const HOW_ASKED = new Set(['multi_row_set', 'reference', 'table_choices', 'masked', 'read_only']);
const isGone = (f, onForm) => HOW_ASKED.has(f.kind) && f.by !== 'agent' && (f.variables || []).length > 0 && f.variables.every((n) => !onForm.has(n));
// Losses worked out from the form as it is now. One that is open again is worded again.
const WORKED_OUT = new Set(['server_default', 'policy_condition', 'always_hidden', 'client_script', 'policy_script', 'protected_script', 'script_unseen', 'tick_group',
  'policy_unseen', 'note_condition', 'attachment', 'format_check', 'unsupported_type']);
// Why a list has no choices on the JSM form, as far as Twinform looked.
function whyEmpty(v) {
  if (v?.type === 'list_collector') return `in ServiceNow the requester picks from the table "${v.listTable || v.reference}", and Twinform does not copy that table`;
  if (v?.choicesUnavailable) return `in ServiceNow it is filled from the table "${v.choicesUnavailable.table}", and ${v.choicesUnavailable.reason}`;
  return 'Twinform found none in ServiceNow';
}
// A policy can depend on a question requesters never see and nothing on the form sets: the page link
// or the server fills it in ("has a co-borrower", from the loan case). When that question is not on the
// JSM form, no condition there can follow it, and no scenario shows it: ServiceNow's form was only ever
// played with it as it starts. So it is told like a script that was not carried over.
const ACTIONS = ['visible', 'mandatory', 'readOnly'];
function outOfReach(item, onForm) {
  const hidden = new Set(item.policies.filter((p) => !termsOf(p.condition).length).flatMap((p) => p.actions.filter((a) => a.visible === 'false').map((a) => a.variable)));
  const code = [...item.clientScripts.filter((c) => PORTAL.has(String(c.uiType)) && !ASKS_SERVER.test(c.script || '')).map((c) => c.script), ...item.policies.flatMap((p) => (p.runScripts ? [p.scriptTrue, p.scriptFalse] : []))].join('\n');
  const isSet = (name) => new RegExp(`(?:setValue|clearValue)\\s*\\(\\s*['"](?:variables\\.)?${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}['"]`).test(code);
  const inputs = new Map(item.variables.filter((v) => INPUT_TYPES.has(v.type)).map((v) => [v.name, v]));
  const labelOf = new Map([...item.variables.map((v) => [v.name, v.label || v.name]), ...tablesOf(item).map((t) => [t.name, t.title || t.name])]);
  const out = [];
  for (const p of item.policies) {
    const reads = [...new Set(termsOf(p.condition).map((t) => t.variable))].filter((n) => inputs.has(n) && hidden.has(n) && !onForm.has(n) && !isSet(n));
    const acts = [...new Set(p.actions.filter((a) => labelOf.has(a.variable) && !hidden.has(a.variable) && ACTIONS.some((k) => a[k] !== 'ignore')).map((a) => a.variable))];
    if (reads.length && acts.length) out.push({ policy: p.name, reads, acts, labelOf });
  }
  return out;
}
// The scripts a plan says it carried over that did nothing to the ServiceNow form in any scenario: two
// forms that agree there say nothing about them, whoever made the claim. Returns the names left over.
function neverRan(item, plan, scripts) {
  const left = new Map(scripts.map((s) => [s.name, s.keys]));
  if (!left.size) return left;
  const inputs = item.variables.filter((v) => INPUT_TYPES.has(v.type));
  const held = heldBy(item, plan);
  for (const sc of scenariosFor(item, { plan }).scenarios) {
    const { effects } = playSnow(item, sc, inputs, held);
    for (const [name, keys] of left) if (keys.some((k) => effects.has(k))) left.delete(name);
    if (!left.size) break;
  }
  return left;
}
// The policies whose condition no answer tried ever made true on the ServiceNow form: what they do was
// never compared.
function neverMet(item, plan) {
  const left = new Set(item.policies.filter((p) => termsOf(p.condition).length && (p.actions.some((a) => ACTIONS.some((k) => a[k] !== 'ignore') || a.cleared) || (p.runScripts && !(emptyPolicyScript(p.scriptTrue) && emptyPolicyScript(p.scriptFalse))))));
  if (!left.size) return left;
  const inputs = item.variables.filter((v) => INPUT_TYPES.has(v.type));
  const held = heldBy(item, plan);
  for (const sc of scenariosFor(item, { plan }).scenarios) {
    for (const p of playSnow(item, sc, inputs, held).met) left.delete(p);
    if (!left.size) break;
  }
  return left;
}
// Whether ServiceNow asks for one box of a group, takes another one, and the JSM form does not, in an
// answer tried. Two boxes a requester never sees together are no such group.
function takesAnotherBox(item, plan, boxes, must) {
  const inputs = item.variables.filter((v) => INPUT_TYPES.has(v.type));
  const held = heldBy(item, plan);
  const published = publishedFrom(plan);
  return scenariosFor(item, { plan }).scenarios.some((sc) => {
    if (!boxes.some((n) => sc.values[n] === 'true')) return false;
    const { jsm, snow } = playBoth(item, published, sc, inputs, held);
    return !snow.submitted.missing.length && boxes.some((n) => snow.observed[n].mandatory && snow.observed[n].value !== 'true') && jsm.submitted.missing.some((n) => must.has(n));
  });
}
const publishedFrom = (plan) => { const { design, map } = buildFormDesign(plan); return { design, map, rules: plan.rules || [] }; };
const IDLE = 'was carried over, but none of the answers Twinform tried made it do anything in ServiceNow, so the comparison says nothing about it. Check by hand what it is for.';
const list = (names) => names.map((n) => `"${n}"`).join(', ').replace(/, ("[^"]*")$/, ' and $1');
const emptyPolicyScript = (s) => !s || !s.replace(/function onCondition\(\)\s*\{\s*\}/, '').trim();

// Everything a person has to look at, accepted or not: every loss flag, the agent's own
// flags, every field ServiceNow stored that the JSM form no longer has, and every script
// that was neither carried over (as a rule, or as conditions parity then checks) nor named
// in a flag.
export function lossesOf(item, plan) {
  const flags = plan.flags || [];
  const onForm = new Set((plan.questions || []).map((q) => q.var));
  const gone = new Set(flags.filter((f) => isGone(f, onForm)));
  const said = flags.filter((f) => !gone.has(f));
  const losses = said.filter((f) => LOSS_KINDS.has(f.kind) || f.by === 'agent');
  const ported = new Set([...(plan.rules || []).map((r) => r.source), ...(plan.carried || []).map((c) => c.source)]);
  // "Two scripts share this name" (shared) is about their number. It names neither of them.
  const named = new Set(flags.filter((f) => f.script && !f.shared).map((f) => f.script));
  const flagged = new Set(said.flatMap((f) => f.variables || []));
  // What the agent added to a flag about a question that is off the form since goes with the loss.
  const notesOn = (name) => { const notes = [...gone].filter((f) => f.variables.includes(name)).flatMap((f) => f.notes || []); return notes.length ? { notes } : {}; };
  for (const q of (plan.questions || []).filter((x) => x.required && CHOICE_TYPES.has(x.type) && !(x.choices || []).length)) {
    const label = q.label || q.var;
    losses.push({ kind: CANNOT_ANSWER, variables: [q.var], detail: `Nobody could send this form${q.cond ? ' when it asks this question' : ''}: "${label}" must be answered, and its list has no choices on the JSM form: ${whyEmpty(item.variables.find((v) => v.name === q.var))}. This cannot be accepted. Decide something else for it.`, proposal: `Do not require "${label}".` });
  }
  // Said in the agent's or the owner's own words, or already accepted: not said twice.
  const told = new Set(flags.filter(saysDefault).flatMap((f) => f.variables || []));
  const startsOn = new Map((plan.questions || []).map((q) => [q.var, q.defaultValue]));
  for (const v of item.variables.filter((x) => INPUT_TYPES.has(x.type) && serverDefault(x) && !told.has(x.name))) {
    losses.push({ kind: 'server_default', variables: [v.name], detail: `ServiceNow fills in "${v.label || v.name}" when the form opens, with a value it works out on its server (${v.defaultValue.replace(/\s+/g, ' ').slice(0, 120)}). ${onForm.has(v.name) ? (startsOn.get(v.name) ? `On JSM it starts on "${startsOn.get(v.name)}" for everyone.` : 'On JSM it starts empty and the requester answers it.') : 'It is not on the JSM form, so the request does not hold it.'}` });
  }
  for (const t of tablesOf(item)) {
    if (onForm.has(t.name) || flags.some((f) => f.kind === 'always_hidden' && (f.variables || []).includes(t.name))) continue;
    losses.push({ kind: 'always_hidden', variables: [t.name], detail: `The table "${t.title || t.name}" is not on the JSM form, so a requester cannot fill it in.`, ...notesOn(t.name) });
  }
  for (const v of item.variables.filter((x) => INPUT_TYPES.has(x.type))) {
    // An accepted one is in the flags (acceptLoss writes it there), so it is not added twice.
    if (onForm.has(v.name) || flagged.has(v.name)) continue;
    losses.push({ kind: 'always_hidden', variables: [v.name], detail: `${v.name} is not on the JSM form, so the request does not hold it. ServiceNow stored it, so anything that read it later (an approval, a fulfilment step) needs another source.`, ...notesOn(v.name) });
  }
  // Said by the agent or the owner when their words, or the questions they name, are about what the policy reads.
  const spoken = flags.filter((f) => f.by === 'agent' || f.kind === DECIDED || (f.notes || []).length);
  for (const { policy, reads, acts, labelOf } of outOfReach(item, onForm)) {
    const about = (f) => {
      const words = [f.detail, f.proposal, ...(f.notes || []).map((n) => n.detail)].join(' ');
      return reads.some((n) => (f.variables || []).includes(n) || words.includes(n) || words.includes(labelOf.get(n))) || words.includes(policy);
    };
    if (spoken.some(about)) continue;
    const what = list(reads.map((n) => labelOf.get(n)));
    const detail = `In ServiceNow, whether ${list(acts.map((n) => labelOf.get(n)))} ${acts.length === 1 ? 'is' : 'are'} asked or required depends on ${what} (policy "${policy}"). Requesters never see ${reads.length === 1 ? 'that question' : 'those questions'}: ServiceNow fills ${reads.length === 1 ? 'it' : 'them'} in from outside the form, which a JSM form cannot do. The two forms were only compared with ${reads.length === 1 ? 'it' : 'them'} not filled in.`;
    if (flags.some((f) => f.kind === 'policy_condition' && f.detail === detail) || losses.some((f) => f.detail === detail)) continue;
    losses.push({ kind: 'policy_condition', variables: acts, detail, proposal: `Ask ${what} on the JSM form.` });
  }
  // Tick boxes that follow one another are one question to ServiceNow's portal, and several to a JSM form.
  for (const { boxes } of new Set(boxGroups(item).values())) {
    if (boxes.length < 2) continue;
    const must = (plan.questions || []).filter((q) => boxes.includes(q.var) && q.required);
    if (!must.length || !takesAnotherBox(item, plan, boxes, new Set(must.map((q) => q.var))) || flags.some((f) => (f.kind === 'tick_group' || spoken.includes(f)) && must.every((q) => (f.variables || []).includes(q.var)))) continue;
    const labelOf = (n) => item.variables.find((v) => v.name === n)?.label || n;
    losses.push({ kind: 'tick_group', variables: must.map((q) => q.var), detail: `ServiceNow accepts the form once any one of ${list(boxes.map(labelOf))} is ticked. A JSM form can only require one box by itself, so there ${list(must.map((q) => q.label || q.var))} must be ticked even when another one is.`, proposal: `Do not require ${list(must.map((q) => q.label || q.var))}, or ask the ${boxes.length} boxes as one question with several choices.` });
  }
  const byName = new Map(item.variables.map((v) => [v.name, v]));
  const called = (n) => { const v = byName.get(n); return v ? v.label || v.name : item.sets.find((s) => s.name === n)?.title || n; };
  // Named by a flag of the same kind, or in the agent's or the owner's words: not said twice.
  const spokenOf = (kind, name) => flags.some((f) => (f.kind === kind || spoken.includes(f)) && (f.variables || []).includes(name));
  // What the form shows that is not a question: a scanner, a list of search results, a badge picker.
  const widgets = item.variables.filter((x) => !INPUT_TYPES.has(x.type) && !LAYOUT_TYPES.has(x.type) && x.type !== 'mrvs_column' && !spokenOf('unsupported_type', x.name));
  if (widgets.length) {
    const [names, must, many] = [widgets.map((v) => called(v.name)), widgets.filter((v) => v.mandatory).map((v) => called(v.name)), widgets.length > 1];
    losses.push({ kind: 'unsupported_type', variables: widgets.map((v) => v.name), detail: `${list(names)} ${many ? 'are parts' : 'is a part'} of the form that ServiceNow draws with its own code. A JSM form has nothing like ${many ? 'them, so they are' : 'it, so it is'} not on the form${must.length ? `, although ServiceNow requires ${many ? list(must) : 'it'}` : ''}. Twinform cannot run or compare ${many ? 'them' : 'it'}: check by hand what a requester does there.` });
  }
  const { attachment, formats } = item.checkedOnSubmit || {};
  if (attachment && !(plan.questions || []).some((q) => q.type === 'at' && q.required) && !flags.some((f) => f.kind === 'attachment')) {
    losses.push({ kind: 'attachment', variables: [], detail: 'ServiceNow does not accept this request without an attachment. The JSM form does not ask for one.' });
  }
  for (const [name, format] of Object.entries(formats || {})) {
    if (!onForm.has(name) || spokenOf('format_check', name) || (plan.questions || []).some((q) => q.var === name && q.regex)) continue;
    losses.push({ kind: 'format_check', variables: [name], detail: `ServiceNow checks the answer to "${called(name)}" against a format ("${format}"). The JSM form accepts any text there.` });
  }
  // A note, a heading or a widget that comes and goes: the forms are compared on their questions only.
  const notes = new Map();
  for (const p of item.policies) for (const a of p.actions) {
    const v = byName.get(a.variable);
    if (v && termsOf(p.condition).length && a.visible !== 'ignore' && ['label', 'rich_text_label'].includes(v.type)) notes.set(v.name, [...(notes.get(v.name) || []), p.name]);
  }
  const loose = [...notes.keys()].filter((n) => !spokenOf('note_condition', n));
  if (loose.length) {
    const by = [...new Set(loose.flatMap((n) => notes.get(n)))];
    losses.push({ kind: 'note_condition', variables: loose, detail: `ServiceNow shows ${loose.length === 1 ? 'the note' : 'the notes'} ${list(loose.slice(0, 4).map((n) => called(n).replace(/\s+/g, ' ').slice(0, 80)))}${loose.length > 4 ? ` and ${loose.length - 4} more` : ''} only for some answers (${by.length === 1 ? 'policy' : 'policies'} ${list(by)}). Twinform compares questions, not the notes between them: a JSM form shows a note with the question it stands before.` });
  }
  for (const p of neverMet(item, plan)) {
    const key = `policy:${p.name}`;
    if ([...losses, ...flags].some((f) => f.kind === 'policy_condition' && f.detail.includes(`(policy "${p.name}")`)) || spoken.some((f) => [f.detail, f.proposal, ...(f.notes || []).map((n) => n.detail)].join(' ').includes(p.name))) continue;
    if (flags.some((f) => f.kind === 'policy_unseen' && f.script === key)) continue;
    losses.push({ kind: 'policy_unseen', script: key, variables: [], detail: `No answer Twinform tried makes the condition of policy "${p.name}" true, so the two forms were never compared with it in effect. It acts on ${list([...new Set(p.actions.map((a) => called(a.variable)))].slice(0, 5)) || 'nothing but a script'}. Check by hand when it applies.` });
  }
  for (const cs of item.clientScripts.filter((x) => PORTAL.has(String(x.uiType)))) {
    if (named.has(cs.name)) continue;
    // A script whose code ServiceNow hides cannot be carried over, whatever a plan claims.
    if (cs.hidden) losses.push({ kind: 'protected_script', script: cs.name, variables: cs.variable ? [cs.variable] : [], detail: `${cs.type} client script "${cs.name}" belongs to a ServiceNow protected application: its code is hidden, so nobody outside ServiceNow can read or rebuild it.` });
    else if (!ported.has(cs.name)) losses.push({ kind: 'client_script', script: cs.name, variables: cs.variable ? [cs.variable] : [], detail: `${cs.type} client script "${cs.name}" was not carried over.${ASKS_SERVER.test(cs.script || '') ? ' It asks ServiceNow\'s server for data, which a JSM form cannot do.' : ''}` });
  }
  // Names are how a flag or a change says which script it is about. When different scripts share one
  // name, each has to be spoken for: one flag does not settle two.
  const shared = [
    ...item.clientScripts.filter((x) => PORTAL.has(String(x.uiType))).map((x) => ({ name: x.name, code: x.script || '', kind: 'client_script', what: 'client scripts', called: x.name })),
    ...item.policies.filter((x) => x.runScripts && !(emptyPolicyScript(x.scriptTrue) && emptyPolicyScript(x.scriptFalse))).map((x) => ({ name: `policy:${x.name}`, code: `${x.scriptTrue}|${x.scriptFalse}`, kind: 'policy_script', what: 'policies with a script', called: x.name })),
  ];
  for (const name of new Set(shared.map((x) => x.name))) {
    const same = shared.filter((x) => x.name === name);
    const different = new Set(same.map((x) => x.code)).size;
    // One carried over and flagged may be the same one twice, so it counts once.
    const spokenFor = Math.max(flags.filter((f) => f.script === name && !f.shared).length, ported.has(name) ? 1 : 0);
    if (different < 2 || !spokenFor || spokenFor >= different || flags.some((f) => f.script === name && f.shared)) continue;
    losses.push({ kind: same[0].kind, shared: true, script: name, variables: [], detail: `${different} different ${same[0].what} on this form are called "${same[0].called}", and only ${spokenFor} of them ${spokenFor === 1 ? 'is' : 'are'} accounted for above. Check in ServiceNow what the other ${different - spokenFor === 1 ? 'one does' : 'ones do'}.` });
  }
  // Carried over, but the script also does something the stand-in cannot run or compare (asks for a
  // role, waits on a timer, changes a list of options): parity cannot vouch for that part.
  const claimed = item.clientScripts.filter((x) => PORTAL.has(String(x.uiType)) && !x.hidden && ported.has(x.name) && !named.has(x.name));
  const claimedPolicies = item.policies.filter((p) => p.runScripts && !p.scriptsHidden && ported.has(`policy:${p.name}`) && !named.has(`policy:${p.name}`) && !(emptyPolicyScript(p.scriptTrue) && emptyPolicyScript(p.scriptFalse)));
  const idle = neverRan(item, plan, [
    ...claimed.filter((x) => !unseenIn(x.script).length).map((x) => ({ name: x.name, keys: [effectKey(`script:${x.name}`, x.script)] })),
    ...claimedPolicies.filter((p) => !unseenIn(`${p.scriptTrue || ''}\n${p.scriptFalse || ''}`).length).map((p) => ({ name: `policy:${p.name}`, keys: [p.scriptTrue, p.scriptFalse].map((src) => effectKey(`policy-script:${p.name}`, src)) })),
  ]);
  for (const cs of claimed) {
    const unseen = unseenIn(cs.script);
    if (idle.has(cs.name)) losses.push({ kind: 'script_unseen', script: cs.name, variables: cs.variable ? [cs.variable] : [], detail: `${cs.type} client script "${cs.name}" ${IDLE}` });
    if (unseen.length) losses.push({ kind: 'script_unseen', script: cs.name, variables: cs.variable ? [cs.variable] : [], detail: `${cs.type} client script "${cs.name}" was carried over, but it also uses ${unseen.join(', ')}, which Twinform cannot run or compare. Check by hand what that part does.` });
  }
  for (const p of item.policies.filter((x) => x.runScripts && (x.scriptsHidden || !emptyPolicyScript(x.scriptTrue) || !emptyPolicyScript(x.scriptFalse)))) {
    const key = `policy:${p.name}`;
    if (named.has(key)) continue;
    if (p.scriptsHidden) losses.push({ kind: 'protected_script', script: key, variables: [], detail: `Policy "${p.name}" runs scripts ServiceNow hides (a protected application), so they cannot be read or rebuilt.` });
    else if (!ported.has(key)) losses.push({ kind: 'policy_script', script: key, variables: [], detail: `Policy "${p.name}" runs a script that was not carried over.` });
    else {
      const unseen = unseenIn(`${p.scriptTrue || ''}\n${p.scriptFalse || ''}`);
      if (idle.has(key)) losses.push({ kind: 'script_unseen', script: key, variables: [], detail: `The script of policy "${p.name}" ${IDLE}` });
      if (unseen.length) losses.push({ kind: 'script_unseen', script: key, variables: [], detail: `The script of policy "${p.name}" was carried over, but it also uses ${unseen.join(', ')}, which Twinform cannot run or compare. Check by hand what that part does.` });
    }
  }
  return losses;
}

// Everything a flag tells the person who decides: that it was accepted once and why it is open again,
// what differs, and what the agent added to it.
export const wordsOf = (f) => [f.reopened, f.detail, ...(f.notes || []).map((n) => n.detail)].filter(Boolean).join(' ');

// A loss's id, from what it is (kind, script, variables) and what it says (its detail and the agent's
// notes on it): it stays the same while other losses are accepted around it, where a position in the
// open list moves up. A person, or Rovo between two calls, accepts by id the loss they were shown,
// never the one that moved into its place, and never one that says something else now (FNV-1a, 32
// bits, in base 36).
export function flagId(f) {
  const notes = (f.notes || []).map((n) => n.detail);
  return `f${hash(`${f.kind}|${f.script || ''}|${f.detail || ''}|${JSON.stringify(f.variables || [])}${notes.length ? `|${JSON.stringify(notes)}` : ''}`)}`;
}
function hash(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(36);
}

// The two forms a loss was shown on: the JSM one (its questions, conditions and rules), the ServiceNow
// one it is compared with, and whether the loss is open again. The admin page and Rovo accept
// "<flagId>-<this>", so an acceptance given on a page opened before either form changed is refused
// instead of covering a form that person never saw.
export function shownOn(item, plan, f) {
  const s = JSON.stringify([plan.questions || [], plan.conditions || {}, plan.rules || [], f.reopened || '', snowForm(item)]);
  return hash(s);
}
export const shownId = (item, plan, f) => `${flagId(f)}-${shownOn(item, plan, f)}`;
const snowForms = new WeakMap(); // item -> the hash of its ServiceNow form, worked out once
function snowForm(item) {
  if (!snowForms.has(item)) snowForms.set(item, hash(JSON.stringify([item.variables, item.policies, item.clientScripts, item.sets || []])));
  return snowForms.get(item);
}

// A person accepts one open loss, named by its id (flagId) or by its position in the open list
// as lossesOf gives it. The loss is stamped on its flag, or added as a flag when it was computed
// (a script, a removed field). Returns the accepted loss, or null when there is no such open loss, or
// when it is one nobody can accept (canAccept).
export function acceptLossInPlan(item, plan, ref, stamp) {
  const open = lossesOf(item, plan).filter((f) => !f.acceptedBy);
  const target = typeof ref === 'string' ? open.find((f) => flagId(f) === ref) : open[ref];
  if (!target || !canAccept(target)) return null;
  const flags = (plan.flags = plan.flags || []);
  const existing = flags.find((f) => f === target) || flags.find((f) => !f.acceptedBy && flagId(f) === flagId(target));
  if (existing) { existing.acceptedBy = stamp; delete existing.reopened; }
  else flags.push({ ...target, acceptedBy: stamp });
  return target;
}

// What a person accepted, with who and when, for the page to list.
export const acceptedOf = (plan) => (plan.flags || []).filter((f) => f.acceptedBy);

// A person takes back what was accepted: the loss waits again, and says so. Nothing on the form changes.
export function takeBackInPlan(plan, id, at) {
  const f = acceptedOf(plan).find((x) => flagId(x) === id);
  if (!f) return null;
  f.reopened = `Accepted on ${String(f.acceptedBy.at || '').slice(0, 10)}, and taken back on ${at.slice(0, 10)}.`;
  delete f.acceptedBy;
  return f;
}

// What was accepted on a form that has since been made again, and no longer counts on it. Kept with the
// result, so an acceptance never disappears without a word. One that is open again already says so.
export function lapsedFrom(old, plan, why, at) {
  const same = (a, b) => a.kind === b.kind && (a.script || '') === (b.script || '') && JSON.stringify(a.variables || []) === JSON.stringify(b.variables || []);
  const here = (plan.flags || []).filter((f) => f.acceptedBy || f.reopened);
  const now = acceptedOf(old?.plan || {}).filter((f) => !here.some((x) => same(x, f)));
  return [...(old?.lapsed || []), ...now.map((f) => ({ kind: f.kind, script: f.script, variables: f.variables, detail: wordsOf(f), acceptedBy: f.acceptedBy, why, at }))];
}

// One scenario on both forms. A held question (heldBy) that JSM fills in by itself, because it is
// required or starts on an answer, gives ServiceNow the same answer: what depends on it is compared
// with both forms knowing it.
function playBoth(item, published, sc, inputs, held) {
  const jsm = play(createJsmForm(published), item, sc, inputs);
  const values = { ...sc.values };
  for (const name of held) {
    const o = jsm.observed[name];
    if (!Object.hasOwn(values, name) && o?.visible && o.value !== '' && o.value !== 'false') values[name] = o.value;
  }
  return { jsm, snow: playSnow(item, { values }, inputs, held) };
}

// What the JSM form of a plan shows differently from ServiceNow in one scenario, one entry per question
// and per way it differs, with what the JSM form does there. A form that would not submit counts against
// each field that blocked it.
function differencesIn(item, plan) {
  const built = buildFormDesign(plan);
  const published = { design: built.design, map: built.map, rules: plan.rules || [] };
  const inputs = item.variables.filter((v) => INPUT_TYPES.has(v.type));
  const held = heldBy(item, plan);
  return (sc) => {
    const { snow, jsm } = playBoth(item, published, sc, inputs, held);
    const out = compare(item, snow, jsm).flatMap((d) => {
      if (d.var === '(form)') return blockersOf(d).map((name) => ({ name, dim: 'submit', jsm: d.jsm === 'accepted' }));
      const one = { name: d.var, dim: d.dim, jsm: d.jsm };
      // Asked by JSM only: whether it is required and what it starts on are part of what differs there.
      if (d.dim !== 'visible' || !d.jsm) return [one];
      const j = jsm.observed[d.var];
      return [one, { name: d.var, dim: 'mandatory', jsm: j.mandatory }, { name: d.var, dim: 'value_live', jsm: j.value }];
    });
    for (const t of tablesOf(item)) {
      const j = jsm.observed[t.name];
      if (snow.tables[t.name] !== !!j?.visible || j?.mandatory) out.push({ name: t.name, dim: 'table', jsm: `${!!j?.visible} ${!!j?.mandatory}` });
    }
    return out;
  };
}

// The fields that blocked a submit ("blocked: a, b"), or "script".
const blockersOf = (d) => [d.snow, d.jsm].filter((x) => typeof x === 'string' && x.startsWith('blocked: ')).flatMap((x) => x.slice(9).split(', '));

const CHANGED = { visible: 'whether it is asked', mandatory: 'whether it is required', readOnly: 'whether it can be changed', value_live: 'its answer', value_submitted: 'its answer', submit: 'whether the form can be sent', table: 'whether the table is asked', form: 'whether it is on the form', waiting: 'a difference nobody had accepted yet' };

// An acceptance covers what the person was shown, and no more. A flag names its questions, not each
// way they differ, so when the form changes again (an agent run, a decision) the flag would also
// explain a difference that person never saw. Both forms are therefore played over the same scenarios:
// a flag whose questions now differ in a way they did not before is open again, and says so.
// before: { plan, diffs }, the result the acceptances were given on. Returns the flags reopened.
export function reopenChanged(item, plan, before) {
  const accepted = (plan.flags || []).filter((f) => f.acceptedBy);
  if (!accepted.length || !before?.plan) return [];
  const added = new Map(); // question -> the ways it differs now and did not before
  const add = (name, dim) => added.set(name, (added.get(name) || new Set()).add(dim));
  const on = (p) => new Set((p.questions || []).map((q) => q.var));
  const [was, is] = [on(before.plan), on(plan)];
  for (const v of [...item.variables, ...tablesOf(item)]) if (was.has(v.name) !== is.has(v.name)) add(v.name, 'form');
  const [then, now] = [differencesIn(item, before.plan), differencesIn(item, plan)];
  const key = (d) => `${d.name}|${d.dim}|${d.jsm}`;
  const seen = new Set();
  for (const p of [before.plan, plan]) {
    for (const sc of scenariosFor(item, { plan: p }).scenarios) {
      const id = JSON.stringify(sc.values);
      if (seen.has(id)) continue;
      seen.add(id);
      const known = new Set(then(sc).map(key));
      for (const d of now(sc)) if (!known.has(key(d))) add(d.name, d.dim);
    }
  }
  // The same form checked by a newer Twinform can show a difference the older check missed.
  const diffs = parityForItem(item, plan).diffs.filter((d) => d.var !== '(form)');
  const listed = new Set((before.diffs || []).map((d) => `${d.var}|${d.dim}`));
  if (before.diffs && JSON.stringify(before.plan.questions) === JSON.stringify(plan.questions)) {
    for (const d of diffs) if (!listed.has(`${d.var}|${d.dim}`)) add(d.var, d.dim);
  }
  // A difference that still waited for a person, named by a flag nobody had accepted, does not become
  // accepted because that flag is gone and an accepted one names the same question.
  const waited = explainer(lossesOf(item, before.plan).filter((f) => !f.acceptedBy));
  const waits = explainer(lossesOf(item, plan).filter((f) => !f.acceptedBy));
  for (const d of diffs) if (waited(d.var, d.dim) && !waits(d.var, d.dim)) add(d.var, 'waiting');
  const labelOf = new Map([...item.variables.map((v) => [v.name, v.label || v.name]), ...tablesOf(item).map((t) => [t.name, t.title || t.name])]);
  const submits = new Set(item.clientScripts.filter((c) => c.type === 'onSubmit').map((c) => c.name));
  const reopened = accepted.filter((f) => {
    const ways = (f.variables || []).filter((n) => added.has(n)).map((n) => `"${labelOf.get(n) || n}": ${[...new Set([...added.get(n)].map((d) => CHANGED[d]))].join(', ')}`);
    if (submits.has(f.script) && added.has('script')) ways.push('whether the form can be sent');
    if (!ways.length) return false;
    f.reopened = `Accepted on ${String(f.acceptedBy.at || '').slice(0, 10)}, and open again because the form changed since (${ways.join('; ')}).`;
    delete f.acceptedBy;
    return true;
  });
  // One Twinform worked out itself says what is true of the form now, or goes when it no longer is.
  // How a question is asked gives way to its not being asked (and is said again if it comes back).
  return reopened.flatMap((f) => {
    const gone = isGone(f, is);
    if (!gone && !(WORKED_OUT.has(f.kind) && f.by !== 'agent')) return [f];
    const { reopened: why } = f;
    if (gone) delete f.reopened; else plan.flags.splice(plan.flags.indexOf(f), 1);
    return (gone ? f.variables : [null]).flatMap((name) => {
      const now = lossesOf(item, plan).find((l) => (gone ? l.kind === 'always_hidden' && l.variables.includes(name)
        : l.kind === f.kind && (l.script || '') === (f.script || '') && JSON.stringify(l.variables || []) === JSON.stringify(f.variables || [])));
      if (!now) return [];
      if (plan.flags.includes(now)) { if (!now.acceptedBy) now.reopened = now.reopened || why; return [now]; }
      const again = { ...now, reopened: why };
      plan.flags.push(again);
      return [again];
    });
  });
}

// What a person accepted stays accepted on a newly made plan wherever the same difference is still there
// in the same words, and the form did not come to differ in some other way on the same questions.
export function carryAcceptances(item, plan, before) {
  for (const f of (before?.plan?.flags || []).filter((x) => x.acceptedBy)) acceptLossInPlan(item, plan, flagId(f), f.acceptedBy);
  return reopenChanged(item, plan, before);
}

const VALUES = ['value_live', 'value_submitted'];
const EXPLAINS = {
  reference: new Set(VALUES), table_choices: new Set(VALUES), masked: new Set(VALUES),
  requester_default: new Set([...VALUES, 'mandatory']), read_only: new Set(['readOnly']),
  always_hidden: new Set(), policy_condition: new Set(), policy_unseen: new Set(), note_condition: new Set(), attachment: new Set(), format_check: new Set(), unsupported_type: new Set(), tick_group: new Set(['mandatory']), multi_row_set: new Set(), [CANNOT_ANSWER]: new Set(), server_default: new Set(VALUES),
  // "The script on this question was not carried over", in Twinform's own words, can account for the
  // question's answer. It does not say why only one form shows the question or requires it.
  client_script: new Set(VALUES), protected_script: new Set(VALUES), script_unseen: new Set(VALUES),
};

// The ServiceNow side of a scenario does not depend on the JSM form, and one item is checked many
// times (after every change the agent makes), so it is played once. Keyed by the item object, which
// belongs to one invocation: nothing is shared between sites.
const snowSide = new WeakMap();
const MAX_PLAYED = 4000;
function playSnow(item, scenario, inputs, held) {
  let played = snowSide.get(item);
  if (!played) snowSide.set(item, (played = new Map()));
  const key = `${[...held].join()}|${JSON.stringify(scenario.values)}`;
  let r = played.get(key);
  if (!r) {
    const form = createSnowForm(item);
    r = { ...play(form, item, scenario, inputs, held), unproven: form.log.unproven, effects: form.log.effects, met: form.log.met };
    if (played.size < MAX_PLAYED) played.set(key, r);
  }
  return r;
}

// Statuses, from best to worst:
//   same, same_on_submit   parity clean and nothing lost                       -> publishable
//   accepted               every difference and loss accepted by a named person -> publishable
//   same_except_flagged    parity clean, but a loss the scenarios cannot see waits for a person
//   held_for_person        every difference is named in a flag; a person must accept it
//   differs, unproven      a difference nobody has explained
export const PUBLISHABLE = new Set(['same', 'same_on_submit', 'accepted']);

// What each flag explains. One a person or the agent wrote about a difference explains it; one the
// translation wrote about a field's type explains only what that type changes. "Asked as text" does
// not explain that JSM shows the field when ServiceNow hides it.
export function explainer(flags) {
  const covers = (f, name, dim) => (f.variables || []).includes(name) && (f.by === 'agent' || (f.notes || []).length > 0 || !EXPLAINS[f.kind] || EXPLAINS[f.kind].has(dim));
  return (name, dim) => flags.find((f) => f.kind === DECIDED && covers(f, name, dim)) || flags.find((f) => covers(f, name, dim)) || null;
}

export function statusOf(item, plan, counts, diffs, unproven, problems) {
  const all = lossesOf(item, plan);
  const open = all.filter((f) => !f.acceptedBy);
  if (problems && problems.length) return { status: 'differs', losses: open, accepted: all.length - open.length, unexplained: problems.map((p) => p.error) };
  let parity = 'same';
  if (counts.differs) parity = 'differs';
  else if (counts.unproven) parity = 'unproven';
  else if (counts.same_on_submit) parity = 'same_on_submit';
  const accepted = all.length - open.length;
  if (parity === 'same' || parity === 'same_on_submit') {
    return { status: open.length ? 'same_except_flagged' : accepted ? 'accepted' : parity, losses: open, accepted, unexplained: [] };
  }
  const coveredVars = new Set(all.filter(canAccept).flatMap((f) => f.variables || []));
  const covers = explainer(all);
  const coveredScripts = new Set(all.filter((f) => f.script).map((f) => f.script));
  // "The form would not submit" names the fields that blocked it ("blocked: a, b"), or a
  // script. It is explained when a flag covers each of them. A required question with an empty list is
  // named as one nobody can answer: that says why, and the form waits, since nobody can accept it.
  const stuck = new Set(all.filter((f) => f.kind === CANNOT_ANSWER).flatMap((f) => f.variables));
  const onSubmitScripts = item.clientScripts.filter((c) => c.type === 'onSubmit').map((c) => c.name);
  const explained = (d) => {
    if (d.var !== '(form)') return covers(d.var, d.dim);
    const names = d.blockers || blockersOf(d.example || d);
    if (!names.length) return false;
    return names.every((n) => (n === 'script' ? onSubmitScripts.some((s) => coveredScripts.has(s)) : stuck.has(n) || covers(n, 'mandatory') || covers(n, 'visible')));
  };
  const unexplained = [
    ...new Set(diffs.filter((d) => !explained(d)).map((d) => `${d.var} (${d.dim})`)),
    ...unproven.filter((u) => !coveredScripts.has(String(u.in).replace(/^script:/, '').replace(/^policy-script:/, 'policy:')) && !coveredVars.has(u.in)).map((u) => `unproven: ${u.what} in ${u.in}`),
  ];
  if (unexplained.length) return { status: parity, losses: open, accepted, unexplained };
  return { status: open.length ? 'held_for_person' : 'accepted', losses: open, accepted, unexplained };
}

// The same result after a person accepted something on its plan. An acceptance changes neither form, so
// what the scenarios showed stands and only what waits is worked out again. (Publishing plays every
// scenario again whatever is stored.)
export function afterAccepting(item, result) {
  const { status, losses, accepted, unexplained } = statusOf(item, result.plan, result.counts, result.diffs, result.unproven, result.publishProblems);
  return { ...result, status, losses, acceptedLosses: accepted, unexplained, flags: result.plan.flags };
}

export function parityForItem(item, plan, opts = {}) {
  const built = buildFormDesign(plan);
  const published = { design: built.design, map: built.map, rules: plan.rules || [] };
  const { scenarios, vars, method, space } = scenariosFor(item, { ...opts, plan });
  const inputs = item.variables.filter((v) => INPUT_TYPES.has(v.type));
  const held = heldBy(item, plan);
  const labelOf = new Map([...inputs.map((v) => [v.name, v.label]), ...tablesOf(item).map((t) => [t.name, t.title])]);
  const counts = { same: 0, same_on_submit: 0, differs: 0, unproven: 0 };
  const diffIndex = new Map();
  const unprovenWhy = new Map();
  const examples = [];
  // Answers ServiceNow stores for a question it hides, which a JSM form leaves empty. A requester
  // never sees them, so they are reported beside the result and do not change it.
  const hiddenValues = new Map();
  const tables = new Map();
  for (const sc of scenarios) {
    const { snow, jsm } = playBoth(item, published, sc, inputs, held);
    const unproven = snow.unproven.length > 0;
    for (const v of inputs) {
      const kept = snow.submitted.ok && !snow.observed[v.name].visible && norm(snow.submitted.values[v.name], v.type === 'checkbox');
      if (kept && !norm(jsm.submitted.values[v.name], v.type === 'checkbox')) hiddenValues.set(v.name, kept);
    }
    for (const t of tablesOf(item)) {
      const asked = !!jsm.observed[t.name]?.visible;
      if (snow.tables[t.name] === asked) continue;
      const seen = tables.get(t.name) || { var: t.name, label: t.title || t.name, snow: !asked, jsm: asked, scenarios: 0 };
      tables.set(t.name, { ...seen, scenarios: seen.scenarios + 1 });
    }
    for (const u of snow.unproven) {
      const key = `${u.api || u.kind || 'error'}|${u.in || ''}`;
      if (!unprovenWhy.has(key)) unprovenWhy.set(key, { what: u.api || u.kind || 'error', in: u.in || '', detail: u.detail || u.error || '' });
    }
    const diffs = compare(item, snow, jsm);
    const grade = gradeScenario(diffs, unproven);
    counts[grade]++;
    for (const d of diffs) {
      const key = `${d.var}|${d.dim}`;
      if (!diffIndex.has(key)) diffIndex.set(key, { var: d.var, ...(labelOf.get(d.var) ? { label: labelOf.get(d.var) } : {}), dim: d.dim, scenarios: 0, example: { scenario: sc.values, snow: d.snow, jsm: d.jsm } });
      const entry = diffIndex.get(key);
      entry.scenarios++;
      if (d.var === '(form)') entry.blockers = [...new Set([...(entry.blockers || []), ...blockersOf(d)])];
    }
    if (diffs.length && examples.length < 3) examples.push({ scenario: sc.values, grade, diffs: diffs.slice(0, 6) });
  }
  const total = scenarios.length;
  const diffList = [...diffIndex.values()].sort((a, b) => b.scenarios - a.scenarios);
  const unprovenList = [...unprovenWhy.values()];
  const { status, losses, accepted, unexplained } = statusOf(item, plan, counts, diffList, unprovenList, built.problems);
  return {
    item: { sysId: item.sysId, name: item.name },
    by: plan.by,
    status,
    scenarios: total,
    method,
    space,
    triggerVariables: vars,
    counts,
    diffs: diffList,
    unproven: unprovenList,
    unexplained,
    hiddenValues: [...hiddenValues].map(([name, value]) => ({ var: name, value: String(value).slice(0, 80) })),
    tablesShownDifferently: [...tables.values()],
    losses,
    acceptedLosses: accepted,
    examples,
    flags: plan.flags,
    publishProblems: built.problems,
    rules: plan.rules || [],
    questions: plan.questions.length,
    sections: built.map.sections.length,
    conditions: Object.keys(built.design.conditions).length,
  };
}
