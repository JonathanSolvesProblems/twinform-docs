// Build the catalog model (items, variables, choices, UI policies, client scripts)
// from normalised ServiceNow records. See records.js for the record shape.

import { parseQuery, termsOf } from './query.js';

export const VAR_TYPES = {
  1: 'yes_no', 2: 'multi_line', 3: 'multiple_choice', 4: 'numeric_scale', 5: 'select',
  6: 'single_line', 7: 'checkbox', 8: 'reference', 9: 'date', 10: 'date_time', 11: 'label',
  12: 'break', 14: 'macro', 15: 'ui_page', 16: 'wide_single_line', 17: 'macro_with_label',
  18: 'lookup_select', 19: 'container_start', 20: 'container_end', 21: 'list_collector',
  22: 'lookup_multiple_choice', 23: 'html', 24: 'container_split', 25: 'masked', 26: 'email',
  27: 'url', 28: 'ip_address', 29: 'duration', 31: 'requested_for', 32: 'rich_text_label',
  33: 'attachment',
};

// Types a requester fills in. Layout types (label, containers, macros) are not answers.
export const INPUT_TYPES = new Set([
  'yes_no', 'multi_line', 'multiple_choice', 'numeric_scale', 'select', 'single_line', 'checkbox',
  'reference', 'date', 'date_time', 'wide_single_line', 'lookup_select', 'list_collector',
  'lookup_multiple_choice', 'html', 'masked', 'email', 'url', 'ip_address', 'duration',
  'requested_for', 'attachment',
]);

export const LAYOUT_TYPES = new Set(['label', 'break', 'container_start', 'container_end', 'container_split', 'rich_text_label']);

// sc_cat_item and the tables that extend it. An instance's Table API returns the extensions
// under sc_cat_item; an exported application keeps each record under its own table, so the
// extensions are listed here (sn_cmp_bp_cat_item: Cloud Management blueprint items).
const ITEM_TABLES = new Set(['sc_cat_item', 'sc_cat_item_producer', 'sc_cat_item_guide', 'sc_cat_item_content', 'sc_cat_item_wizard', 'sn_cmp_bp_cat_item']);
const bool = (s) => s === 'true' || s === '1';
const ord = (s) => (s === '' || s == null ? 0 : Number(s) || 0);

// A price as the instance displays it ("$100.00"; a negative one is "($4.00)" there). An export
// carries the number only, with no currency, so it is written as a number. Zero is no price.
function money(value, display) {
  const n = Number(value);
  if (value === '' || value == null || !Number.isFinite(n) || n === 0) return null;
  const text = display
    ? display.replace(/^\((.*)\)$/, '$1').replace(/^-\s*/, '')
    : Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return { amount: n, text };
}

// What ServiceNow does once the request is submitted, by name: the flow or workflow it starts, the
// group that fulfils it, the delivery time it promises, and for a record producer the table it
// files into. Twinform does not rebuild these, so it names them. Kept off the variables, like the
// prices: no form behaviour depends on them. A reference with no display value (an export that
// left it out) is said to be unnamed rather than shown as an id.
function afterSubmitFrom(rec) {
  const named = (f) => rec.dv[f] || (rec.v[f] ? 'one this export does not name' : '');
  const out = {
    flow: named('flow_designer_flow'),
    workflow: named('workflow'),
    // "DEFAULT" is the plan every item gets when nobody chose one: it says nothing about this one.
    plan: /^default$/i.test(rec.dv.delivery_plan || '') ? '' : named('delivery_plan'),
    group: named('group'),
    delivery: rec.dv.delivery_time || '',
    creates: rec.table === 'sc_cat_item_producer' ? rec.v.table_name || '' : '',
  };
  const set = Object.fromEntries(Object.entries(out).filter(([, x]) => x));
  return Object.keys(set).length ? set : null;
}

// What the portal checks when the form is sent, beside its scripts: an attachment the item requires, and
// the format a question's answer must have ("Number"). Kept off the variables, like the prices, so a form
// read before Twinform looked at them does not count as changed in ServiceNow.
function checkedOnSubmit(rec, variables, formats) {
  const by = Object.fromEntries(variables.filter((q) => formats.has(q.sysId)).map((q) => [q.name, formats.get(q.sysId)]));
  const out = { ...(bool(rec.v.mandatory_attachment) ? { attachment: true } : {}), ...(Object.keys(by).length ? { formats: by } : {}) };
  return Object.keys(out).length ? { checkedOnSubmit: out } : {};
}

