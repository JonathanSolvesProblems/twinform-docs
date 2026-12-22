// A stand-in for a ServiceNow catalog form on the Service Portal: variable defaults,
// catalog UI policies, and catalog client scripts run against a g_form stand-in.
//
// It is graded against the live ServiceNow portal (tools/live-snow.js, results/live-snow-sample.json). Every semantic choice
// it makes that the platform documentation does not pin down is listed in ASSUMPTIONS, and
// anything it cannot execute (server calls, DOM access, unknown APIs) is recorded in
// log.unsupported so a result that depends on it is reported as unproven, never as a pass.

import vm from '../../../vm.js';
import { evalQuery, termsOf } from '../snow/query.js';
import { INPUT_TYPES } from '../snow/catalog.js';
import { REQUESTER } from '../rules/engine.js';
// "The person filling the form", the most common default in a ServiceNow catalog. A Requested For
// variable with no default starts on that person too (A12).
export const isRequesterDefault = (v) => (v.type === 'requested_for' && !v.defaultValue)
  || /^javascript:\s*gs\.getUserID\(\)\s*;?\s*$/i.test(v.defaultValue || '');
// Whether the portal requires the variable when the form loads: its Mandatory box, and always for
// a Requested For variable (A12).
export const mandatoryOnPortal = (v) => !!v.mandatory || v.type === 'requested_for';
// A checkbox default written "True" or "FALSE" is the value "true" or "false" on the portal (seen on
// Developer Laptop (Mac)).
export const checkboxDefault = (v) => (v.type === 'checkbox' && /^(true|false)$/i.test(v.defaultValue || '') ? v.defaultValue.toLowerCase() : v.defaultValue);


export const ASSUMPTIONS = {
  A1: 'g_form.setDisplay(false) on a mandatory variable with no value does nothing (the platform keeps it visible).',
  A2: 'g_form.setReadOnly(true) on a mandatory variable with no value does nothing. (A1 and A2 hold for an unticked box when it opens an unlabelled group of boxes, as one on its own does; the portal does hide or lock the others.)',
  A3: 'A UI policy action with "Clear the variable value" clears the value when the policy condition is true.',
  A4: 'Form load order: defaults, onLoad client scripts, onChange client scripts with isLoading=true, then UI policies marked On load, in order.',
  A5: 'On a change: onChange client scripts for that variable run first, then the UI policies whose condition names it, in order.',
  A6: 'g_form.setValue fires the target variable\'s onChange scripts and UI policies when the value changes.',
  A7: 'A select box without "Include none" and a multiple choice without "Do not select first" start on their first choice; a Yes/No without "Include none" starts on Yes.',
  A8: 'UI policy scripts and client scripts run on the portal when their UI type is Mobile / Service Portal or All.',
  A9: 'An "Execute if false" policy script runs only when "Reverse if false" is set.',
  A10: 'A script ServiceNow hides (protected application record, code returned empty) is not run: every scenario in which it would run is unproven.',
  A11: 'A default of gs.getUserID() is the person filling the form; both sides are compared on the same symbol for that person.',
  A12: 'A Requested For variable with no default starts on the person filling the form (ServiceNow documents this), and the portal requires it whatever its Mandatory box says (not documented; seen on the live portal on Miro, Apple USB-C charge cable and Create/Update Plant, tools/live-snow.js).',
  A13: 'g_form.setMandatory(true) on a hidden variable with no value shows it, and it stays shown until something hides it again; one with a value stays hidden. A UI policy action that makes a variable mandatory and hidden at once therefore leaves an empty one shown (seen on the live portal on Manage Knowledge Ownership Group).',
  A14: 'Choices with the same order number are listed by value, ignoring case (src/core/snow/catalog.js), so a select box without "Include none" starts on the first of them by value (seen on the live portal on Loaner Laptop, Request for Backup, Install Software, Create a Standalone Schema).',
  A15: 'A checkbox default written "True" or "FALSE" is the value "true" or "false" (seen on the live portal on Developer Laptop (Mac)).',
  A16: 'A requester cannot empty a select box or Yes/No without "Include none", nor a multiple choice that starts on a choice; scenarios do not offer that answer and the stand-in refuses it (seen on the live portal on Submit Tissue Request).',
  A17: 'g_form.setMandatory(true) on a read-only variable with no value makes it editable, so the requester can answer it, and it stays so (seen on the live portal on Software Purchase, Vendor Account and Create/Update Plant).',
  A18: 'An unticked box is no answer. Tick boxes that follow one another are one group, and when one of them is mandatory the portal asks for any one of the group to be ticked before it sends the form (seen on the live portal on 12 items with tick boxes, tools/live-boxes.js).',
  A19: 'g_form.setMandatory on a section (a container or a one-to-one variable set) does the same to every question inside it, and one of them can still be set by itself afterwards (A19 to A21: seen on the live portal on 17 sections of 12 items, tools/live-sections.js).',
  A20: 'g_form.setReadOnly(true) on a section locks every question inside it, except a mandatory one with no answer (A2); setReadOnly(false) unlocks them all, and does nothing on a section that was not locked.',
  A21: 'A section is not hidden while a question inside it is mandatory with no answer, and one that becomes so shows its section again.',
};

