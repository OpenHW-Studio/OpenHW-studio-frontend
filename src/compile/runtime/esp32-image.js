// Browser port of main packs/esp-image.mjs + packs/esp-merge.mjs (esptool 5.3.0
// compatible). Consumes only unmodified ELF bytes and hash-pinned pack blobs.
// No engine run, no L2, no ready claim.

const ESP_CHECKSUM_MAGIC = 0xef;
const SEG_HEADER_LEN = 8;
const IROM_ALIGN = 0x10000;
const SHA256_LEN = 32;
const CHIPS = {
  classic: { chipId: 0, drom: [0x3f400000, 0x3f800000], irom: [0x400d0000, 0x40400000], workaround: true, bootloader: 0x1000 },
  c3: { chipId: 5, drom: [0x3c000000, 0x3c800000], irom: [0x42000000, 0x42800000], workaround: false, bootloader: 0x0000 },
  // Harvested from pinned esptool 5.3.0 target classes + real flash_args;
  // provenance in eval/s3-c6-image.json (collected from board-extra worktree).
  s3: { chipId: 9, drom: [0x3c000000, 0x3e000000], irom: [0x42000000, 0x44000000], workaround: false, bootloader: 0x0000 },
  c6: { chipId: 13, drom: [0x42800000, 0x43000000], irom: [0x42000000, 0x42800000], workaround: false, bootloader: 0x0000,
    flashFreq: { '80m': 0x0, '40m': 0x0, '20m': 0x2 } },
};
const FLASH_MODE = { qio: 0, qout: 1, dio: 2, dout: 3 };
const FLASH_SIZE = { '1MB': 0x00, '2MB': 0x10, '4MB': 0x20, '8MB': 0x30, '16MB': 0x40, '32MB': 0x50, '64MB': 0x60, '128MB': 0x70 };
const FLASH_FREQ = { '40m': 0x0, '26m': 0x1, '20m': 0x2, '80m': 0xf };
const MEMORY_MAP = [
  [0x00000000, 0x00010000, 'PADDING'], [0x3f400000, 0x3f800000, 'DROM'],
  [0x3f800000, 0x3fc00000, 'EXTRAM_DATA'], [0x3ff80000, 0x3ff82000, 'RTC_DRAM'],
  [0x3ff90000, 0x40000000, 'BYTE_ACCESSIBLE'], [0x3ffae000, 0x40000000, 'DRAM'],
  [0x3ffe0000, 0x3ffffffc, 'DIRAM_DRAM'], [0x40000000, 0x40070000, 'IROM'],
  [0x40070000, 0x40078000, 'CACHE_PRO'], [0x40078000, 0x40080000, 'CACHE_APP'],
  [0x40080000, 0x400a0000, 'IRAM'], [0x400a0000, 0x400bfffc, 'DIRAM_IRAM'],
  [0x400c0000, 0x400c2000, 'RTC_IRAM'], [0x400d0000, 0x40400000, 'IROM'],
  [0x50000000, 0x50002000, 'RTC_DATA'],
];
const enc = new TextEncoder();
const dec = new TextDecoder('latin1');
const concat = (parts) => {
  let n = 0; for (const p of parts) n += p.length;
  const out = new Uint8Array(n); let off = 0;
  for (const p of parts) { out.set(p, off); off += p.length; }
  return out;
};
const zeros = (n, fill = 0) => new Uint8Array(n).fill(fill);
const u32 = (b, o) => new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(o, true);
const u16 = (b, o) => new DataView(b.buffer, b.byteOffset, b.byteLength).getUint16(o, true);
const str = (b, from, to) => dec.decode(b.subarray(from, to)).replace(/\0.*$/, '');
export async function sha256Hex(bytes) {
  const d = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(d)].map(x => x.toString(16).padStart(2, '0')).join('');
}
const shaBytes = async (bytes) => new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes));

const isFlashAddr = (a, chip) =>
  (a >= chip.drom[0] && a < chip.drom[1]) || (a >= chip.irom[0] && a < chip.irom[1]);
const memoryType = (a) => MEMORY_MAP.filter(([lo, hi]) => a >= lo && a < hi).map(x => x[2]);
const pad4 = (b) => b.length % 4 ? concat([b, zeros(4 - b.length % 4)]) : b;

