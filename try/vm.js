// Stands in for Node's "vm" on the public page (tools/build-site.js copies the app's own check there and
// points its one Node import here). The scripts it runs are those of the sample items, written for this
// project: this keeps them away from the page's globals so they behave as they do in the app, and it is
// not a security boundary.

// What a bare JavaScript realm has. Any other name on the page's global object is unknown to a script.
const LANGUAGE = new Set(['Array', 'ArrayBuffer', 'BigInt', 'Boolean', 'DataView', 'Date', 'Error', 'EvalError', 'Float32Array', 'Float64Array', 'Function', 'Infinity', 'Int16Array', 'Int32Array', 'Int8Array', 'Intl', 'JSON', 'Map', 'Math', 'NaN', 'Number', 'Object', 'Promise', 'Proxy', 'RangeError', 'ReferenceError', 'Reflect', 'RegExp', 'Set', 'String', 'Symbol', 'SyntaxError', 'TypeError', 'URIError', 'Uint16Array', 'Uint32Array', 'Uint8Array', 'WeakMap', 'WeakSet', 'decodeURI', 'decodeURIComponent', 'encodeURI', 'encodeURIComponent', 'escape', 'isFinite', 'isNaN', 'parseFloat', 'parseInt', 'undefined', 'unescape']);

function createContext(sandbox) {
  const scope = new Proxy(sandbox, {
    has: (t, k) => typeof k === 'string' && (k in t || k === 'globalThis' || (k in globalThis && !LANGUAGE.has(k))),
    get(t, k) {
      if (k === Symbol.unscopables) return undefined;
      if (k === 'globalThis') return scope;
      if (k in t) return t[k];
      throw new ReferenceError(`${String(k)} is not defined`);
    },
  });
  return scope;
}

class Script {
  constructor(code) { this.run = new Function('__scope', `with (__scope) { return ${code}\n}`); }

  runInContext(context) { return this.run(context); }
}

export default { createContext, Script, runInContext: (code, context) => new Script(code).runInContext(context) };
