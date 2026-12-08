// Pure-JS ELF size analysis + DWARF backtrace decoding. No dependencies
// beyond ./elf-package.js (used only by uf2ImageWithFs for the firmware
// UF2 image); the section/symbol/DWARF parsers below are self-contained
// (same view/reader style as elf-package.js parseELF, re-implemented here
// so this module also works standalone).
//
// Flash/RAM classification heuristic (analyzeElfSizes) — section
// flags/type only, plus the section name for one case flags cannot
// express:
//
//   * ALLOC + SHT_NOBITS                      -> RAM (.bss & friends)
//   * ALLOC + non-NOBITS, RAM-data name       -> RAM (.data / .sdata /
//     *.data / *.bss / *.sbss, e.g. .dram0.data). On AVR/STM32/RP2040
//     `.data` has a RAM VMA and a flash LMA; it is counted as RAM only
//     (its dominant runtime cost) and NOT double-counted in flash.
//   * any other ALLOC + non-NOBITS section    -> Flash (.text, .rodata,
//     .flash.text, .init_array, ...)
//   * non-ALLOC sections, ABS/UNDEF symbols   -> unclassified (excluded
//     from totals and from symbolCount)
//
// Totals are sums of sized-symbol sizes per category — disjoint, so
// totalFlash + totalRam is the sum of sizes of all classified symbols.
//
// DWARF line programs: DWARF32 versions 2, 3 and 4 only. DWARF64 and
// version 5 (which has a different header layout) are rejected with
// coded errors instead of being guessed at.

import { parseELF, uf2Image } from './elf-package.js';

const SHT_SYMTAB = 2;
const SHT_NOBITS = 8;
const SHF_ALLOC = 2;
const SHN_XINDEX = 0xffff;
const SHN_LORESERVE = 0xff00;

const SYM_TYPE_NAMES = [
  'NOTYPE', 'OBJECT', 'FUNC', 'SECTION', 'FILE', 'COMMON', 'TLS',
];
const SYM_BIND_NAMES = [];
SYM_BIND_NAMES[0] = 'LOCAL';
SYM_BIND_NAMES[1] = 'GLOBAL';
SYM_BIND_NAMES[2] = 'WEAK';
SYM_BIND_NAMES[10] = 'GNU_UNIQUE';

function view(bytes) {
  if (!(bytes instanceof Uint8Array)) throw new Error('ELF bytes must be Uint8Array');
  if (bytes.length < 52) throw new Error('ELF too short');
  if (bytes[0] !== 0x7f || bytes[1] !== 0x45 || bytes[2] !== 0x4c || bytes[3] !== 0x46) {
    throw new Error('not an ELF file (bad magic)');
  }
  const cls = bytes[4];
  if (cls !== 1 && cls !== 2) throw new Error('bad ELF class byte');
  const endian = bytes[5] === 2 ? 'big' : 'little';
  return {
    bytes, cls, is64: cls === 2, endian,
    little: endian === 'little',
    dv: new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength),
  };
}
const u16 = (v, o) => v.dv.getUint16(o, v.little);
const u32 = (v, o) => v.dv.getUint32(o, v.little);
const u64 = (v, o) => {
  const lo = u32(v, o), hi = u32(v, o + 4);
  return v.little ? lo + hi * 0x100000000 : hi * 0x100000000 + lo;
};

function readCString(bytes, start, limit) {
  const end = Math.max(start, Math.min(limit, bytes.length));
  let i = start;
  while (i < end && bytes[i] !== 0) i++;
  return new TextDecoder().decode(bytes.subarray(start, i));
}

// ---------------------------------------------------------------- sections

function readSectionHeader(v, shoff, i, shentsize) {
  const o = shoff + i * shentsize;
  if (v.is64) {
    return {
      nameOff: u32(v, o), type: u32(v, o + 4), flags: u64(v, o + 8),
      addr: u64(v, o + 16), offset: u64(v, o + 24), size: u64(v, o + 32),
      link: u32(v, o + 40), info: u32(v, o + 44),
      addralign: u64(v, o + 48), entsize: u64(v, o + 56),
    };
  }
  return {
    nameOff: u32(v, o), type: u32(v, o + 4), flags: u32(v, o + 8),
    addr: u32(v, o + 12), offset: u32(v, o + 16), size: u32(v, o + 20),
    link: u32(v, o + 24), info: u32(v, o + 28),
    addralign: u32(v, o + 32), entsize: u32(v, o + 36),
  };
}

