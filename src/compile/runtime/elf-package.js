// Pure-JS post-link packaging. Replaces the wasm llvm-objcopy step, which the
// reference WASI host cannot run ("Function not implemented"). These writers
// consume ONLY a successfully linked ELF; a failed build produces no bytes.
// No engine run, no L2, no ready claim.

const SHT_NOBITS = 8;
const SHF_ALLOC = 2;
const PT_LOAD = 1;

function view(bytes) {
  if (!(bytes instanceof Uint8Array)) throw new Error('ELF bytes must be Uint8Array');
  if (bytes.length < 52) throw new Error('ELF too short');
  if (bytes[0] !== 0x7f || bytes[1] !== 0x45 || bytes[2] !== 0x4c || bytes[3] !== 0x46) {
    throw new Error('not an ELF file (bad magic)');
  }
  const cls = bytes[4];
  if (cls !== 1 && cls !== 2) throw new Error('bad ELF class byte');
  const endian = bytes[5] === 2 ? 'big' : 'little';
  return { bytes, cls, endian, dv: new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength) };
}
const u16 = (v, o) => v.dv.getUint16(o, v.endian === 'little');
const u32 = (v, o) => v.dv.getUint32(o, v.endian === 'little');
const u64 = (v, o) => {
  const lo = u32(v, o), hi = u32(v, o + 4);
  return v.endian === 'little' ? lo + hi * 0x100000000 : hi + lo * 0x100000000;
};

export function parseELF(bytes) {
  const v = view(bytes);
  const elf64 = v.cls === 2;
  const is64 = (x) => elf64 && x > 0xffffffff;
  const sections = [];
  const shoff = elf64 ? Number(u64(v, 40)) : u32(v, 32);
  const shentsize = elf64 ? u16(v, 58) : u16(v, 46);
  const shnum = elf64 ? u16(v, 60) : u16(v, 48);
  if (shoff && shentsize >= (elf64 ? 64 : 40) && shoff + shnum * shentsize <= bytes.length) {
    for (let i = 0; i < shnum; i++) {
      const o = shoff + i * shentsize;
      if (elf64) {
        sections.push({
          nameOff: u32(v, o), type: u32(v, o + 4), flags: Number(u64(v, o + 8)),
          addr: Number(u64(v, o + 16)), offset: Number(u64(v, o + 24)), size: Number(u64(v, o + 32)),
        });
      } else {
        sections.push({
          nameOff: u32(v, o), type: u32(v, o + 4), flags: u32(v, o + 8),
          addr: u32(v, o + 12), offset: u32(v, o + 16), size: u32(v, o + 20),
        });
      }
    }
  }
  const segments = [];
  const phoff = elf64 ? Number(u64(v, 32)) : u32(v, 28);
  const phentsize = elf64 ? u16(v, 54) : u16(v, 42);
  const phnum = elf64 ? u16(v, 56) : u16(v, 44);
  if (phoff && phentsize >= (elf64 ? 56 : 32) && phoff + phnum * phentsize <= bytes.length) {
    for (let i = 0; i < phnum; i++) {
      const o = phoff + i * phentsize;
      if (elf64) {
        segments.push({
          type: u32(v, o), offset: Number(u64(v, o + 8)), vaddr: Number(u64(v, o + 16)),
          paddr: Number(u64(v, o + 24)), filesz: Number(u64(v, o + 32)), memsz: Number(u64(v, o + 40)),
        });
      } else {
        segments.push({
          type: u32(v, o), offset: u32(v, o + 4), vaddr: u32(v, o + 8),
          paddr: u32(v, o + 12), filesz: u32(v, o + 16), memsz: u32(v, o + 20),
        });
      }
    }
  }
  return { sections, segments, endian: v.endian, cls: v.cls, bytes };
}

/** Only flash-backed, allocated sections — never RAM LOAD gaps or .bss.
 *
 * AVR/STM32 `.data` has a RAM VMA (0x800100 / 0x2000xxxx) and a flash LMA.
 * The sketch's initialized globals and string literals live there, so the
 * load image must be emitted at the LMA (what avr-gcc/objcopy write), never
 * skipped and never written to the RAM address. The LMA comes from the
 * PT_LOAD segment that covers the section.
 */
function sectionLoadAddress(elf, s) {
  for (const seg of elf.segments) {
    if (seg.type !== PT_LOAD || !seg.filesz) continue;
    if (s.addr >= seg.vaddr && s.addr + s.size <= seg.vaddr + seg.filesz) {
      return seg.paddr + (s.addr - seg.vaddr);
    }
  }
  return null;
}

export function flashSections(elf, { ramBase, flashBase = 0 }) {
  const out = [];
  for (const s of elf.sections) {
    if (!(s.flags & SHF_ALLOC) || s.type === SHT_NOBITS || !s.size) continue;
    let address = s.addr;
    if (ramBase !== undefined && s.addr >= ramBase) {
      const lma = sectionLoadAddress(elf, s);
      // No PT_LOAD copy means there is no flash image for this section
      // (e.g. .eeprom); a RAM address must never be emitted into flash.
      if (lma === null) continue;
      address = lma;
    }
    if (ramBase !== undefined && address >= ramBase) continue;
    if (flashBase !== undefined && address < flashBase) continue;
    if (s.offset + s.size > elf.bytes.length) throw new Error(`section out of ELF bounds at 0x${s.addr.toString(16)}`);
    out.push({ address, bytes: elf.bytes.subarray(s.offset, s.offset + s.size) });
  }
  out.sort((a, b) => a.address - b.address);
  if (!out.length) throw new Error('no flash-backed allocated sections in ELF');
  return out;
}