function parseELF(buf, useSegments = false) {
  if (buf.length < 0x34 || str(buf, 1, 4) !== 'ELF') throw new Error('not an ELF file');
  const machine = u16(buf, 0x12);
  if (machine !== 0x5e && machine !== 0xf3) throw new Error(`not Xtensa/RISCV ELF (e_machine=${machine})`);
  const entry = u32(buf, 0x18);
  const phoff = u32(buf, 0x1c), shoff = u32(buf, 0x20);
  const phnum = u16(buf, 0x2c), shentsize = u16(buf, 0x2e);
  const shnum = u16(buf, 0x30), shstrndx = u16(buf, 0x32);
  if (shentsize !== 0x28) throw new Error(`bad e_shentsize ${shentsize}`);
  if (useSegments) {
    const out = [];
    for (let i = 0; i < phnum; i++) {
      const o = phoff + i * 0x20, type = u32(buf, o);
      const off = u32(buf, o + 4), lma = u32(buf, o + 12), size = u32(buf, o + 16);
      if (type !== 1 || lma === 0 || size === 0) continue;
      out.push({ name: 'PHDR', addr: lma, data: pad4(buf.slice(off, off + size)) });
    }
    return { entry, segments: out };
  }
  const sh = [];
  for (let i = 0; i < shnum; i++) {
    const o = shoff + i * 0x28;
    sh.push({ nameOff: u32(buf, o), type: u32(buf, o + 4), addr: u32(buf, o + 12),
      off: u32(buf, o + 16), size: u32(buf, o + 20), align: u32(buf, o + 32) });
  }
  const stable = sh[shstrndx];
  if (!stable || stable.type !== 3) throw new Error('no STRTAB');
  const strtab = buf.subarray(stable.off, stable.off + stable.size);
  const nameAt = (n) => {
    let end = n; while (end < strtab.length && strtab[end] !== 0) end++;
    return dec.decode(strtab.subarray(n, end));
  };
  const PROG = new Set([1, 14, 15, 16]);
  const out = [];
  for (const s of sh) {
    if (s.addr === 0 || s.size === 0 || !PROG.has(s.type)) continue;
    out.push({ name: nameAt(s.nameOff), addr: s.addr, data: pad4(buf.slice(s.off, s.off + s.size)) });
  }
  return { entry, segments: out };
}

function mergeAdjacent(segments) {
  if (!segments.length) return segments;
  const out = [];
  for (let i = segments.length - 1; i > 0; i--) {
    const elem = segments[i - 1], next = segments[i];
    if (JSON.stringify(memoryType(elem.addr)) === JSON.stringify(memoryType(next.addr))
      && next.addr === elem.addr + elem.data.length) elem.data = concat([elem.data, next.data]);
    else out.unshift(next);
  }
  out.unshift(segments[0]);
  return out;
}