function sectionsFromView(v) {
  const { bytes, is64 } = v;
  const shoff = is64 ? u64(v, 40) : u32(v, 32);
  if (!shoff) return [];
  const shentsize = is64 ? u16(v, 58) : u16(v, 46);
  const expected = is64 ? 64 : 40;
  if (shentsize < expected) throw new Error('ELF section header entry size too small');
  if (shoff + shentsize > bytes.length) throw new Error('ELF section header table out of bounds');
  // Section 0 carries the real counts under extended numbering.
  const sec0 = readSectionHeader(v, shoff, 0, shentsize);
  let shnum = is64 ? u16(v, 60) : u16(v, 48);
  if (shnum === 0) shnum = sec0.size;
  let shstrndx = is64 ? u16(v, 62) : u16(v, 50);
  if (shstrndx === SHN_XINDEX) shstrndx = sec0.link;
  if (shoff + shnum * shentsize > bytes.length) {
    throw new Error('ELF section header table out of bounds');
  }
  const raw = [];
  for (let i = 0; i < shnum; i++) raw.push(readSectionHeader(v, shoff, i, shentsize));
  const strtab = shstrndx < raw.length ? raw[shstrndx] : null;
  return raw.map((s) => ({
    name: strtab ? readCString(bytes, strtab.offset + s.nameOff, strtab.offset + strtab.size) : '',
    type: s.type,
    flags: s.flags,
    addr: s.addr,
    offset: s.offset,
    size: s.size,
    link: s.link,
    entsize: s.entsize,
  }));
}

/** Full section headers with names resolved via .shstrtab (ELF32/64, LE/BE,
 *  extended section numbering). */
export function parseElfSections(bytes) {
  return sectionsFromView(view(bytes));
}

// ------------------------------------------------------------------ symbols

function symbolsFromContext(v, sections) {
  const { bytes, is64 } = v;
  const symSize = is64 ? 24 : 16;
  const out = [];
  sections.forEach((sec, secIndex) => {
    if (sec.type !== SHT_SYMTAB) return;
    const strtab = sections[sec.link] ?? null;
    const entsize = sec.entsize || symSize;
    if (entsize < symSize) throw new Error(`symtab ${sec.name || secIndex} entry size too small`);
    const count = Math.floor(sec.size / entsize);
    if (sec.offset + count * entsize > bytes.length) {
      throw new Error(`symtab ${sec.name || secIndex} out of ELF bounds`);
    }
    for (let i = 0; i < count; i++) {
      const o = sec.offset + i * entsize;
      let nameOff, value, size, info, shndx;
      if (is64) {
        nameOff = u32(v, o); info = bytes[o + 4]; shndx = u16(v, o + 6);
        value = u64(v, o + 8); size = u64(v, o + 16);
      } else {
        nameOff = u32(v, o); value = u32(v, o + 4); size = u32(v, o + 8);
        info = bytes[o + 12]; shndx = u16(v, o + 14);
      }
      if (!size) continue;
      const name = strtab && nameOff < strtab.size
        ? readCString(bytes, strtab.offset + nameOff, strtab.offset + strtab.size)
        : '';
      const typeNum = info & 0xf;
      const bindNum = info >> 4;
      out.push({
        name,
        value,
        size,
        sectionIndex: shndx,
        // SHN_XINDEX (0xffff, needs SHT_SYMTAB_SHNDX) and other reserved
        // indices have no single defining section here: report null.
        sectionName: shndx >= SHN_LORESERVE
          ? null
          : (sections[shndx]?.name ?? null),
        type: SYM_TYPE_NAMES[typeNum] ?? `TYPE_${typeNum}`,
        bind: SYM_BIND_NAMES[bindNum] ?? `BIND_${bindNum}`,
      });
    }
  });
  return out;
}

/** Sized symbols from SHT_SYMTAB (+ linked strtab), in symtab order. */
export function parseElfSymbols(bytes) {
  const v = view(bytes);
  return symbolsFromContext(v, sectionsFromView(v));
}

// -------------------------------------------------------------- size totals