/** Section-scoped binary (gaps zero-filled) for AVR / STM32. */
export function binaryImage(sections) {
  const base = sections[0].address;
  let end = base;
  for (const s of sections) end = Math.max(end, s.address + s.bytes.length);
  if (end - base > 64 * 1024 * 1024) throw new Error('binary image exceeds 64 MiB sanity bound');
  const out = new Uint8Array(end - base);
  for (const s of sections) out.set(s.bytes, s.address - base);
  return { bytes: out, baseAddress: base };
}

function hexRecord(type, address, data) {
  const len = data.length;
  const out = new Uint8Array(5 + len);
  out[0] = len; out[1] = (address >> 8) & 0xff; out[2] = address & 0xff; out[3] = type;
  out.set(data, 4);
  let sum = 0;
  for (const b of out.subarray(0, 4 + len)) sum += b;
  out[4 + len] = (-sum) & 0xff;
  let line = ':';
  for (const b of out) line += b.toString(16).padStart(2, '0').toUpperCase();
  return line;
}

/** Intel HEX with correct extended linear address (type 04) records. */
export function intelHex(sections) {
  const lines = [];
  let upper = -1;
  for (const s of sections) {
    let off = 0;
    while (off < s.bytes.length) {
      const addr = s.address + off;
      const hi = (addr >>> 16) & 0xffff;
      const lo = addr & 0xffff;
      if (hi !== upper) {
        lines.push(hexRecord(4, 0, new Uint8Array([(hi >> 8) & 0xff, hi & 0xff])));
        upper = hi;
      }
      const n = Math.min(16, s.bytes.length - off, 0x10000 - lo);
      lines.push(hexRecord(0, lo, s.bytes.subarray(off, off + n)));
      off += n;
    }
  }
  lines.push(hexRecord(1, 0, new Uint8Array(0)));
  return { bytes: new TextEncoder().encode(lines.join('\n') + '\n'), lines: lines.length };
}

/** RP2040 UF2: 256-byte payload blocks, 512-byte blocks, family id 0xe48bff56. */
export function uf2Image(elf, { familyId = 0xe48bff56, boot2 = null, flashBase = 0x10000000 } = {}) {
  const chunks = [];
  if (boot2?.byteLength) chunks.push({ address: flashBase, bytes: new Uint8Array(boot2) });
  for (const seg of elf.segments) {
    if (seg.type !== PT_LOAD || !seg.filesz) continue;
    if (seg.paddr < 0x10000000 || seg.paddr >= 0x20000000) continue;
    if (seg.offset + seg.filesz > elf.bytes.length) throw new Error('PT_LOAD segment out of ELF bounds');
    chunks.push({ address: seg.paddr, bytes: elf.bytes.subarray(seg.offset, seg.offset + seg.filesz) });
  }
  if (!chunks.length) throw new Error('no flash PT_LOAD segments for UF2');
  // Coalesce every flash chunk into ONE contiguous address span, filling
  // gaps with zeros. Emitting a padded 256-byte window per PT_LOAD makes
  // later sections overlap the previous zero padding (non-monotonic blocks);
  // the RP2040 bootrom consumes a monotonic flash image, and pico-emu's UF2
  // loader does not repair that, so such an image boots nothing.
  let start = Infinity;
  let end = 0;
  for (const c of chunks) {
    start = Math.min(start, c.address);
    end = Math.max(end, c.address + c.bytes.length);
  }
  const image = new Uint8Array(end - start);
  for (const c of chunks) image.set(c.bytes, c.address - start);
  const blocks = [];
  for (let off = 0; off < image.length; off += 256) {
    const payload = new Uint8Array(256);
    payload.set(image.subarray(off, off + 256));
    blocks.push({ address: start + off, payload });
  }
  const out = new Uint8Array(blocks.length * 512);
  const dv = new DataView(out.buffer);
  blocks.forEach((b, i) => {
    const o = i * 512;
    dv.setUint32(o, 0x0a324655, true);
    dv.setUint32(o + 4, 0x9e5d5157, true);
    dv.setUint32(o + 8, 0x00002000, true); // family id present
    dv.setUint32(o + 12, b.address, true);
    dv.setUint32(o + 16, 256, true);
    dv.setUint32(o + 20, i, true);
    dv.setUint32(o + 24, blocks.length, true);
    dv.setUint32(o + 28, familyId, true);
    out.set(b.payload, o + 32);
    // Final magic lives at byte 508 (32-byte header + 476-byte payload).
    // Writing it at 476 corrupts the payload tail and leaves the block
    // terminator zero, which the RP2040 bootrom rejects.
    dv.setUint32(o + 508, 0x0ab16f30, true);
  });
  return { bytes: out, blocks: blocks.length, familyId: familyId.toString(16) };
}

/** Dispatch by family. Never emits from a failed/empty ELF. */
export function packageELF(bytes, family, opts = {}) {
  const elf = parseELF(bytes);
  if (family === 'avr' || family === 'stm32') {
    const ramBase = family === 'avr' ? 0x800000 : 0x20000000;
    const flashBase = family === 'stm32' ? 0x08000000 : 0;
    const secs = flashSections(elf, { ramBase, flashBase });
    if (family === 'avr' && opts.intelHex !== false) {
      const hex = intelHex(secs);
      return { kind: 'hex', name: 'firmware.hex', ...hex };
    }
    const bin = binaryImage(secs);
    return { kind: 'bin', name: 'firmware.bin', ...bin };
  }
  if (family === 'rp2040') {
    const uf2 = uf2Image(elf, opts);
    return { kind: 'uf2', name: 'firmware.uf2', ...uf2 };
  }
  throw new Error(`no JS packaging writer for family ${family} (ELF kept)`);
}