const PORTAL_UI_TYPES = new Set(['1', '10']);

// The time limit is there for a script that never ends, and it is measured on the clock: a short one
// would call a harmless script unproven on a busy machine, so the same catalog could read
// differently twice. A script that does run out is not started again for that item.
const SCRIPT_MS = 5000;
const endlessScripts = new WeakMap(); // item -> Map(script label -> the error)

function initialValue(v, log) {
  if (isRequesterDefault(v)) return REQUESTER;
  if (v.defaultValue) {
    if (/^javascript:/i.test(v.defaultValue)) {
      log.unproven.push({ kind: 'dynamic_default', api: 'default value', in: v.name, detail: v.defaultValue.slice(0, 120) });
      return '';
    }
    return checkboxDefault(v);
  }
  if (v.type === 'checkbox') return 'false';
  if (v.type === 'yes_no') return v.includeNone ? '' : 'Yes';
  if ((v.type === 'select' && !v.includeNone) || (v.type === 'multiple_choice' && !v.doNotSelectFirst)) {
    return v.choices.length ? v.choices[0].value : '';
  }
  return '';
}

export function choicesOf(v) {
  if (v.type === 'yes_no') return [{ value: 'Yes', label: 'Yes' }, { value: 'No', label: 'No' }];
  if (v.type === 'checkbox') return [{ value: 'true', label: 'checked' }, { value: 'false', label: 'unchecked' }];
  if (v.type === 'numeric_scale') {
    const out = [];
    for (let i = v.scaleMin; i <= v.scaleMax && out.length < 20; i++) out.push({ value: String(i), label: String(i) });
    return out;
  }
  return v.choices.map((c) => ({ value: c.value, label: c.label }));
}

// The groups the portal puts tick boxes in: the ones that follow one another, with the label before them if
// there is one. By box name; each group is { boxes, labelled }. (A18)
export function boxGroups(item) {
  const groups = new Map();
  let open = null;
  let set = null;
  let before = '';
  for (const v of item.variables) {
    if (v.type !== 'checkbox') open = null;
    else {
      if (!open || set !== v.variableSet) open = { boxes: [], labelled: before === 'label' && set === v.variableSet };
      open.boxes.push(v.name);
      groups.set(v.name, open);
    }
    set = v.variableSet;
    before = v.type;
  }
  return groups;
}

// What each variable stands in: its enclosing containers, and its variable set as a container of its own.
export function sectionsAround(item) {
  const setById = new Map(item.sets.map((s) => [s.sysId, s]));
  const around = new Map();
  const stack = [];
  for (const v of item.variables) {
    if (v.type === 'container_end') { stack.pop(); continue; }
    const own = setById.get(v.variableSet)?.name;
    around.set(v.name, own ? [...stack, own] : [...stack]);
    if (v.type === 'container_start') stack.push(v.name);
  }
  return around;
}