function isRamDataName(name) {
  if (!name) return false;
  return name === 'data' || name === 'bss'
    || name === '.data' || name.startsWith('.data.')
    || name === '.sdata' || name.startsWith('.sdata.') || name.endsWith('.sdata')
    || name.endsWith('.data')
    || name.endsWith('.bss') || name.endsWith('.sbss')
    || name === '.noinit' || name.startsWith('.noinit.');
}

/** @returns {'flash'|'ram'|'other'} per the heuristic documented above. */
function classifySection(sec) {
  if (!sec) return 'other';
  if (!(sec.flags & SHF_ALLOC)) return 'other';
  if (sec.type === SHT_NOBITS) return 'ram';
  if (isRamDataName(sec.name)) return 'ram';
  return 'flash';
}

/**
 * Sum sized-symbol sizes into Flash vs RAM by defining section.
 * @returns {{totalFlash:number,totalRam:number,
 *   bySection:Array<{name:string,flashBytes:number,ramBytes:number,symbolCount:number}>,
 *   topFlash:Array,topRam:Array,symbolCount:number}}
 * bySection sorted by total bytes desc; topFlash/topRam are the classified
 * symbols sorted by size desc (all of them). symbolCount counts the
 * classified (flash+ram) symbols.
 */
export function analyzeElfSizes(bytes) {
  const v = view(bytes);
  const sections = sectionsFromView(v);
  const symbols = symbolsFromContext(v, sections);
  let totalFlash = 0;
  let totalRam = 0;
  const byName = new Map();
  const topFlash = [];
  const topRam = [];
  for (const sym of symbols) {
    const sec = sym.sectionIndex < SHN_LORESERVE ? sections[sym.sectionIndex] : undefined;
    const kind = classifySection(sec);
    if (kind === 'other') continue;
    let entry = byName.get(sec.name);
    if (!entry) {
      entry = { name: sec.name, flashBytes: 0, ramBytes: 0, symbolCount: 0 };
      byName.set(sec.name, entry);
    }
    entry.symbolCount++;
    if (kind === 'flash') {
      totalFlash += sym.size;
      entry.flashBytes += sym.size;
      topFlash.push(sym);
    } else {
      totalRam += sym.size;
      entry.ramBytes += sym.size;
      topRam.push(sym);
    }
  }
  const bySizeDesc = (a, b) => (b.size - a.size) || a.name.localeCompare(b.name);
  topFlash.sort(bySizeDesc);
  topRam.sort(bySizeDesc);
  const bySection = [...byName.values()].sort((a, b) =>
    ((b.flashBytes + b.ramBytes) - (a.flashBytes + a.ramBytes))
    || a.name.localeCompare(b.name));
  return {
    totalFlash,
    totalRam,
    bySection,
    topFlash,
    topRam,
    symbolCount: topFlash.length + topRam.length,
  };
}

// ---------------------------------------------------------- UF2 + FS image

function toUint8(input) {
  if (input == null) return new Uint8Array(0);
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  if (Array.isArray(input)) return Uint8Array.from(input);
  throw new Error('fsBytes must be Uint8Array/ArrayBuffer');
}

/**
 * Firmware UF2 (via uf2Image) with a filesystem image appended as extra
 * 256-byte-payload UF2 blocks at fsAddress. Block numbers continue from
 * the firmware count and totalBlocks is rewritten in every block header;
 * firmware block bytes are otherwise byte-identical to uf2Image output.
 * @returns {{bytes:Uint8Array,blocks:number,fsAddress:number|null,fsBlocks:number}}
 */
