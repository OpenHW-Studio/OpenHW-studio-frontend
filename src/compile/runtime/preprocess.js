// Browser port of main packs/preprocess-ino.mjs / -avr.mjs / -rp2040.mjs and
// the multifile eval fixtures. Produces ONE Arduino translation unit from
// multiple tabs: main tab first, other tabs alphabetical, a single Arduino.h
// include, #line markers back to each tab, and a prototype block for simple
// free functions defined in the tabs.
//
// HONEST GAPS (named, never silently guessed):
//  - default arguments, #if-guarded functions, multi-line/template signatures
//    and class member functions are NOT prototyped; the sketch must declare
//    them itself or the compile fails with the exact clang diagnostic.
//  - no C++ parser: only a conservative single-line function definition regex.
export const PREPROCESS_GAPS = Object.freeze([
  'default arguments',
  '#if-guarded functions',
  'multi-line signatures',
  'template signatures',
  'class member functions',
]);

export class PreprocessError extends Error {
  constructor(code, message) { super(message); this.name = 'PreprocessError'; this.code = code; }
}

const VALID = /\.(ino|cpp|c|h)$/i;
export function validateTabs(tabs) {
  if (!Array.isArray(tabs) || !tabs.length) throw new PreprocessError('E_TABS_EMPTY', 'no sketch tabs');
  const names = new Set();
  for (const t of tabs) {
    if (!t.name || !VALID.test(t.name) || t.name.includes('/') || t.name.includes('\\')) {
      throw new PreprocessError('E_TAB_NAME', `invalid tab name: ${t.name}`);
    }
    const key = t.name.toLowerCase();
    if (names.has(key)) throw new PreprocessError('E_TAB_DUPLICATE', `duplicate tab name: ${t.name}`);
    names.add(key);
  }
  return tabs;
}

/** Conservative: one-line definitions only; skips templates, class members and
 *  signatures with default arguments. Already-declared functions are skipped. */
function prototypes(tabs) {
  const out = [];
  const declared = new Set();
  for (const tab of tabs) {
    if (!/\.(ino|cpp|c)$/i.test(tab.name)) continue;
    for (const line of String(tab.source ?? '').split(/\r?\n/)) {
      const decl = /^\s*([A-Za-z_][\w:<>,\s*&*]*?)\s+([A-Za-z_]\w*)\s*\(([^;{}]*)\)\s*(const)?\s*\{\s*$/.exec(line);
      if (!decl) continue;
      const [, ret, name, args] = decl;
      if (/template|class |struct |namespace /.test(line)) continue;
      if (/=/.test(args)) continue; // default arguments: documented gap
      const sig = `${ret.trim()} ${name}(${args.trim().replace(/\s+/g, ' ')})`;
      if (declared.has(sig)) continue;
      declared.add(sig);
      out.push(sig + ';');
    }
  }
  return out;
}

/** Returns { source, order, headers, tus, gaps }. */
export function preprocess(tabs) {
  const list = validateTabs(tabs);
  const main = list.find((t) => /\.(ino)$/i.test(t.name)) ?? list[0];
  const rest = list.filter((t) => t !== main).slice().sort((a, b) => a.name.localeCompare(b.name));
  const ordered = [main, ...rest];
  const blocks = ['#include <Arduino.h>'];
  if (prototypes(ordered).length) blocks.push(...prototypes(ordered));
  // Only .ino tabs form the Arduino sketch TU. .cpp/.c tabs are compiled as
  // separate translation units by the worker and linked with the sketch.
  const headerNames = ordered.filter((t) => /\.h$/i.test(t.name)).map((t) => t.name);
  for (const tab of ordered.filter((t) => /\.ino$/i.test(t.name))) {
    blocks.push(`#line 1 "${tab.name}"`);
    let text = String(tab.source ?? '');
    // The prototype WASI host does not wander quoted-include directories; map
    // a tab header include to the exact VFS path where the header is mounted.
    for (const h of headerNames) {
      text = text.replace(new RegExp(`#include\\s+"${h.replace('.', '\\.')}"`, 'g'), `#include "/build/${h}"`);
    }
    text = text.replace(/^\s*#include\s*<Arduino\.h>\s*$/gm, '');
    blocks.push(text);
  }
  return {
    source: blocks.join('\n') + '\n',
    order: ordered.map((t) => t.name),
    headers: ordered.filter((t) => /\.h$/i.test(t.name)).map((t) => t.name),
    tus: ordered.filter((t) => /\.(cpp|c)$/i.test(t.name)).map((t) => t.name),
    gaps: [...PREPROCESS_GAPS],
  };
}