/** ELF -> 0xE9 ESP app image with SHA256 at 0xb0 and segment checksum. */
export async function makeEspImage(elf, opts = {}) {
  const chip = CHIPS[opts.chip ?? 'classic'];
  if (!chip) throw new Error(`unknown chip ${opts.chip}`);
  const flashMode = FLASH_MODE[opts.flashMode ?? 'dio'];
  const freqName = opts.flashFreq ?? '80m';
  const flashSizeFreq = FLASH_SIZE[opts.flashSize ?? '4MB'] + (chip.flashFreq?.[freqName] ?? FLASH_FREQ[freqName]);
  if (flashMode === undefined || flashSizeFreq === undefined) throw new Error('bad flash mode/size/freq');
  const patchAt = opts.elfSha256Offset ?? 0xb0;
  const appendDigest = opts.appendDigest !== false;
  const { entry, segments: all } = parseELF(elf);
  const segments = mergeAdjacent(all);
  if (segments.length > 16) throw new Error(`segment count ${segments.length} > 16`);

  const header = zeros(24);
  header[0] = 0xe9; header[2] = flashMode; header[3] = flashSizeFreq;
  new DataView(header.buffer).setUint32(4, entry >>> 0, true);
  header[8] = 0xee;
  new DataView(header.buffer).setUint16(12, chip.chipId, true);
  new DataView(header.buffer).setUint16(17, 0xffff, true);
  header[23] = appendDigest ? 1 : 0;

  const chunks = [header];
  let pos = header.length;
  let checksum = ESP_CHECKSUM_MAGIC;
  let totalSegments = 0;
  const add = (b) => { chunks.push(b); pos += b.length; };
  const elfSha = await shaBytes(elf);
  function maybePatch(data) {
    if (!(pos <= patchAt && patchAt < pos + data.length)) return data;
    const patchOffset = patchAt - pos;
    if (patchOffset < SEG_HEADER_LEN || patchOffset + SHA256_LEN > data.length) {
      throw new Error('cannot place SHA256 digest on segment boundary');
    }
    const o = patchOffset - SEG_HEADER_LEN;
    for (let i = 0; i < SHA256_LEN; i++) if (data[o + i] !== 0) throw new Error('ELF SHA256 target is not zero');
    const out = data.slice();
    out.set(elfSha, o);
    return out;
  }
  function saveSegment(addr, data) {
    data = maybePatch(data);
    const h = zeros(SEG_HEADER_LEN);
    const dv = new DataView(h.buffer);
    dv.setUint32(0, addr >>> 0, true); dv.setUint32(4, data.length, true);
    add(h); add(data);
    for (const b of data) checksum ^= b;
    totalSegments++;
  }
  function saveFlashSegment(seg) {
    let data = seg.data;
    if (chip.workaround) {
      const remainder = (pos + data.length + SEG_HEADER_LEN) % IROM_ALIGN;
      if (remainder < 0x24) data = concat([data, zeros(0x24 - remainder)]);
    }
    saveSegment(seg.addr, data);
  }
  function alignmentPad(addr) {
    const alignPast = (addr % IROM_ALIGN) - SEG_HEADER_LEN;
    let pad = (IROM_ALIGN - (pos % IROM_ALIGN)) + alignPast;
    if (pad === 0 || pad === IROM_ALIGN) return 0;
    pad -= SEG_HEADER_LEN;
    if (pad < 0) pad += IROM_ALIGN;
    return pad;
  }

  const flash = segments.filter(s => isFlashAddr(s.addr, chip)).map(s => ({ ...s })).sort((a, b) => a.addr - b.addr);
  const ram = segments.filter(s => !isFlashAddr(s.addr, chip)).map(s => ({ ...s })).sort((a, b) => a.addr - b.addr);
  const appdesc = flash.findIndex(s => s.name.includes('.flash.appdesc'));
  if (appdesc > 0) flash.unshift(flash.splice(appdesc, 1)[0]);
  const bootdesc = ram.findIndex(s => s.name.includes('.dram0.bootdesc'));
  if (bootdesc > 0) ram.unshift(ram.splice(bootdesc, 1)[0]);
  for (let i = 1; i < flash.length; i++) {
    if (Math.floor(flash[i].addr / IROM_ALIGN) === Math.floor(flash[i - 1].addr / IROM_ALIGN)) {
      throw new Error(`two flash segments in the same 64KB mapping`);
    }
  }
  while (flash.length) {
    const seg = flash[0], pad = alignmentPad(seg.addr);
    if (pad > 0) {
      if (ram.length && pad > SEG_HEADER_LEN) {
        const first = ram[0], padAddr = first.addr, piece = first.data.subarray(0, pad);
        first.addr += pad; first.data = first.data.subarray(pad);
        if (first.data.length === 0) ram.shift();
        saveSegment(padAddr, piece);
      } else saveSegment(0, zeros(pad));
    } else {
      if ((pos + SEG_HEADER_LEN) % IROM_ALIGN !== seg.addr % IROM_ALIGN) {
        throw new Error(`flash segment alignment failed at 0x${seg.addr.toString(16)}`);
      }
      saveFlashSegment(seg); flash.shift();
    }
  }
  for (const seg of ram) saveSegment(seg.addr, seg.data);
  const align = 15 - (pos % 16);
  if (align) add(zeros(align));
  add(new Uint8Array([checksum]));
  const imageLength = pos;
  const image = concat(chunks);
  image[1] = totalSegments;
  if (!appendDigest) return image;
  const digest = await shaBytes(image.subarray(0, imageLength));
  const withDigest = concat([image, digest]);
  if (opts.padToSize) {
    const rem = withDigest.length % opts.padToSize;
    if (rem) return concat([withDigest, zeros(opts.padToSize - rem, 0xff)]);
  }
  return withDigest;
}

/** esptool merge-bin compatible: 0xff gaps, 4 MB default, board offsets. */
export function mergeEspImage(blobs, chipName, padToSize = 4 * 1024 * 1024, extra = []) {
  const chip = CHIPS[chipName];
  if (!chip) throw new Error(`unknown chip ${chipName}`);
  const pairs = [
    [chip.bootloader, blobs.bootloader], [0x8000, blobs.partitions],
    [0xe000, blobs.bootApp0], [0x10000, blobs.app],
  ];
  for (const e of extra) {
    if (!Number.isInteger(e.offset) || e.offset < 0 || !e.bytes?.length) {
      throw new Error(`E_NO_FS_WRITER: invalid extra blob at 0x${e.offset}`);
    }
    pairs.push([e.offset, e.bytes]);
  }
  const end = Math.max(padToSize, ...pairs.map(([off, b]) => off + b.length));
  const image = zeros(end, 0xff);
  const placed = [];
  for (const [off, b] of pairs) {
    if (off + b.length > end) throw new Error('blob overflows merged image');
    image.set(b, off);
    placed.push(`0x${off.toString(16)} ${b.length} B`);
  }
  return { bytes: image, placed };
}