export function uf2ImageWithFs(elfBytes, { fsBytes = null, fsAddress = null, boot2 = null, familyId = undefined } = {}) {
  const elfInput = elfBytes instanceof ArrayBuffer ? new Uint8Array(elfBytes) : elfBytes;
  const elf = (elfInput && Array.isArray(elfInput.sections) && Array.isArray(elfInput.segments))
    ? elfInput
    : parseELF(elfInput);
  const fwOpts = {};
  if (boot2 != null) fwOpts.boot2 = boot2;
  if (familyId !== undefined) fwOpts.familyId = familyId;
  const fw = uf2Image(elf, fwOpts);

  const fs = toUint8(fsBytes);
  if (!fs.length) {
    return {
      bytes: new Uint8Array(fw.bytes),
      blocks: fw.blocks,
      fsAddress: fsAddress ?? null,
      fsBlocks: 0,
    };
  }
  if (!Number.isInteger(fsAddress) || fsAddress < 0) {
    throw new Error('uf2ImageWithFs: a non-negative integer fsAddress is required when fsBytes is non-empty');
  }
  const fsBlocks = Math.ceil(fs.length / 256);
  const totalBlocks = fw.blocks + fsBlocks;
  let famId = familyId;
  if (famId === undefined) {
    famId = fw.bytes.length >= 32
      ? new DataView(fw.bytes.buffer, fw.bytes.byteOffset, fw.bytes.byteLength).getUint32(28, true)
      : 0xe48bff56;
  }
  const out = new Uint8Array(totalBlocks * 512);
  out.set(fw.bytes, 0);
  const dv = new DataView(out.buffer);
  for (let i = 0; i < fsBlocks; i++) {
    const o = (fw.blocks + i) * 512;
    const payload = new Uint8Array(256);
    payload.set(fs.subarray(i * 256, i * 256 + 256));
    dv.setUint32(o, 0x0a324655, true);
    dv.setUint32(o + 4, 0x9e5d5157, true);
    dv.setUint32(o + 8, 0x00002000, true); // family id present
    dv.setUint32(o + 12, fsAddress + i * 256, true);
    dv.setUint32(o + 16, 256, true);
    dv.setUint32(o + 20, fw.blocks + i, true);
    dv.setUint32(o + 24, totalBlocks, true);
    dv.setUint32(o + 28, famId, true);
    out.set(payload, o + 32);
    dv.setUint32(o + 508, 0x0ab16f30, true);
  }
  for (let i = 0; i < totalBlocks; i++) dv.setUint32(i * 512 + 24, totalBlocks, true);
  return { bytes: out, blocks: totalBlocks, fsAddress, fsBlocks };
}

// --------------------------------------------------------------------- DWARF

