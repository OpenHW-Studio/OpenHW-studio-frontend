/**
 * AVR assembly operand pre-checks that avr-as catches and LLVM's integrated AVR
 * assembler silently accepts or truncates (e.g. `ldi r16, 300`, `sbiw r24, 99`,
 * `sbi ... , 9`). Reports clang-formatted `file:line:col: error:` diagnostics.
 */

function parseIntLiteral(token) {
  const s = String(token ?? '').trim();
  if (/^0x[0-9a-f]+$/i.test(s)) return Number.parseInt(s, 16);
  if (/^0b[01]+$/i.test(s)) return Number.parseInt(s.slice(2), 2);
  if (/^-?\d+$/.test(s)) return Number.parseInt(s, 10);
  return null;
}

function stripAsmComment(line) {
  let inStr = false;
  let out = '';
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"' && line[i - 1] !== '\\') inStr = !inStr;
    if (!inStr) {
      if (ch === ';' || (ch === '/' && line[i + 1] === '/')) break;
    }
    out += ch;
  }
  return out;
}

/**
 * Inspect AVR `.S` / `.s` tabs before running clang.
 * Returns `{ ok: boolean, diagnostics: Array<object>, stderr: string }`.
 */
export function checkAvrAssemblyTabs(tabs) {
  const diagnostics = [];
  const lines = [];
  for (const tab of tabs ?? []) {
    if (!/\.(S|s)$/.test(tab?.name ?? '')) continue;
    const srcLines = String(tab.source ?? '').split(/\r?\n/);
    for (let idx = 0; idx < srcLines.length; idx++) {
      const code = stripAsmComment(srcLines[idx]).trim();
      if (!code) continue;
      // Drop leading label(s)
      const stmt = code.replace(/^(?:[A-Za-z_.$][\w.$]*:\s*)+/, '').trim();
      if (!stmt || stmt.startsWith('.') || stmt.startsWith('#')) continue;
      const m = /^([a-zA-Z]+)\s+(.*)$/.exec(stmt);
      if (!m) continue;
      const op = m[1].toLowerCase();
      const args = m[2].split(',').map((a) => a.trim());
      const lineNo = idx + 1;

      const emit = (severity, msg) => {
        diagnostics.push({
          file: tab.name,
          line: lineNo,
          col: 1,
          severity,
          message: msg,
          pathKind: 'project',
          tab: tab.name,
        });
        lines.push(`${tab.name}:${lineNo}:1: ${severity}: ${msg}`);
      };

      if ((op === 'ldi' || op === 'cpi' || op === 'andi' || op === 'ori' || op === 'subi' || op === 'sbci') && args.length === 2) {
        const imm = parseIntLiteral(args[1]);
        if (imm !== null && (imm < -128 || imm > 255)) {
          emit('error', `${op} immediate ${imm} out of 8-bit range [0, 255]`);
        }
      } else if ((op === 'sbi' || op === 'cbi' || op === 'sbis' || op === 'sbic') && args.length === 2) {
        const io = parseIntLiteral(args[0]);
        if (io !== null && (io < 0 || io > 31)) {
          emit('error', `${op} I/O address ${io} out of range [0, 31]`);
        }
        const bit = parseIntLiteral(args[1]);
        if (bit !== null && (bit < 0 || bit > 7)) {
          emit('error', `${op} bit number ${bit} out of range [0, 7]`);
        }
      } else if ((op === 'in' || op === 'out') && args.length === 2) {
        const io = parseIntLiteral(op === 'in' ? args[1] : args[0]);
        if (io !== null && (io < 0 || io > 63)) {
          emit('error', `${op} I/O address ${io} out of range [0, 63]`);
        }
      } else if ((op === 'adiw' || op === 'sbiw') && args.length === 2) {
        const imm = parseIntLiteral(args[1]);
        if (imm !== null && (imm < 0 || imm > 63)) {
          emit('error', `${op} immediate ${imm} out of range [0, 63]`);
        }
      }
    }
  }
  const hasError = diagnostics.some((d) => d.severity === 'error');
  return { ok: !hasError, diagnostics, stderr: lines.join('\n') };
}