// Runs once inside each form's context and builds, there, every global a catalog script can
// see. `call` is the only way out; it stays in this closure, where no script can name it.
// Arguments cross as JSON of plain values: undefined {u}, a number {n} (as text, so NaN
// survives), another plain value {v}, a function {f} or an object {o} with the text String()
// gives it (an inert stub gives '', as ServiceNow scripts expect of a missing value).
const INSTALL = `(function (call) {
  'use strict';
  var G = globalThis, parse = JSON.parse, stringify = JSON.stringify, toPrim = Symbol.toPrimitive;
  function text(a) { try { return String(a); } catch (e) { return ''; } }
  function enc(args) {
    var out = [];
    for (var i = 0; i < args.length; i++) {
      var a = args[i], t = typeof a;
      if (a === undefined) out.push({ u: 1 });
      else if (t === 'number') out.push({ n: String(a) });
      else if (a === null || t === 'string' || t === 'boolean') out.push({ v: a });
      else if (t === 'function') out.push({ f: text(a) });
      else out.push({ o: text(a) });
    }
    return stringify(out);
  }
  function dec(s) {
    var x = parse(s);
    if ('e' in x) throw new Error(x.e);
    return 'u' in x ? undefined : 'n' in x ? Number(x.n) : x.v;
  }
  function describe(args) {
    var parts = [], fn = false;
    for (var i = 0; i < args.length; i++) {
      var t = typeof args[i];
      parts.push(t === 'string' ? args[i] : t);
      if (t === 'function') fn = true;
    }
    return { detail: parts.join(', ').slice(0, 120), fn: fn };
  }
  function inert(api) {
    var proxy;
    var fn = function () { var d = describe(arguments); call('call', api, d.detail, d.fn); return proxy; };
    proxy = new Proxy(fn, {
      get: function (t, prop) { return prop === toPrim ? function () { return ''; } : prop === 'then' ? undefined : inert(api + '.' + String(prop)); },
      construct: function (t, args) { call('new', 'new ' + api, describe(args).detail); return proxy; },
    });
    return proxy;
  }
  G.g_form = new Proxy({}, {
    get: function (t, prop) {
      if (typeof prop === 'symbol') return undefined;
      return function () { return dec(call('g_form', prop, enc(arguments))); };
    },
  });
  G.g_user = inert('g_user');
  G.g_scratchpad = {};
  G.g_service_catalog = inert('g_service_catalog');
  G.GlideAjax = inert('GlideAjax');
  G.GlideRecord = inert('GlideRecord');
  G.GlideDateTime = inert('GlideDateTime');
  G.spModal = inert('spModal');
  G.top = inert('top'); G.window = inert('window'); G.document = inert('document');
  G.jQuery = inert('jQuery'); G.$ = inert('$'); G.$j = inert('$j');
  G.alert = inert('alert'); G.confirm = inert('confirm');
  G.getMessage = function (m) { return String(m); };
  G.setTimeout = function () { call('timer'); return 0; };
  var none = function () {};
  G.console = { log: none, info: none, warn: none, error: none, debug: none };
})`;

// One script in log.effects: its label and its code, since two scripts of a form can share a name.
export const effectKey = (label, src) => `${label}\u0000${src}`;