function dwarfError(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

/**
 * Parse the .debug_line section (DWARF32, versions 2/3/4) into line rows
 * [{address,file,line,endSequence}] in program order. `file` is resolved
 * against the unit's include directories + file table (dir index 0 or a
 * missing directory leaves the file name as written); an out-of-range
 * file index yields file:null.
 *
 * Throws Error with .code:
 *   E_NO_DEBUG_LINE    no (or empty) .debug_line section
 *   E_DWARF64          DWARF64 unit (0xffffffff length escape)
 *   E_DWARF_VERSION    version other than 2, 3 or 4 (incl. DWARF v5)
 *   E_DWARF_TRUNCATED  unit/program extends past the section
 *   E_DWARF_OPCODE     unknown standard opcode without a length entry
 */
export function parseDebugLine(bytes, { allowPartial = false } = {}) {
  const v = view(bytes);
  const sections = sectionsFromView(v);
  const sec = sections.find((s) => s.name === '.debug_line');
  if (!sec || !sec.size) {
    throw dwarfError('E_NO_DEBUG_LINE', 'no .debug_line section in ELF');
  }
  const { dv, little } = v;
  const addrSize = v.is64 ? 8 : 4;
  const secStart = sec.offset;
  const secEnd = Math.min(sec.offset + sec.size, bytes.length);
  if (secStart >= secEnd) {
    throw dwarfError('E_NO_DEBUG_LINE', 'no .debug_line section in ELF');
  }

  const truncated = (what) =>
    dwarfError('E_DWARF_TRUNCATED', `.debug_line truncated while reading ${what}`);
  const byteAt = (pos, limit) => {
    if (pos < 0 || pos >= limit) throw truncated(`byte at ${pos}`);
    return bytes[pos];
  };
  const ulebAt = (pos, limit) => {
    let result = 0;
    let shift = 0;
    let p = pos;
    for (;;) {
      if (p >= limit) throw truncated('ULEB128');
      const b = bytes[p++];
      result += (b & 0x7f) * 2 ** shift;
      if ((b & 0x80) === 0) break;
      shift += 7;
      if (shift > 63) throw dwarfError('E_DWARF_TRUNCATED', '.debug_line ULEB128 too long');
    }
    return [result, p];
  };
  const slebAt = (pos, limit) => {
    let result = 0;
    let shift = 0;
    let p = pos;
    let b;
    do {
      if (p >= limit) throw truncated('SLEB128');
      b = bytes[p++];
      result += (b & 0x7f) * 2 ** shift;
      shift += 7;
      if (shift > 63) throw dwarfError('E_DWARF_TRUNCATED', '.debug_line SLEB128 too long');
    } while ((b & 0x80) !== 0);
    if ((b & 0x40) !== 0) result -= 2 ** shift;
    return [result, p];
  };
  const cstrAt = (pos, limit) => {
    let p = pos;
    while (p < limit && bytes[p] !== 0) p++;
    if (p >= limit) throw truncated('string');
    return [new TextDecoder().decode(bytes.subarray(pos, p)), p + 1];
  };
  const addrAt = (pos) => {
    let val = 0;
    if (little) {
      for (let i = addrSize - 1; i >= 0; i--) val = val * 256 + bytes[pos + i];
    } else {
      for (let i = 0; i < addrSize; i++) val = val * 256 + bytes[pos + i];
    }
    return val;
  };

  const rows = [];
  let skippedUnits = 0;
  let offset = secStart;
  while (offset < secEnd) {
    const unitStart = offset;
    if (secEnd - offset < 4) throw truncated('unit_length');
    const unitLen = dv.getUint32(offset, little);
    offset += 4;
    if (unitLen === 0xffffffff) {
      throw dwarfError('E_DWARF64', 'DWARF64 .debug_line is not supported (DWARF32 only)');
    }
    const unitEnd = unitStart + 4 + unitLen;
    if (unitEnd > secEnd) throw truncated('line program unit');
    if (unitLen < 2) throw truncated('version');
    const version = dv.getUint16(offset, little);
    offset += 2;
    if (version === 5 && allowPartial) {
      // Mixed-version sections are what real clang builds emit (e.g. RP2040:
      // most units v3/v4, some v5). Skip v5 units by their unit_length and
      // keep the v2-v4 rows; callers can see rows.skippedUnits.
      skippedUnits++;
      offset = unitEnd;
      continue;
    }
    if (version !== 2 && version !== 3 && version !== 4) {
      throw dwarfError(
        'E_DWARF_VERSION',
        `unsupported DWARF .debug_line version ${version} (only DWARF32 versions 2, 3 and 4 are supported)`,
      );
    }
    if (offset + 4 > unitEnd) throw truncated('header_length');
    const headerLen = dv.getUint32(offset, little);
    offset += 4;
    const headerEnd = offset + headerLen;
    if (headerEnd > unitEnd) throw truncated('line program header');

    // Header fields: maximum_operations_per_instruction exists only in DWARF4.
    let pos = offset;
    const minInstLen = byteAt(pos, headerEnd); pos++;
    const maxOps = version >= 4 ? byteAt(pos, headerEnd) : 1; if (version >= 4) pos++;
    const defaultIsStmt = byteAt(pos, headerEnd) !== 0; pos++;
    const lineBase = dv.getInt8(pos, little); pos++;
    const lineRange = byteAt(pos, headerEnd); pos++;
    const opcodeBase = byteAt(pos, headerEnd); pos++;
    const stdOpLengths = [];
    for (let i = 1; i < opcodeBase; i++) {
      stdOpLengths[i] = byteAt(pos, headerEnd); pos++;
    }

    const includeDirs = [];
    for (;;) {
      if (byteAt(pos, headerEnd) === 0) { pos++; break; }
      const [dir, next] = cstrAt(pos, headerEnd);
      includeDirs.push(dir);
      pos = next;
    }
    const files = [];
    for (;;) {
      if (byteAt(pos, headerEnd) === 0) { pos++; break; }
      const [name, afterName] = cstrAt(pos, headerEnd);
      let p = afterName;
      const [dirIndex, p1] = ulebAt(p, headerEnd);
      const [mtime, p2] = ulebAt(p1, headerEnd);
      const [length, p3] = ulebAt(p2, headerEnd);
      files.push({ name, dirIndex, mtime, length });
      pos = p3;
    }

    const resolveFile = (fileIndex) => {
      const entry = files[fileIndex - 1];
      if (!entry) return null;
      if (entry.name.startsWith('/')) return entry.name;
      const dir = entry.dirIndex === 0 ? '' : (includeDirs[entry.dirIndex - 1] ?? '');
      if (!dir || dir === '.') return entry.name;
      return `${dir.replace(/\/+$/, '')}/${entry.name}`;
    };

    const freshState = () => ({
      address: 0, line: 1, column: 0, file: 1,
      isStmt: defaultIsStmt, basicBlock: false,
      prologueEnd: false, epilogueBegin: false, isa: 0, discriminator: 0,
    });
    let state = freshState();
    const advancePc = (operationAdvance) => {
      let delta;
      if (maxOps === 1) delta = operationAdvance * minInstLen;
      else delta = minInstLen * Math.trunc((operationAdvance + (1 - maxOps)) / maxOps);
      state.address += delta;
    };
    const appendRow = (endSequence) => {
      rows.push({
        address: state.address,
        file: resolveFile(state.file),
        line: state.line,
        endSequence: !!endSequence,
      });
    };
    const afterAppend = () => {
      state.discriminator = 0;
      state.basicBlock = false;
      state.prologueEnd = false;
      state.epilogueBegin = false;
    };

    pos = headerEnd;
    while (pos < unitEnd) {
      const opcode = bytes[pos++];
      if (opcode === 0) {
        // Extended opcode: ULEB length + sub-opcode + operands.
        const [extLen, afterLen] = ulebAt(pos, unitEnd);
        const extEnd = afterLen + extLen;
        if (extLen < 1 || extEnd > unitEnd) throw truncated('extended opcode');
        const sub = bytes[afterLen];
        let p = afterLen + 1;
        if (sub === 1) { // DW_LNE_end_sequence
          appendRow(true);
          state = freshState();
        } else if (sub === 2) { // DW_LNE_set_address
          if (p + addrSize > extEnd) throw truncated('set_address');
          state.address = addrAt(p);
        } else if (sub === 3) { // DW_LNE_define_file
          const [name, n1] = cstrAt(p, extEnd);
          const [dirIndex, n2] = ulebAt(n1, extEnd);
          const [mtime, n3] = ulebAt(n2, extEnd);
          const [length] = ulebAt(n3, extEnd);
          files.push({ name, dirIndex, mtime, length });
        } else if (sub === 4) { // DW_LNE_set_discriminator
          const [disc] = ulebAt(p, extEnd);
          state.discriminator = disc;
        }
        // Unknown extended opcodes: skip by length.
        pos = extEnd;
      } else if (opcode < opcodeBase) {
        switch (opcode) {
          case 1: // DW_LNS_copy
            appendRow(false);
            afterAppend();
            break;
          case 2: { // DW_LNS_advance_pc
            const [opAdvance, next] = ulebAt(pos, unitEnd);
            pos = next;
            advancePc(opAdvance);
            break;
          }
          case 3: { // DW_LNS_advance_line
            const [lineAdvance, next] = slebAt(pos, unitEnd);
            pos = next;
            state.line += lineAdvance;
            break;
          }
          case 4: { // DW_LNS_set_file
            const [file, next] = ulebAt(pos, unitEnd);
            pos = next;
            state.file = file;
            break;
          }
          case 5: { // DW_LNS_set_column
            const [column, next] = ulebAt(pos, unitEnd);
            pos = next;
            state.column = column;
            break;
          }
          case 6: // DW_LNS_negate_stmt
            state.isStmt = !state.isStmt;
            break;
          case 7: // DW_LNS_set_basic_block
            state.basicBlock = true;
            break;
          case 8: // DW_LNS_const_add_pc
            advancePc(opcodeBase - 1);
            break;
          case 9: { // DW_LNS_fixed_advance_pc
            if (pos + 2 > unitEnd) throw truncated('fixed_advance_pc');
            state.address += dv.getUint16(pos, little);
            pos += 2;
            break;
          }
          case 10: // DW_LNS_set_prologue_end
            state.prologueEnd = true;
            break;
          case 11: // DW_LNS_set_epilogue_begin
            state.epilogueBegin = true;
            break;
          case 12: { // DW_LNS_set_isa
            const [isa, next] = ulebAt(pos, unitEnd);
            pos = next;
            state.isa = isa;
            break;
          }
          default: {
            // Unknown standard opcode: skip the operand count the
            // header declares for it (read as ULEB128s).
            const operandCount = stdOpLengths[opcode];
            if (operandCount === undefined) {
              throw dwarfError('E_DWARF_OPCODE', `unknown .debug_line standard opcode ${opcode} with no declared operand count`);
            }
            for (let i = 0; i < operandCount; i++) {
              const [, next] = ulebAt(pos, unitEnd);
              pos = next;
            }
            break;
          }
        }
      } else {
        // Special opcode: combines PC and line advance.
        const adjusted = opcode - opcodeBase;
        if (lineRange === 0) throw truncated('special opcode with line_range 0');
        const operationAdvance = Math.floor(adjusted / lineRange);
        state.line += lineBase + (adjusted % lineRange);
        advancePc(operationAdvance);
        appendRow(false);
        afterAppend();
      }
    }
    offset = unitEnd;
  }
  if (skippedUnits) {
    rows.skippedUnits = skippedUnits;
    rows.partial = true;
  }
  return rows;
}

/**
 * Map hex addresses found in pasted text (in order) to line rows.
 * Each address resolves to the nearest row with address <= pc inside its
 * line sequence (pc must be < the sequence's end_sequence address when
 * the sequence has one); on ties the highest such address, then the
 * latest row, wins. Unresolved addresses get file:null, line:null.
 * @returns {Array<{pc:string,file:string|null,line:number|null}>}
 */
/**
 * Symbol-table fallback for ELFs with no usable DWARF line program (AVR plan
 * ELFs carry none): resolve each pasted address to a function symbol + offset.
 * A symbol with a size range wins; otherwise the nearest preceding function
 * is reported with its offset. Thumb addresses (odd pc) are retried masked.
 * @returns {Array<{pc:string,symbol:string|null,offset:number|null,section:string|null}>}
 */
export function decodeBacktraceSymbols(text, symbolsInput) {
  const symbols = (Array.isArray(symbolsInput) ? symbolsInput : [])
    .filter((s) => s && typeof s.value === 'number' && s.size !== undefined)
    .sort((a, b) => a.value - b.value);
  const str = text == null ? '' : String(text);
  const found = [...str.matchAll(/0x[0-9a-fA-F]+/g)];
  return found.map((m) => {
    const raw = parseInt(m[0], 16);
    const pc = `0x${raw.toString(16)}`;
    const attempt = (pcNum) => {
      let ranged = null;
      let nearest = null;
      for (const s of symbols) {
        if (s.type && s.type !== 'FUNC' && s.type !== 'NOTYPE') continue;
        if (!s.size) continue;
        if (pcNum >= s.value && pcNum < s.value + s.size) { ranged = s; break; }
        if (s.value <= pcNum) nearest = s;
      }
      const sym = ranged ?? nearest;
      return sym
        ? { pc, symbol: sym.name, offset: pcNum - sym.value, section: sym.sectionName ?? null }
        : { pc, symbol: null, offset: null, section: null };
    };
    let r = attempt(raw);
    if (!r.symbol && raw > 0) r = attempt(raw & ~1); // Thumb bit
    return r;
  });
}

export function decodeBacktrace(text, rowsInput) {
  const rows = Array.isArray(rowsInput) ? rowsInput : [];
  const str = text == null ? '' : String(text);
  const found = [...str.matchAll(/0x[0-9a-fA-F]+/g)];

  // Partition into sequences terminated by endSequence rows. Hand-made
  // rows without endSequence flags form a single unterminated sequence.
  const sequences = [];
  let current = { searchRows: [], endAddress: undefined };
  for (const row of rows) {
    if (!row || row.address == null) continue;
    const address = typeof row.address === 'bigint' ? Number(row.address) : row.address;
    if (typeof address !== 'number' || !Number.isFinite(address)) continue;
    if (row.endSequence) {
      current.endAddress = address;
      sequences.push(current);
      current = { searchRows: [], endAddress: undefined };
    } else {
      current.searchRows.push({
        address,
        file: row.file ?? null,
        line: row.line ?? null,
      });
    }
  }
  if (current.searchRows.length) sequences.push(current);

  return found.map((m) => {
    const pcNum = parseInt(m[0], 16);
    const pc = `0x${pcNum.toString(16)}`;
    let best = null;
    for (const seq of sequences) {
      const arr = seq.searchRows;
      // Binary search: upper bound of pc, take the row just below it
      // (the last row wins among rows sharing that address).
      let lo = 0;
      let hi = arr.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (arr[mid].address <= pcNum) lo = mid + 1;
        else hi = mid;
      }
      const idx = lo - 1;
      if (idx < 0) continue;
      if (seq.endAddress !== undefined && pcNum >= seq.endAddress) continue;
      const cand = arr[idx];
      if (!best || cand.address >= best.address) best = cand;
    }
    return best
      ? { pc, file: best.file ?? null, line: best.line ?? null }
      : { pc, file: null, line: null };
  });
}
