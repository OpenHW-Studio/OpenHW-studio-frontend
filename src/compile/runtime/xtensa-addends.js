/**
 * xtensa-addends.js — repair the one place where GNU ld and lld disagree about
 * Xtensa relocation semantics before ld.lld sees the object.
 *
 * Xtensa GCC (crosstool-NG esp-14.2.0, the toolchain that builds the pinned
 * packs) emits R_XTENSA_32 relocations whose addend lives in the literal-pool
 * WORD, not in r_addend, even though the relocation section is SHT_RELA.
 * bfd's Xtensa backend applies that in-place value ("partial_inplace"); lld's
 * generic RELA path uses r_addend only, so every `symbol + offset` literal
 * links as `symbol`. Example from the real S3 core pack
 * (sleep_modes.c.obj):
 *
 *   .literal.esp_sleep_sub_mode_force_disable
 *     0: 00000030   R_XTENSA_32 .data.s_config     (r_addend = 0)
 *
 *   GNU ld → 0x3fc930b0 (s_config + 0x30)   lld → 0x3fc93080 (s_config)
 *
 * The repair is byte-preserving: for every R_XTENSA_32 with a nonzero slot
 * word, r_addend += slot and the slot is zeroed. That is exactly the value
 * bfd computes, so GNU ld and lld then agree, and no symbol, section or size
 * changes — archives stay valid and hash-neutral in structure.
 *
 * Only EM_XTENSA (94) little-endian RELA objects are touched; AVR, ARM,
 * RISC-V and RISC-V RELA objects pass through untouched.
 */

const EM_XTENSA = 94;
const SHT_RELA = 4;
const R_XTENSA_32 = 1;
const ELF_MAGIC = 0x464c457f;

/** Patch one ELF object in place. Returns the number of repaired relocations. */
export function repairXtensaObject(bytes, start = 0, end = bytes.byteLength) {
  if (end - start < 52) return 0;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(start, true) !== ELF_MAGIC) return 0;
  if (bytes[start + 4] !== 1 || bytes[start + 5] !== 1) return 0; // ELF32 LE
  if (view.getUint16(start + 18, true) !== EM_XTENSA) return 0;
  const shoff = view.getUint32(start + 32, true);
  const shentsize = view.getUint16(start + 46, true);
  const shnum = view.getUint16(start + 48, true);
  if (shoff + shnum * shentsize > end - start) return 0;
  const sections = [];
  for (let i = 0; i < shnum; i++) {
    const o = start + shoff + i * shentsize;
    sections.push({
      type: view.getUint32(o + 4, true),
      flags: view.getUint32(o + 8, true),
      offset: view.getUint32(o + 16, true),
      size: view.getUint32(o + 20, true),
      info: view.getUint32(o + 28, true),
      entsize: view.getUint32(o + 36, true),
    });
  }
  let repaired = 0;
  for (const rel of sections) {
    if (rel.type !== SHT_RELA) continue;
    if (rel.info >= sections.length) continue;
    if (rel.offset + rel.size > end - start) continue;
    const target = sections[rel.info];
    // Only allocated literal pools reach the image. `.xt.lit` / `.xt.prop` are
    // relaxation metadata with the same in-place pattern; they stay untouched so
    // their driver semantics are unchanged.
    if ((target.flags & 0x2) === 0) continue;
    const step = rel.entsize || 12;
    for (let o = start + rel.offset; o + 12 <= start + rel.offset + rel.size; o += step) {
      if ((view.getUint32(o + 4, true) & 0xff) !== R_XTENSA_32) continue;
      const loc = start + target.offset + view.getUint32(o, true);
      if (loc + 4 > end || loc + 4 > start + target.offset + target.size) continue;
      const inPlace = view.getUint32(loc, true);
      if (inPlace === 0) continue;
      view.setUint32(o + 8, (view.getInt32(o + 8, true) + inPlace) >>> 0, true);
      view.setUint32(loc, 0, true);
      repaired++;
    }
  }
  return repaired;
}

/** Walk a `.a` archive in place, repairing every Xtensa member. */
export function repairXtensaArchive(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = '!<arch>\n';
  if (bytes.byteLength < 8) return 0;
  for (let i = 0; i < 8; i++) if (bytes[i] !== magic.charCodeAt(i)) return 0;
  let off = 8;
  let repaired = 0;
  while (off + 60 <= bytes.byteLength) {
    let size = 0;
    for (let i = 0; i < 10; i++) {
      const c = bytes[off + 48 + i];
      if (c === 32) continue;
      if (c < 48 || c > 57) { size = NaN; break; }
      size = size * 10 + (c - 48);
    }
    if (!Number.isFinite(size) || off + 60 + size > bytes.byteLength) break;
    // Member names can be `/12` long-name references, so classify by content.
    if (size >= 20 && view.getUint32(off + 60, true) === ELF_MAGIC) {
      repaired += repairXtensaObject(bytes, off + 60, off + 60 + size);
    }
    off += 60 + size + (size % 2);
  }
  return repaired;
}

export function looksLikeArchive(bytes) {
  if (!bytes || bytes.byteLength < 8) return false;
  return bytes[0] === 0x21 && bytes[1] === 0x3c && bytes[2] === 0x61 && bytes[3] === 0x72;
}

export function looksLikeElf(bytes) {
  if (!bytes || bytes.byteLength < 20) return false;
  return bytes[0] === 0x7f && bytes[1] === 0x45 && bytes[2] === 0x4c && bytes[3] === 0x46;
}

/** Repair a pack's file map in place; returns { files, relocs } this pass. */
export function repairXtensaPack(files) {
  let repairedFiles = 0;
  let relocs = 0;
  for (const [name, bytes] of files) {
    if (!/\.(o|obj|a)$/i.test(name) || !(bytes instanceof Uint8Array)) continue;
    const n = looksLikeArchive(bytes)
      ? repairXtensaArchive(bytes)
      : looksLikeElf(bytes) ? repairXtensaObject(bytes) : 0;
    if (n) { repairedFiles++; relocs += n; }
  }
  return { files: repairedFiles, relocs };
}
