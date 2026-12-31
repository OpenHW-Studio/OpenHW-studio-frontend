// Browser port of Arduino .ino preprocessing with multi-tab, nested path,
// multi-line signature, default-argument, and #if-guard prototype support.
//
// HONEST GAPS (named, never silently guessed):
//  - template signatures and class member functions are NOT prototyped; the
//    sketch must declare them itself or the compile fails with clang stderr.
export const PREPROCESS_GAPS = Object.freeze([
  'template signatures',
  'class member functions',
]);

export class PreprocessError extends Error {
  constructor(code, message) { super(message); this.name = 'PreprocessError'; this.code = code; }
}

const VALID = /\.(ino|cpp|c|h|S|s)$/;
const CONTROL_KW = /^(?:if|else|for|while|switch|catch|do|return|sizeof|alignof|decltype|static_assert)\b/;

export function isValidTabPath(name) {
  if (!name || typeof name !== 'string') return false;
  if (name.includes('\\') || name.startsWith('/') || name.endsWith('/')) return false;
  const parts = name.split('/');
  if (parts.some((p) => !p || p === '.' || p === '..')) return false;
  return VALID.test(parts[parts.length - 1]);
}

export function validateTabs(tabs) {
  if (!Array.isArray(tabs) || !tabs.length) throw new PreprocessError('E_TABS_EMPTY', 'no sketch tabs');
  const names = new Set();
  for (const t of tabs) {
    if (!isValidTabPath(t?.name)) {
      throw new PreprocessError('E_TAB_NAME', `invalid tab name: ${t?.name}`);
    }
    const key = t.name.toLowerCase();
    if (names.has(key)) throw new PreprocessError('E_TAB_DUPLICATE', `duplicate tab name: ${t.name}`);
    names.add(key);
  }
  return tabs;
}

/**
 * Strip `= <default>` values from a parameter list while preserving nested
 * `()`, `<>`, `[]`, and string/char literals. Returns `{ protoParams, strippedParams, hasDefault }`.
 */
function processDefaultArgs(paramsText) {
  let depthParen = 0;
  let depthAngle = 0;
  let depthBracket = 0;
  let inStr = null;
  let out = '';
  let skippingDefault = false;
  let hasDefault = false;

  for (let i = 0; i < paramsText.length; i++) {
    const ch = paramsText[i];
    const prev = i > 0 ? paramsText[i - 1] : '';
    if (inStr) {
      if (!skippingDefault) out += ch;
      if (ch === inStr && prev !== '\\') inStr = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inStr = ch;
      if (!skippingDefault) out += ch;
      continue;
    }
    if (ch === '(') depthParen++;
    else if (ch === ')' && depthParen > 0) depthParen--;
    else if (ch === '[') depthBracket++;
    else if (ch === ']' && depthBracket > 0) depthBracket--;
    else if (ch === '<') depthAngle++;
    else if (ch === '>' && depthAngle > 0 && prev !== '-') depthAngle--;

    if (depthParen === 0 && depthAngle === 0 && depthBracket === 0) {
      if (ch === '=' && !skippingDefault) {
        skippingDefault = true;
        hasDefault = true;
        out = out.replace(/\s+$/, '');
        continue;
      }
      if (ch === ',' && skippingDefault) {
        skippingDefault = false;
        out += ',';
        continue;
      }
    }
    if (!skippingDefault) out += ch;
  }

  return {
    protoParams: paramsText.replace(/\s+/g, ' ').trim(),
    strippedParams: out.replace(/\s+/g, ' ').trim(),
    hasDefault,
  };
}

/**
 * Extract top-level free-function prototypes across `.ino` tabs, supporting
 * multi-line signatures, default arguments (blanked out of the definition),
 * and `#if` / `#ifdef` / `#ifndef` / `#else` / `#elif` / `#endif` guards.
 */
