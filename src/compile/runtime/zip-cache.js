// Durable cache records for objects compiled from uploaded library ZIPs.
//
// The in-memory ObjectCache and the browser Cache API are fast but not a
// record: a reload, a cache eviction or a new tab loses them. This module
// writes one IndexedDB record per compiled translation unit (see
// full-storage.js `zipObjects`) and reuses it only when the whole compile
// identity matches:
//
//   ZIP sha256 + FQBN + core flagsHash + core pack sha256 + TU sha256
//   + reference toolchain identity
//
// The record also stores the exact argv and the compiler steps, so a reused
// object is auditable: it names the command that produced it, not just a hash.
// Object bytes are re-hashed before reuse; a corrupt record is refused rather
// than returned.
import { TOOLCHAIN } from './toolchain.js';
import * as store from './full-storage.js';

export const ZIP_OBJECT_SCHEMA = 1;
export const COMPILER_ID = `${TOOLCHAIN.version}:${TOOLCHAIN.sha256}`;

const enc = new TextEncoder();

/** Stable key for one compiled TU. Every input that can change the object is
 *  part of the key; argv is recorded in the record itself. */
export async function zipObjectKey({
  zipSha256, fqbn, flagsHash, coreSha256, tuSha256,
}) {
  const identity = JSON.stringify({
    schema: ZIP_OBJECT_SCHEMA,
    compiler: COMPILER_ID,
    zipSha256,
    fqbn,
    flagsHash: flagsHash ?? null,
    coreSha256: coreSha256 ?? null,
    tuSha256,
  });
  return store.sha256Hex(enc.encode(identity));
}

function asArrayBuffer(bytes) {
  if (bytes instanceof ArrayBuffer) return bytes.slice(0);
  if (ArrayBuffer.isView(bytes)) {
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  }
  throw new TypeError('zip object bytes must be an ArrayBuffer or a typed array');
}

/** Persist one compiled TU. The object hash is recomputed from the exact bytes
 *  before the record is written; a mismatching caller hash is refused. */
export async function saveZipObject(rec) {
  const objectBytes = asArrayBuffer(rec.objectBytes);
  const objectSha256 = await store.sha256Hex(objectBytes);
  if (rec.objectSha256 && rec.objectSha256 !== objectSha256) {
    throw new Error(`zip object hash mismatch: expected ${rec.objectSha256}, got ${objectSha256}`);
  }
  const argv = [...(rec.argv ?? [])];
  const now = new Date().toISOString();
  const previous = await store.getZipObject(rec.key);
  const record = {
    schema: ZIP_OBJECT_SCHEMA,
    key: rec.key,
    compiler: COMPILER_ID,
    zipSha256: rec.zipSha256,
    zipName: rec.zipName,
    zipVersion: rec.zipVersion,
    fqbn: rec.fqbn,
    flagsHash: rec.flagsHash ?? null,
    coreSha256: rec.coreSha256 ?? null,
    tu: {
      name: rec.tu.name,
      sha256: rec.tu.sha256,
      bytes: rec.tu.bytes,
    },
    argv,
    argvSha256: await store.sha256Hex(enc.encode(JSON.stringify(argv))),
    object: { bytes: objectBytes, size: objectBytes.byteLength, sha256: objectSha256 },
    steps: rec.steps ?? [],
    createdAt: previous?.createdAt ?? now,
    lastUsedAt: now,
    useCount: (previous?.useCount ?? 0) + 1,
  };
  await store.putZipObject(record);
  return record;
}

/** Load a record and re-hash its object bytes. Returns null on a miss and a
 *  record with `corrupt: true` on a bad hash, so the caller recompiles and
 *  overwrites instead of linking unverified bytes. */
export async function loadZipObject(key) {
  const rec = await store.getZipObject(key);
  if (!rec || rec.schema !== ZIP_OBJECT_SCHEMA) return null;
  const bytes = rec.object?.bytes;
  if (!bytes || !rec.object?.sha256) return { ...rec, corrupt: true };
  const actual = await store.sha256Hex(bytes);
  if (actual !== rec.object.sha256) return { ...rec, corrupt: true, actualSha256: actual };
  return rec;
}

/** Mark a record as used. Best effort: a hit must not fail because a
 *  bookkeeping write failed. */
export async function touchZipObject(rec) {
  try {
    await store.putZipObject({
      ...rec,
      lastUsedAt: new Date().toISOString(),
      useCount: (rec.useCount ?? 0) + 1,
    });
  } catch { /* cache bookkeeping is not a correctness gate */ }
}