function variableFrom(rec) {
  const v = rec.v;
  const type = VAR_TYPES[v.type] || `type_${v.type}`;
  return {
    sysId: rec.sysId,
    name: v.name || '',
    label: v.question_text || v.name || '',
    type,
    order: ord(v.order),
    active: v.active !== 'false',
    mandatory: bool(v.mandatory),
    readOnly: bool(v.read_only),
    hidden: bool(v.hidden),
    defaultValue: v.default_value || '',
    includeNone: bool(v.include_none),
    doNotSelectFirst: bool(v.do_not_select_first),
    reference: v.reference || '',
    listTable: v.list_table || '',
    referenceQual: v.reference_qual || '',
    lookupTable: v.lookup_table || '',
    lookupValue: v.lookup_value || '',
    lookupLabel: v.lookup_label || '',
    choiceTable: v.choice_table || '',
    choiceField: v.choice_field || '',
    helpText: v.help_text || v.instructions || '',
    tooltip: v.tooltip || '',
    exampleText: v.example_text || '',
    scaleMin: ord(v.scale_min),
    scaleMax: ord(v.scale_max),
    catItem: v.cat_item || '',
    variableSet: v.variable_set || '',
    choices: [],
  };
}

function policyFrom(rec, varsById) {
  const v = rec.v;
  const query = parseQuery(v.catalog_conditions);
  if (query) {
    for (const t of termsOf(query)) {
      const id = t.field.startsWith('IO:') ? t.field.slice(3) : null;
      t.variable = id && varsById.get(id) ? varsById.get(id).name : t.field;
    }
  }
  return {
    sysId: rec.sysId,
    name: v.short_description || '',
    order: ord(v.order),
    active: v.active !== 'false',
    onLoad: bool(v.on_load),
    reverseIfFalse: bool(v.reverse_if_false),
    appliesCatalog: v.applies_catalog !== 'false',
    appliesTo: v.applies_to || 'item',
    catItem: v.catalog_item || '',
    variableSet: v.variable_set || '',
    rawCondition: v.catalog_conditions || '',
    condition: query,
    runScripts: bool(v.run_scripts),
    scriptTrue: v.script_true || '',
    scriptFalse: v.script_false || '',
    scriptsHidden: v.sys_policy === 'protected' && bool(v.run_scripts) && !(v.script_true || '').trim() && !(v.script_false || '').trim(),
    uiType: v.ui_type || '0',
    actions: [],
  };
}

function actionFrom(rec, varsById) {
  const v = rec.v;
  const id = (v.catalog_variable || '').replace(/^IO:/, '');
  return {
    sysId: rec.sysId,
    policy: v.ui_policy || '',
    variable: v.variable || (varsById.get(id) || {}).name || '',
    order: ord(v.order),
    visible: v.visible || 'ignore',
    mandatory: v.mandatory || 'ignore',
    readOnly: v.disabled || 'ignore',
    cleared: bool(v.cleared),
  };
}

function scriptFrom(rec, varsById) {
  const v = rec.v;
  const id = (v.cat_variable || '').replace(/^IO:/, '');
  return {
    sysId: rec.sysId,
    name: v.name || '',
    type: v.type || '',
    order: ord(v.order),
    active: v.active !== 'false',
    appliesCatalog: v.applies_catalog !== 'false',
    appliesTo: v.applies_to || 'item',
    catItem: v.cat_item || '',
    variableSet: v.variable_set || '',
    variable: (varsById.get(id) || {}).name || '',
    uiType: v.ui_type || '0',
    script: v.script || '',
    // ServiceNow's own packaged applications mark records "protected": the Table API then
    // returns the script empty. That is not a script that does nothing.
    hidden: v.sys_policy === 'protected' && !(v.script || '').trim(),
  };
}