function extractInoPrototypesAndRewrite(inoTabs) {
  const protos = [];
  const declared = new Set();
  const rewritten = new Map();
  // Unconditional object-like #defines are ALSO hoisted above the generated
  // prototypes: a proto wrapped in `#ifdef USE_X` is preprocessed out when it
  // is emitted before the sketch body that defines USE_X. The originals stay
  // in place (identical redefinition is legal). Function-like macros and
  // defines inside conditionals are never hoisted.
  const hoistedDefines = [];
  const seenDefines = new Set();

  for (const tab of inoTabs) {
    const raw = String(tab.source ?? '');
    const lines = raw.split(/\r?\n/);
    const outLines = [];
    const ifStack = [];
    let braceDepth = 0;
    let pending = [];

    const flushPending = () => {
      if (!pending.length) return;
      for (const p of pending) outLines.push(p.text);
      pending = [];
    };

    // Every `continue` below must still track brace depth: a line such as
    // `void setup(){ Serial.begin(115200);` opens a brace AND ends with
    // `;`, so the declaration-flush branch used to skip counting and the
    // whole function body was then misread as top-level declarations
    // (clang: "a type specifier is required for all declarations").
    const countBraces = (line) => {
      for (const ch of line) {
        if (ch === '{') braceDepth++;
        else if (ch === '}' && braceDepth > 0) braceDepth--;
      }
    };

    for (let idx = 0; idx < lines.length; idx++) {
      const line = lines[idx];
      const trimmed = line.trim();

      if (braceDepth === 0 && ifStack.length === 0 && /^#\s*define\s+[A-Za-z_]\w*(?![\w(])/.test(trimmed)
        && !seenDefines.has(trimmed)) {
        seenDefines.add(trimmed);
        hoistedDefines.push(trimmed);
      }

      // Track #if / #ifdef / #ifndef / #elif / #else / #endif at top level
      if (braceDepth === 0 && /^#\s*(if|ifdef|ifndef|elif|else|endif)\b/.test(trimmed)) {
        flushPending();
        if (/^#\s*(if|ifdef|ifndef)\b/.test(trimmed)) {
          ifStack.push([trimmed]);
        } else if (/^#\s*(elif|else)\b/.test(trimmed) && ifStack.length) {
          ifStack[ifStack.length - 1].push(trimmed);
        } else if (/^#\s*endif\b/.test(trimmed) && ifStack.length) {
          ifStack.pop();
        }
        outLines.push(line);
        countBraces(line);
        continue;
      }

      if (braceDepth === 0) {
        // Skip preprocessor lines and blank lines when accumulating a signature
        if (trimmed.startsWith('#') || (!pending.length && !trimmed)) {
          flushPending();
          outLines.push(line);
          countBraces(line);
          continue;
        }

        pending.push({ lineNo: idx + 1, text: line });
        const joined = pending.map((p) => p.text.replace(/\/\/.*$/, '')).join(' ').replace(/\s+/g, ' ').trim();

        // If statement ended with `;` (declaration, typedef, struct forward, etc.), flush
        if (/;\s*$/.test(joined)) {
          flushPending();
          countBraces(line);
          continue;
        }

        // Check if we have a complete `<ret> <name>(<params>) [const] {`.
        // Balanced-paren scan for the parameter list: a greedy regex spans
        // into single-line bodies (`void f(int x) { for (;;) { ... } }`)
        // and mangles the generated prototype (and definition) — the
        // matching close paren is the end of the parameter list.
        let m = null;
        {
          const head = /^([A-Za-z_][\w:<>,\s*&*]*?)\s+([A-Za-z_]\w*)\s*\(/.exec(joined);
          if (head) {
            let depth = 0;
            let inStr = null;
            let close = -1;
            for (let ci = head[0].length - 1; ci < joined.length; ci++) {
              const ch = joined[ci];
              if (inStr) {
                if (ch === inStr && joined[ci - 1] !== '\\') inStr = null;
                continue;
              }
              if (ch === '"' || ch === "'") { inStr = ch; continue; }
              if (ch === '(') depth++;
              else if (ch === ')') {
                depth--;
                if (depth === 0) { close = ci; break; }
              }
            }
            if (close > 0) {
              const tail = /^\s*(const)?\s*\{/.exec(joined.slice(close + 1));
              if (tail) {
                m = [joined.slice(0, close + 1), head[1], head[2], joined.slice(head[0].length, close), tail[1]];
              }
            }
          }
        }
        if (m) {
          const [, ret, name, rawParams, isConst] = m;
          const isSkipped = /template\s*<|class\s+|struct\s+|namespace\s+/.test(joined) || CONTROL_KW.test(ret.trim());
          if (!isSkipped) {
            const { protoParams, strippedParams, hasDefault } = processDefaultArgs(rawParams);
            const sig = `${ret.trim()} ${name}(${protoParams})${isConst ? ' const' : ''};`;
            if (!declared.has(sig)) {
              declared.add(sig);
              const guards = ifStack.map((branches) => branches[branches.length - 1]);
              protos.push({ sig, guards });
            }
            if (hasDefault) {
              // Emit definition with default values stripped so C++ accepts the prototype
              const defLine = `${ret.trim()} ${name}(${strippedParams})${isConst ? ' const' : ''} {`;
              const trailing = line.slice(line.indexOf('{') + 1);
              outLines.push(defLine + trailing);
              for (let k = 1; k < pending.length; k++) outLines.push('');
              pending = [];
              // Update braceDepth for this line
              for (const ch of line) {
                if (ch === '{') braceDepth++;
                else if (ch === '}' && braceDepth > 0) braceDepth--;
              }
              continue;
            }
          }
          flushPending();
        } else if (/\{\s*$/.test(joined)) {
          flushPending();
        } else if (pending.length > 8) {
          flushPending();
        }
      } else {
        outLines.push(line);
      }

      for (const ch of line) {
        if (ch === '{') braceDepth++;
        else if (ch === '}' && braceDepth > 0) braceDepth--;
      }
    }
    flushPending();
    rewritten.set(tab.name, outLines.join('\n'));
  }

  // Group prototypes cleanly with their active #if guards
  const protoLines = [];
  for (const p of protos) {
    for (const g of p.guards) protoLines.push(g);
    protoLines.push(p.sig);
    for (let i = 0; i < p.guards.length; i++) protoLines.push('#endif');
  }
  return { protoLines, rewritten, hoistedDefines };
}

/** Returns { source, order, headers, tus, asmTus, gaps }.
 *  `opts.framework === 'arduino'` (PlatformIO Arduino projects) treats the
 *  main .cpp/.c tab as the sketch: Arduino.h + prototypes are injected and
 *  the Arduino entrypoint rules apply, instead of bare-SDK mode. */
export function preprocess(tabs, opts = {}) {
  const list = validateTabs(tabs);
  const main = list.find((t) => /\.(ino)$/i.test(t.name)) ?? list[0];
  const rest = list.filter((t) => t !== main).slice().sort((a, b) => a.name.localeCompare(b.name));
  const ordered = [main, ...rest];
  let inoTabs = ordered.filter((t) => /\.ino$/i.test(t.name));
  let sketchMain = null;
  if (!inoTabs.length && opts.framework === 'arduino') {
    const cppTabs = ordered.filter((t) => /\.(cpp|c)$/i.test(t.name));
    sketchMain = cppTabs.find((t) => /(?:^|\/)main\.(cpp|c)$/i.test(t.name)) ?? cppTabs[0] ?? null;
    if (sketchMain) inoTabs = [sketchMain];
  }
  if (!inoTabs.length) {
    const headerNames = ordered.filter((t) => /\.h$/i.test(t.name)).map((t) => t.name);
    return {
      framework: 'sdk',
      source: '',
      order: ordered.map((t) => t.name),
      headers: headerNames,
      tus: ordered.filter((t) => /\.(cpp|c)$/i.test(t.name)).map((t) => t.name),
      asmTus: ordered.filter((t) => /\.(S|s)$/.test(t.name)).map((t) => t.name),
      gaps: [...PREPROCESS_GAPS],
    };
  }
  const { protoLines, rewritten, hoistedDefines } = extractInoPrototypesAndRewrite(inoTabs);

  const blocks = ['#include <Arduino.h>'];
  if (hoistedDefines?.length) blocks.push(...hoistedDefines);
  if (protoLines.length) blocks.push(...protoLines);

  const headerNames = ordered.filter((t) => /\.h$/i.test(t.name)).map((t) => t.name);
  for (const tab of inoTabs) {
    blocks.push(`#line 1 "${tab.name}"`);
    let text = rewritten.get(tab.name) ?? String(tab.source ?? '');
    for (const h of headerNames) {
      const escaped = h.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      text = text.replace(new RegExp(`#include\\s+"${escaped}"`, 'g'), `#include "/build/${h}"`);
    }
    text = text.replace(/^\s*#include\s*<Arduino\.h>\s*$/gm, '');
    blocks.push(text);
  }
  return {
    framework: 'arduino',
    source: blocks.join('\n') + '\n',
    order: ordered.map((t) => t.name),
    headers: headerNames,
    tus: ordered.filter((t) => /\.(cpp|c)$/i.test(t.name) && t !== sketchMain).map((t) => t.name),
    asmTus: ordered.filter((t) => /\.(S|s)$/.test(t.name)).map((t) => t.name),
    gaps: [...PREPROCESS_GAPS],
  };
}