export function createSnowForm(item) {
  // unsupported: everything the stand-in could not run (informational).
  // unproven: the subset that may have changed what the form shows or holds, which makes a
  // scenario's ServiceNow side uncertain: a write after an unsupported read in the same
  // script, a callback that never ran, a dynamic default, an unreadable condition.
  // platform: a platform rule learnt from the live portal that changed the form (A13), so an
  // engine change can tell which items it touches (src/core/version.js).
  // met: the policies whose condition came true, so one no scenario ever switched on can be told.
  // effects: every script that changed something here, or stopped the submit (effectKey), so a script
  // no scenario ever exercised can be told from one the comparison covers.
  const log = { unsupported: [], unproven: [], errors: [], messages: [], platform: [], effects: new Set(), met: new Set() };
  const vars = new Map(item.variables.map((v) => [v.name, v]));
  const setByName = new Map(item.sets.map((s) => [s.name, s]));
  const state = new Map();

  const ancestors = sectionsAround(item);
  // The questions inside each section. A name a question has too is that question's.
  const inside = new Map();
  for (const v of item.variables.filter((x) => INPUT_TYPES.has(x.type))) {
    for (const a of ancestors.get(v.name)) if (!INPUT_TYPES.has(vars.get(a)?.type)) inside.set(a, [...(inside.get(a) || []), v.name]);
  }

  const resolve = (field) => {
    if (field == null) return null;
    let f = String(field);
    if (f.startsWith('variables.')) f = f.slice(10);
    if (f.startsWith('IO:')) {
      const v = item.variables.find((x) => x.sysId === f.slice(3));
      return v ? v.name : null;
    }
    if (vars.has(f) || setByName.has(f)) return f;
    return null;
  };

  const st = (name) => state.get(name);
  const boxes = boxGroups(item);
  const isBox = (name) => boxes.has(name);
  const ticked = (name) => st(name)?.value === 'true';
  // No answer yet: nothing in the question, or a box left unticked (A18).
  const noAnswer = (name) => (isBox(name) ? !ticked(name) : st(name).value === '');
  // Whether the portal refuses to hide or lock it while it is mandatory with no answer (A1, A2).
  const held = (name) => vars.has(name) && noAnswer(name) && (!isBox(name) || (!boxes.get(name).labelled && boxes.get(name).boxes[0] === name));
  const isEffectivelyVisible = (name) => {
    const s = st(name);
    if (!s || !s.visible) return false;
    return (ancestors.get(name) || []).every((a) => !st(a) || st(a).visible);
  };

  // ---- g_form stand-in -------------------------------------------------------------
  let depth = 0;
  let current = null; // the script or policy currently running, for the log
  const frames = []; // one per running script: { label, sawUnsupported }
  const unsupported = (api, detail = '') => {
    log.unsupported.push({ kind: 'api', api, detail, in: current });
    if (frames.length) frames[frames.length - 1].sawUnsupported = true;
  };
  const acted = () => { if (frames.length) log.effects.add(frames[frames.length - 1].key); };
  const wrote = (name, what) => {
    if (frames.some((f) => f.sawUnsupported)) {
      log.unproven.push({ kind: 'tainted_write', api: what, detail: `${name} written after a call the stand-in cannot run`, in: current });
    }
  };

  function setValue(name, value, fromUser = false) {
    const s = st(name);
    if (!s) return;
    const nv = value == null ? '' : String(value);
    wrote(name, 'setValue');
    const old = s.value;
    s.value = nv;
    if (old !== nv) { acted(); change(name, old, nv, fromUser); }
  }

  function setDisplay(name, show) {
    const s = st(name);
    if (!s) return;
    wrote(name, 'setDisplay');
    if (!show && s.mandatory && held(name)) return; // A1
    if (!show && (inside.get(name) || []).some((n) => st(n).mandatory && noAnswer(n))) { // A21
      log.platform.push({ rule: 'A21', in: name });
      return;
    }
    if (s.visible !== !!show) acted();
    s.visible = !!show;
  }

  function setMandatory(name, m) {
    const s = st(name);
    wrote(name, 'setMandatory');
    if (!s) return;
    if (s.mandatory !== !!m) acted();
    s.mandatory = !!m;
    if (inside.has(name)) { // A19
      for (const n of inside.get(name)) {
        if (st(n).mandatory !== !!m) log.platform.push({ rule: 'A19', in: n });
        setMandatory(n, m);
      }
      return;
    }
    if (!m || !vars.has(name) || !noAnswer(name)) return;
    if (!s.visible) { // A13
      s.visible = true;
      log.platform.push({ rule: 'A13', in: name });
    }
    for (const a of ancestors.get(name) || []) { // A21
      if (!st(a) || st(a).visible) continue;
      st(a).visible = true;
      log.platform.push({ rule: 'A21', in: a });
    }
    if (s.readOnly) { // A17
      s.readOnly = false;
      log.platform.push({ rule: 'A17', in: name });
    }
  }

  function setReadOnly(name, ro) {
    const s = st(name);
    if (!s) return;
    wrote(name, 'setReadOnly');
    if (ro && !inside.has(name) && s.mandatory && held(name)) return; // A2
    if (inside.has(name) && (ro || s.readOnly)) { // A20
      for (const n of inside.get(name)) {
        const was = st(n).readOnly;
        setReadOnly(n, ro);
        if (st(n).readOnly !== was) log.platform.push({ rule: 'A20', in: n });
      }
    }
    if (s.readOnly !== !!ro) acted();
    s.readOnly = !!ro;
  }

  const gForm = {
    getValue: (f) => { const n = resolve(f); return n && st(n) ? st(n).value : ''; },
    setValue: (f, val) => { const n = resolve(f); if (n) setValue(n, val); else unsupported('g_form.setValue', `unknown field ${f}`); },
    clearValue: (f) => { const n = resolve(f); if (n) setValue(n, ''); },
    getBooleanValue: (f) => { const n = resolve(f); const x = n && st(n) ? st(n).value : ''; return x === 'true' || x === 'Yes'; },
    getIntValue: (f) => { const n = resolve(f); return parseInt(n && st(n) ? st(n).value : '', 10) || 0; },
    getDecimalValue: (f) => { const n = resolve(f); return parseFloat(n && st(n) ? st(n).value : '') || 0; },
    getDisplayValue: (f) => {
      const n = resolve(f);
      if (!n || !st(n)) return '';
      const v = vars.get(n);
      const c = v && choicesOf(v).find((x) => x.value === st(n).value);
      return c ? c.label : st(n).value;
    },
    setDisplay: (f, show) => { const n = resolve(f); if (n) setDisplay(n, show); },
    setVisible: (f, show) => { const n = resolve(f); if (n) setDisplay(n, show); },
    isVisible: (f) => { const n = resolve(f); return n ? isEffectivelyVisible(n) : false; },
    setMandatory: (f, m) => { const n = resolve(f); if (n) setMandatory(n, m); },
    isMandatory: (f) => { const n = resolve(f); return !!(n && st(n) && st(n).mandatory); },
    setReadOnly: (f, ro) => { const n = resolve(f); if (n) setReadOnly(n, ro); },
    setReadonly: (f, ro) => { const n = resolve(f); if (n) setReadOnly(n, ro); },
    setDisabled: (f, ro) => { const n = resolve(f); if (n) setReadOnly(n, ro); },
    isReadOnly: (f) => { const n = resolve(f); return !!(n && st(n) && st(n).readOnly); },
    addOption: (f, value, label, index) => {
      const n = resolve(f);
      if (!n || !st(n)) return;
      const opts = st(n).options;
      if (opts.some((o) => o.value === String(value))) return;
      const o = { value: String(value), label: label == null ? String(value) : String(label) };
      if (index == null || index >= opts.length) opts.push(o); else opts.splice(index, 0, o);
    },
    removeOption: (f, value) => {
      const n = resolve(f);
      if (!n || !st(n)) return;
      st(n).options = st(n).options.filter((o) => o.value !== String(value));
      if (st(n).value === String(value)) setValue(n, st(n).options[0]?.value ?? '');
    },
    clearOptions: (f) => { const n = resolve(f); if (n && st(n)) st(n).options = []; },
    getLabelOf: (f) => { const n = resolve(f); return n && st(n) ? st(n).label : ''; },
    setLabelOf: (f, label) => { const n = resolve(f); if (n && st(n)) st(n).label = String(label); },
    showFieldMsg: (f, msg, type) => log.messages.push({ field: resolve(f), msg: String(msg), type: type || 'info' }),
    hideFieldMsg: () => {},
    hideAllFieldMsgs: () => {},
    addInfoMessage: (msg) => log.messages.push({ msg: String(msg), type: 'info' }),
    addErrorMessage: (msg) => log.messages.push({ msg: String(msg), type: 'error' }),
    clearMessages: () => {},
    hasField: (f) => resolve(f) != null,
    getFieldNames: () => [...vars.keys()],
    getTableName: () => item.table,
    getSysId: () => '-1',
    getUniqueValue: () => '-1',
    isNewRecord: () => true,
    flash: () => {},
    submit: () => unsupported('g_form.submit'),
    getReference: (f) => unsupported('g_form.getReference', String(f)),
    getControl: (f) => { unsupported('g_form.getControl', String(f)); return null; },
    getElement: (f) => { unsupported('g_form.getElement', String(f)); return null; },
  };
  // The scripts are ServiceNow's, written by whoever can edit the catalog, so they are run as
  // untrusted code. node:vm is not a security boundary when the script can reach an object made
  // outside it: any such object's constructor chain leads to this process's Function, and from
  // there to `process`. So no object of this side ever enters the context. The context's global
  // has no prototype, g_form and the stubs are built inside the context (INSTALL below), and they
  // reach this side through one function, `bridge`, that only takes and returns strings,
  // numbers and booleans, and never throws into the context. Known limit: a promise callback
  // runs after the script, outside the time limit (Node's microtaskMode 'afterEvaluate' would
  // bring it inside, but a timeout there aborts the process when async hooks are on), so a script
  // that loops forever in one holds the invocation until Forge stops it. None of the 305 scripts
  // of ServiceNow's demo catalog uses a promise, async or await.
  const decodeArg = (x) => ('u' in x ? undefined : 'v' in x ? x.v : 'n' in x ? Number(x.n)
    : 'f' in x ? Object.assign(function stub() {}, { toString: () => x.f }) : { toString: () => x.o });
  const encodeResult = (r) => JSON.stringify(r === undefined ? { u: 1 } : typeof r === 'number' ? { n: String(r) } : { v: r });
  function bridge(kind, api, a, b) {
    try {
      if (kind === 'g_form') {
        const method = String(api);
        if (!Object.hasOwn(gForm, method)) return encodeResult(unsupported(`g_form.${method}`));
        return encodeResult(gForm[method](...JSON.parse(a).map(decodeArg)));
      }
      // Anything that reaches the server or the page is recorded, and returns an inert stub.
      if (kind === 'call' || kind === 'new') {
        unsupported(String(api), String(a));
        if (kind === 'call' && b === true) {
          log.unproven.push({ kind: 'callback_skipped', api: String(api), detail: 'a callback passed here never runs in the stand-in', in: current });
        }
        return undefined;
      }
      if (kind === 'timer') { unsupported('setTimeout'); return 0; }
      return undefined;
    } catch (e) {
      return JSON.stringify({ e: String(e && e.message ? e.message : e) });
    }
  }

  const sandbox = Object.create(null);
  sandbox.__a = '[]';
  // eval and new Function are off inside, and a script that uses import() is not run (runScript):
  // a rejected import hands the script an error made on this side, and with it this side's Function.
  const ctx = vm.createContext(sandbox, { codeGeneration: { strings: false, wasm: false } });
  vm.runInContext(INSTALL, ctx)(bridge); // our own code: no time limit to trip on a busy machine
  const compiled = new Map();

  function runScript(src, fnName, args, label) {
    if (!src || !src.trim()) return undefined;
    if (/\bimport\b\s*(?:\(|\.|\/[*/])/.test(src)) {
      log.unproven.push({ kind: 'script_error', api: label, detail: 'the script uses import(), which the stand-in does not run', in: label });
      return undefined;
    }
    const key = `${fnName}\u0000${src}`;
    let script = compiled.get(key);
    if (!script) {
      try {
        // The inner function is the script exactly as before; the outer one turns whatever it
        // throws or returns into a string or false inside the context, so no object of the
        // script's reaches this side (where a getter could run outside the time limit).
        script = new vm.Script(`(function(){try{var __r=(function(){\n${src}\n;if (typeof ${fnName} !== 'function') return '__nofn__';\nreturn ${fnName}.apply(null, JSON.parse(__a));\n})();return __r==='__nofn__'?__r:__r===false?false:undefined;}catch(__e){var __m;try{__m=String(__e&&__e.message?__e.message:__e);}catch(__x){__m='error';}return '__err__'+__m;}})()`);
      } catch (e) {
        log.errors.push({ in: label, error: `syntax: ${e.message}` });
        compiled.set(key, null);
        return undefined;
      }
      compiled.set(key, script);
    }
    if (!script) return undefined;
    const endless = endlessScripts.get(item);
    if (endless?.has(label)) {
      log.unproven.push({ kind: 'script_error', api: label, detail: endless.get(label), in: label });
      return undefined;
    }
    const prev = current;
    current = label;
    frames.push({ label, key: effectKey(label, src), sawUnsupported: false });
    sandbox.__a = JSON.stringify(args);
    try {
      const r = script.runInContext(ctx, { timeout: SCRIPT_MS });
      if (typeof r === 'string' && r.startsWith('__err__')) throw { scriptMessage: r.slice(7) };
      return r === '__nofn__' ? undefined : r;
    } catch (e) {
      const msg = e && typeof e.scriptMessage === 'string' ? e.scriptMessage : String(e && e.message ? e.message : e);
      if (e?.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') endlessScripts.set(item, (endlessScripts.get(item) || new Map()).set(label, msg.slice(0, 200)));
      log.errors.push({ in: label, error: msg.slice(0, 200) });
      log.unproven.push({ kind: 'script_error', api: label, detail: msg.slice(0, 200), in: label });
      return undefined;
    } finally {
      frames.pop();
      current = prev;
    }
  }

  // A10: ServiceNow hides the code of records in its own protected applications, and the
  // Table API returns their script empty. Such a script is not one that does nothing: every
  // scenario in which it would run is unproven, with the reason.
  function runHidden(label) {
    log.unproven.push({ kind: 'protected_script', api: 'protected script', in: label, detail: 'ServiceNow hides this script\'s code (a protected application record), so the stand-in cannot run it.' });
  }
  const runCs = (cs, fnName, args) => (cs.hidden ? runHidden(`script:${cs.name}`) : runScript(cs.script, fnName, args, `script:${cs.name}`));

  // ---- UI policies ------------------------------------------------------------------
  const onPortal = (x) => PORTAL_UI_TYPES.has(String(x.uiType));
  const policiesByVar = new Map();
  for (const p of item.policies) {
    for (const t of termsOf(p.condition)) {
      const n = t.variable;
      if (!policiesByVar.has(n)) policiesByVar.set(n, []);
      if (!policiesByVar.get(n).includes(p)) policiesByVar.get(n).push(p);
    }
  }

  function condValue(term) {
    const n = resolve(term.variable) || resolve(term.field);
    return n && st(n) ? st(n).value : '';
  }

  function applyPolicy(p) {
    const { result, unsupported: bad } = evalQuery(p.condition, (field) => {
      const term = termsOf(p.condition).find((t) => t.field === field);
      return term ? condValue(term) : '';
    });
    if (bad.length) log.unproven.push({ kind: 'condition', api: 'condition', in: `policy:${p.name}`, detail: bad.map((t) => t.raw).join(' ^ ') });
    if (result) log.met.add(p);
    if (!result && !p.reverseIfFalse) return;
    const flip = (x) => (x === 'ignore' ? null : result ? x === 'true' : x !== 'true');
    for (const a of p.actions) {
      const n = resolve(a.variable);
      if (!n) continue;
      const vis = flip(a.visible);
      const man = flip(a.mandatory);
      const ro = flip(a.readOnly);
      if (vis === false) {
        if (man !== null) setMandatory(n, man);
        if (result && a.cleared) setValue(n, ''); // A3
        setDisplay(n, false);
      } else {
        if (vis === true) setDisplay(n, true);
        if (man !== null) setMandatory(n, man);
        if (result && a.cleared) setValue(n, ''); // A3
      }
      if (ro !== null) setReadOnly(n, ro);
    }
    if (p.runScripts && onPortal(p) && p.scriptsHidden) {
      if (result || p.reverseIfFalse) runHidden(`policy-script:${p.name}`);
    } else if (p.runScripts && onPortal(p)) {
      if (result) runScript(p.scriptTrue, 'onCondition', [], `policy-script:${p.name}`);
      else if (p.reverseIfFalse) runScript(p.scriptFalse, 'onCondition', [], `policy-script:${p.name}`); // A9
    }
  }

  // ---- events -------------------------------------------------------------------------
  const scripts = item.clientScripts.filter(onPortal);
  const onChangeBy = new Map();
  for (const cs of scripts.filter((s) => s.type === 'onChange')) {
    if (!onChangeBy.has(cs.variable)) onChangeBy.set(cs.variable, []);
    onChangeBy.get(cs.variable).push(cs);
  }

  function change(name, oldV, newV) {
    if (depth > 12) {
      log.errors.push({ in: name, error: 'change loop deeper than 12' });
      return;
    }
    depth++;
    try {
      for (const cs of onChangeBy.get(name) || []) runCs(cs, 'onChange', [null, oldV, newV, false, false]); // A5, A6
      for (const p of policiesByVar.get(name) || []) applyPolicy(p);
    } finally {
      depth--;
    }
  }

  function load() {
    for (const s of item.sets) state.set(s.name, { value: '', visible: true, mandatory: false, readOnly: false, label: s.title, options: [] });
    for (const v of item.variables) {
      state.set(v.name, {
        value: initialValue(v, log),
        visible: !v.hidden,
        mandatory: mandatoryOnPortal(v),
        readOnly: v.readOnly,
        label: v.label,
        options: choicesOf(v).map((c) => ({ ...c })),
      });
    }
    // A4
    depth++;
    for (const cs of scripts.filter((s) => s.type === 'onLoad')) runCs(cs, 'onLoad', []);
    for (const cs of scripts.filter((s) => s.type === 'onChange')) {
      const n = cs.variable;
      // On load an onChange script runs with isLoading true. Most return at once, but a
      // hidden one cannot be checked for that, so it makes every scenario unproven.
      runCs(cs, 'onChange', [null, '', st(n) ? st(n).value : '', true, false]);
    }
    depth--;
    for (const p of item.policies.filter((x) => x.onLoad)) applyPolicy(p);
  }

  // A requester can only answer a variable that is on screen and editable.
  function fill(name, value) {
    const s = st(name);
    if (!s || !isEffectivelyVisible(name) || s.readOnly) return false;
    const v = vars.get(name);
    if (v && ['select', 'multiple_choice', 'yes_no', 'numeric_scale'].includes(v.type) && value !== '' &&
        !s.options.some((o) => o.value === String(value))) return false;
    // Empty is a requester's answer only where the list offers "-- None --" (or it is empty already).
    if (v && ['select', 'lookup_select', 'multiple_choice', 'yes_no'].includes(v.type) && value === '' && s.value !== '' &&
        !v.includeNone && !s.options.some((o) => o.value === '')) return false;
    setValue(name, value, true);
    return true;
  }

  // The value ServiceNow would have filled in by itself (from the page link, a lookup) in a question the
  // requester never sees: set as a script sets it, so what depends on it reacts.
  function hold(name, value) {
    if (!st(name)) return false;
    setValue(name, value);
    return true;
  }

  function observe() {
    const out = {};
    for (const v of item.variables) {
      if (!INPUT_TYPES.has(v.type)) continue;
      const s = st(v.name);
      const visible = isEffectivelyVisible(v.name);
      out[v.name] = { visible, mandatory: visible && s.mandatory, readOnly: s.readOnly, value: s.value };
    }
    return out;
  }

  function submit() {
    const obs = observe();
    // A18: one ticked box answers for its group.
    const missing = Object.entries(obs).filter(([n, o]) => o.mandatory && (isBox(n) ? !boxes.get(n).boxes.some(ticked) : o.value === '')).map(([n]) => n);
    let blocked = false;
    for (const cs of scripts.filter((s) => s.type === 'onSubmit')) {
      if (runCs(cs, 'onSubmit', []) === false) { blocked = true; log.effects.add(effectKey(`script:${cs.name}`, cs.script)); }
    }
    return { ok: !missing.length && !blocked, missing, blockedByScript: blocked, values: Object.fromEntries(Object.entries(observe()).map(([n, o]) => [n, o.value])) };
  }

  load();
  return { item, log, fill, hold, observe, submit, isVisible: isEffectivelyVisible, state };
}