export function buildCatalog(records, source = {}) {
  const byTable = new Map();
  for (const r of records) {
    if (!byTable.has(r.table)) byTable.set(r.table, []);
    byTable.get(r.table).push(r);
  }
  const all = (t) => byTable.get(t) || [];

  const varsById = new Map();
  const formats = new Map();
  for (const r of all('item_option_new')) {
    varsById.set(r.sysId, variableFrom(r));
    if (r.v.validate_regex) formats.set(r.sysId, r.dv.validate_regex || 'one this export does not name');
  }
  // Choice prices are kept apart from the variables: they change no answer and no rule, and the
  // form's fingerprint (what makes the nightly re-read call an item changed) reads the variables.
  const choicePrices = new Map();
  for (const r of all('question_choice')) {
    const q = varsById.get(r.v.question);
    if (!q) continue;
    q.choices.push({ value: r.v.value || '', label: r.v.text || r.v.value || '', order: ord(r.v.order), inactive: r.v.inactive === 'true' });
    const price = money(r.v.misc, r.dv.misc);
    const recurring = money(r.v.rec_misc, r.dv.rec_misc);
    if (price || recurring) {
      if (!choicePrices.has(q.sysId)) choicePrices.set(q.sysId, {});
      choicePrices.get(q.sysId)[r.v.value || ''] = { ...(price ? { price } : {}), ...(recurring ? { recurring } : {}) };
    }
  }
  // Choices with the same order number are listed by value, ignoring case, as the portal lists them
  // (seen on Loaner Laptop, Request for Backup, Install Software, Create a Standalone Schema).
  const byValue = (a, b) => { const x = a.value.toLowerCase(); const y = b.value.toLowerCase(); return x < y ? -1 : x > y ? 1 : 0; };
  for (const q of varsById.values()) q.choices.sort((a, b) => a.order - b.order || byValue(a, b));

  const sets = new Map();
  for (const r of all('item_option_new_set')) {
    sets.set(r.sysId, { sysId: r.sysId, name: r.v.internal_name || r.v.name || '', title: r.v.title || '', type: r.v.type || 'one_to_one', order: ord(r.v.order) });
  }
  const setLinks = all('io_set_item').map((r) => ({ item: r.v.sc_cat_item, set: r.v.variable_set, order: ord(r.v.order) }));

  const policies = all('catalog_ui_policy').map((r) => policyFrom(r, varsById));
  const policyById = new Map(policies.map((p) => [p.sysId, p]));
  for (const r of all('catalog_ui_policy_action')) {
    const a = actionFrom(r, varsById);
    const p = policyById.get(a.policy);
    if (p) p.actions.push(a);
  }
  for (const p of policies) p.actions.sort((a, b) => a.order - b.order);
  const scripts = all('catalog_script_client').map((r) => scriptFrom(r, varsById));

  const items = [];
  for (const [table, recs] of byTable) {
    if (!ITEM_TABLES.has(table)) continue;
    for (const r of recs) {
      const v = r.v;
      const setIds = setLinks.filter((l) => l.item === r.sysId).sort((a, b) => a.order - b.order);
      const itemSets = setIds.map((l) => ({ ...(sets.get(l.set) || { sysId: l.set, name: '', title: '' }), linkOrder: l.order }));
      const setIdSet = new Set(itemSets.map((s) => s.sysId));
      const variables = [...varsById.values()]
        .filter((q) => q.catItem === r.sysId || (q.variableSet && setIdSet.has(q.variableSet)))
        .filter((q) => q.active)
        .map((q) => {
          const copy = { ...q, choices: q.choices.filter((c) => !c.inactive).map((c) => ({ ...c })) };
          // A multi-row variable set is a table on the form; its variables are columns, not fields.
          const set = itemSets.find((s) => s.sysId === q.variableSet);
          if (set && set.type === 'one_to_many') { copy.columnType = copy.type; copy.type = 'mrvs_column'; }
          return copy;
        });
      // Order: own variables by order; each variable set as a block at its link order.
      const setOrder = new Map(itemSets.map((s) => [s.sysId, s.linkOrder]));
      variables.sort((a, b) => {
        const ka = a.variableSet ? [setOrder.get(a.variableSet) ?? 0, a.order] : [a.order, 0];
        const kb = b.variableSet ? [setOrder.get(b.variableSet) ?? 0, b.order] : [b.order, 0];
        return ka[0] - kb[0] || ka[1] - kb[1];
      });
      // Equal order numbers are common; break ties the same way whatever the source returned first
      // (an export lists files by name, the Table API by its own order).
      const byOrder = (a, b) => a.order - b.order || a.name.localeCompare(b.name) || a.sysId.localeCompare(b.sysId);
      const applies = (x) => x.active && x.appliesCatalog && (
        (x.appliesTo !== 'set' && x.catItem === r.sysId) || (x.appliesTo === 'set' && setIdSet.has(x.variableSet)));
      const prices = {};
      if (!bool(v.omit_price)) {
        const price = money(v.price, r.dv.price);
        const recurring = money(v.recurring_price, r.dv.recurring_price);
        if (price) prices.price = price;
        if (recurring) prices.recurring = recurring;
      }
      const choices = {};
      for (const q of variables) {
        const p = choicePrices.get(q.sysId);
        if (!p) continue;
        const live = Object.fromEntries(q.choices.filter((c) => p[c.value]).map((c) => [c.value, p[c.value]]));
        if (Object.keys(live).length) choices[q.name] = live;
      }
      if (Object.keys(choices).length) prices.choices = choices;
      // A recurring price, on the item or a choice, is per the item's frequency ("Monthly").
      const frequency = r.dv.recurring_frequency || (v.recurring_frequency || '').replace(/^\w/, (x) => x.toUpperCase());
      if (frequency && (prices.recurring || Object.values(choices).some((ch) => Object.values(ch).some((x) => x.recurring)))) prices.frequency = frequency;
      items.push({
        sysId: r.sysId,
        table,
        name: v.name || '',
        shortDescription: v.short_description || '',
        description: v.description || '',
        category: r.dv.category || v.category || '',
        active: v.active !== 'false',
        sets: itemSets,
        variables,
        policies: policies.filter(applies).sort(byOrder),
        clientScripts: scripts.filter(applies).sort(byOrder),
        ...(Object.keys(prices).length ? { prices } : {}),
        ...(afterSubmitFrom(r) ? { afterSubmit: afterSubmitFrom(r) } : {}),
        ...checkedOnSubmit(r, variables, formats),
      });
    }
  }
  items.sort((a, b) => a.name.localeCompare(b.name));
  return { source, items };
}
