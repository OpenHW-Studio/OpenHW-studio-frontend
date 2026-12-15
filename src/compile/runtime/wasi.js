// Minimal WASI preview1 host for the in-browser clang/lld toolchain (plan.md §6.1).
//
// Browser port of the hash-verified prototype at eval/wasi-host/wasi.mjs.
// Only two changes: Web Crypto comes from globalThis.crypto (no node:crypto), and
// files may be passed as a Map so successive tool steps share one in-memory FS.
// All syscall semantics, errno constants and the stale-errno fix are unchanged.
//
// Important rule (plan.md §5.1 patch #2): a failed WASI call leaves errno set in
// the guest. LLVM's raw_fd_ostream::close() then reads that stale errno and reports
// a clean write as "IO failure on output stream". Our host therefore clears errno
// on a successful fd_close (and exposes resetErrno()), so the guest sees 0 after a
// clean close. Other successful calls deliberately leave errno untouched.

// Exact preview1 values from wasi-libc's public wasi/wasip1.h (checked 2026-11-28).
// An earlier version of this table was off by 1-2 (BADF 9 instead of 8, etc.),
// which made a production clang driver exit 71; node:wasi control exposed it.
export const ERRNO = Object.freeze({
  SUCCESS: 0, BIG: 1, ACCES: 2, ADDRINUSE: 3, ADDRNOTAVAIL: 4, AFNOSUPPORT: 5,
  AGAIN: 6, ALREADY: 7, BADF: 8, BADMSG: 9, BUSY: 10, CANCELED: 11, CHILD: 12,
  CONNABORTED: 13, CONNREFUSED: 14, CONNRESET: 15, DEADLK: 16, DESTADDRREQ: 17,
  DOM: 18, DQUOT: 19, EXIST: 20, FAULT: 21, FBIG: 22, HOSTUNREACH: 23, IDRM: 24,
  ILSEQ: 25, INPROGRESS: 26, INTR: 27, INVAL: 28, IO: 29, ISCONN: 30, ISDIR: 31,
  LOOP: 32, MFILE: 33, MLINK: 34, MSGSIZE: 35, MULTIHOP: 36, NAMETOOLONG: 37,
  NETDOWN: 38, NETRESET: 39, NETUNREACH: 40, NFILE: 41, NOBUFS: 42, NODEV: 43,
  NOENT: 44, NOEXEC: 45, NOLCK: 46, NOLINK: 47, NOMEM: 48, NOMSG: 49,
  NOPROTOOPT: 50, NOSPC: 51, NOSYS: 52, NOTCONN: 53, NOTDIR: 54, NOTEMPTY: 55,
  NOTRECOVERABLE: 56, NOTSOCK: 57, NOTSUP: 58, NOTTY: 59, NXIO: 60,
  OVERFLOW: 61, OWNERDEAD: 62, PERM: 63, PIPE: 64, PROTO: 65,
  PROTONOSUPPORT: 66, PROTOTYPE: 67, RANGE: 68, ROFS: 69, SPIPE: 70,
  SRCH: 71, STALE: 72, TIMEDOUT: 73, TXTBSY: 74, XDEV: 75, NOTCAPABLE: 76,
});

export class WasiExitError extends Error {
  constructor(code) { super(`proc_exit(${code})`); this.code = code; }
}

const enc = new TextEncoder();
const dec = new TextDecoder();

// ZIP-tier fix (this worktree only): clang identifies files by (dev, ino).
// Reporting inode 1 for every mounted file makes it treat an included header
// as the main source (redefinition + "#include nested too deeply"). Derive a
// stable inode from the path so every file has a distinct identity.
function inodeOf(p) {
  let h = 2166136261;
  for (let i = 0; i < p.length; i++) { h ^= p.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0) || 1;
}

export class WASIHost {
  constructor(opts = {}) {
    this.args = (opts.args ?? ['clang']).map(String);
    this.env = opts.env ?? {};
    // A Map (or Map-like layered VFS with get/set/has/keys) lets clang ->
    // ld.lld -> llvm-objcopy share one FS within a build; step writes persist.
    this.files = (opts.files && typeof opts.files.get === 'function'
      && typeof opts.files.set === 'function' && typeof opts.files.keys === 'function')
      ? opts.files
      : new Map(Object.entries(opts.files ?? {}).map(([k, v]) => [k, this._bytes(v)])); // path -> Uint8Array
    this.stdin = this._bytes(opts.stdin ?? []);
    this.stdout = [];
    this.stderr = [];
    this.errnoAddr = opts.errnoAddr ?? null; // optional guest u32 that mirrors errno
    this.errno = ERRNO.SUCCESS;
    this.mem = null; // set to instance.exports.memory after instantiation
    this.nextFd = 3;
    this.fds = new Map([
      [0, { kind: 'stdin', offset: 0, fsFlags: 0 }],
      [1, { kind: 'stdout', offset: 0, fsFlags: 0 }],
      [2, { kind: 'stderr', offset: 0, fsFlags: 0 }],
    ]);
    // Preopened directories get stable fds >= 3 and behave like @bjorn3's
    // PreopenDirectory: path_open() resolves names relative to the dir.
    this.preopens = new Map();
    this.dirs = new Set();
    this.symlinks = new Map();
    this.timestamps = new Map();
    for (const dir of (opts.preopens ?? [])) {
      const path = dir.replace(/\/+$/, '') || '/';
      const fd = this.nextFd++;
      this.fds.set(fd, { kind: 'dir', path, fsFlags: 0 });
      this.preopens.set(fd, path);
      this.dirs.add(path);
    }
    // Implicit parent directories of every mounted file (for fd_readdir/stat).
    for (const p of this.files.keys()) {
      let i = p.lastIndexOf('/');
      while (i > 0) { this.dirs.add(p.slice(0, i)); i = p.lastIndexOf('/', i - 1); }
    }
  }
  _resolve(dirFd, name) {
    const dir = this._fd(dirFd);
    if (!dir) return { err: ERRNO.BADF };
    if (dir.kind !== 'dir') return { err: ERRNO.NOTCAPABLE };
    if (name.startsWith('/')) return { path: name };
    const raw = `${dir.path}/${name}`.split('/');
    const parts = [];
    for (const p of raw) {
      if (p === '' || p === '.') continue;
      if (p === '..') parts.pop(); else parts.push(p);
    }
    return { path: '/' + parts.join('/') };
  }

  attach(instance) {
    this.mem = instance.exports.memory;
    if (!this.mem) throw new Error('WASI guest must export "memory"');
    return this;
  }
  view() {
    if (!this.mem) throw new Error('WASIHost.attach(instance) must be called first');
    return new DataView(this.mem.buffer);
  }
  setErrno(e) {
    this.errno = e;
    if (this.errnoAddr !== null) this.view().setUint32(this.errnoAddr, e, true);
    return e;
  }
  resetErrno() { return this.setErrno(ERRNO.SUCCESS); }
  get output() { return { stdout: this.stdout.join(''), stderr: this.stderr.join('') }; }

  _cstr(ptr) {
    const dv = this.view(), b = new Uint8Array(this.mem.buffer);
    let end = ptr; while (end < b.length && b[end] !== 0) end++;
    return dec.decode(b.subarray(ptr, end));
  }
  _iov(ptr, len) {
    const dv = this.view(), out = [];
    for (let i = 0; i < len; i++) out.push([dv.getUint32(ptr + i * 8, true), dv.getUint32(ptr + i * 8 + 4, true)]);
    return out;
  }
  _fd(fd) { const f = this.fds.get(fd); return f && !f.closed ? f : null; }
  _bytes(v) { return typeof v === 'string' ? enc.encode(v) : Uint8Array.from(v); }

  // ---- filestat / directory helpers (WASI preview1 layouts) ----------------
  _writeFilestat(ptr, filetype, size, inode = 1) {
    const dv = this.view();
    dv.setBigUint64(ptr, BigInt(inode), true);      // dev
    dv.setBigUint64(ptr + 8, BigInt(inode), true);  // ino
    dv.setUint8(ptr + 16, filetype);
    dv.setBigUint64(ptr + 24, 1n, true);            // nlink
    dv.setBigUint64(ptr + 32, BigInt.asUintN(64, BigInt(size)), true);
    const t = this.timestamps.get(inode) ?? [0n, 0n, 0n];
    dv.setBigUint64(ptr + 40, t[0], true);          // atim
    dv.setBigUint64(ptr + 48, t[1], true);          // mtim
    dv.setBigUint64(ptr + 56, t[2], true);          // ctim
  }
  _dirEntries(f) {
    const prefix = f.path === '/' ? '/' : `${f.path}/`;
    const names = new Map();
    for (const p of [...this.files.keys(), ...this.dirs]) {
      if (!p.startsWith(prefix)) continue;
      const rest = p.slice(prefix.length).replace(/\/$/, '');
      if (!rest || rest.includes('/')) continue;
      const child = `${prefix}${rest}`;
      const isDir = this.dirs.has(child);
      if (!names.has(rest) || isDir) names.set(rest, isDir ? 3 : 4); // dir / regular
    }
    return [...names.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }

  // ---- the 15 imports production clang needs (proper semantics) ------------
  fd_fdstat_set_flags(fd, flags) {
    const f = this._fd(fd);
    if (!f) return this.setErrno(ERRNO.BADF);
    const known = flags & ~0x1f; // APPEND|DSYNC|NONBLOCK|RSYNC|SYNC
    if (known) return this.setErrno(ERRNO.INVAL);
    f.fsFlags = flags;
    return ERRNO.SUCCESS;
  }

  fd_filestat_get(fd, statPtr) {
    const f = this._fd(fd);
    if (!f) return this.setErrno(ERRNO.BADF);
    if (f.kind === 'dir') this._writeFilestat(statPtr, 3, 0);
    else if (f.kind === 'stdin' || f.kind === 'stdout' || f.kind === 'stderr') this._writeFilestat(statPtr, 2, 0);
    else this._writeFilestat(statPtr, 4, f.data?.length ?? 0, f.inode ?? inodeOf(f.path ?? '?'));
    return ERRNO.SUCCESS;
  }

  fd_filestat_set_size(fd, size) {
    const f = this._fd(fd);
    if (!f) return this.setErrno(ERRNO.BADF);
    if (f.kind !== 'file') return this.setErrno(f.kind === 'dir' ? ERRNO.ISDIR : ERRNO.SPIPE);
    const target = Number(BigInt.asUintN(64, BigInt(size)));
    if (target > 2 ** 31) return this.setErrno(ERRNO.FBIG ?? 23);
    const next = new Uint8Array(target);
    next.set((f.data ?? new Uint8Array(0)).subarray(0, Math.min(target, f.data?.length ?? 0)));
    f.data = next; f.dirty = true;
    return ERRNO.SUCCESS;
  }

  fd_filestat_set_times(fd, atim, mtim, fstFlags) {
    const f = this._fd(fd);
    if (!f) return this.setErrno(ERRNO.BADF);
    const stamp = new Map();
    const prev = this.timestamps.get(f.inode ?? 1) ?? [0n, 0n, 0n];
    const nextAtim = (fstFlags & 1) ? 0n : (fstFlags & 2)
      ? BigInt.asUintN(64, BigInt(atim)) : prev[0];
    const nextMtim = (fstFlags & 4) ? 0n : (fstFlags & 8)
      ? BigInt.asUintN(64, BigInt(mtim)) : prev[1];
    stamp.set(f.inode ?? 1, [nextAtim, nextMtim, prev[2]]);
    for (const [k, v] of stamp) this.timestamps.set(k, v);
    return ERRNO.SUCCESS;
  }

  fd_pread(fd, iovs, iovsLen, offset, nreadPtr) {
    const f = this._fd(fd);
    if (!f) return this.setErrno(ERRNO.BADF);
    if (f.kind === 'stdout' || f.kind === 'stderr') return this.setErrno(ERRNO.BADF);
    const src = f.kind === 'stdin' ? this.stdin : (f.data ?? new Uint8Array(0));
    const off = Number(BigInt.asUintN(64, BigInt(offset)));
    const b = new Uint8Array(this.mem.buffer);
    let n = 0;
    for (const [ptr, len] of this._iov(iovs, iovsLen)) {
      const take = Math.min(len, Math.max(0, src.length - off - n));
      if (take) b.set(src.subarray(off + n, off + n + take), ptr);
      n += take;
    }
    this.view().setUint32(nreadPtr, n, true);
    return ERRNO.SUCCESS; // no change to f.offset
  }

  fd_readdir(fd, bufPtr, bufLen, cookie, bufusedPtr) {
    const f = this._fd(fd);
    if (!f) return this.setErrno(ERRNO.BADF);
    if (f.kind !== 'dir') return this.setErrno(f.kind === 'file' ? ERRNO.NOTDIR : ERRNO.SPIPE);
    const entries = this._dirEntries(f);
    const b = new Uint8Array(this.mem.buffer), dv = this.view();
    let used = 0;
    const start = Number(BigInt.asUintN(64, BigInt(cookie)));
    for (let i = start; i < entries.length; i++) {
      const [name, type] = entries[i];
      const nameBytes = enc.encode(name);
      const recLen = 24 + Math.ceil(nameBytes.length / 8) * 8;
      if (used + recLen > bufLen) break;
      const p = bufPtr + used;
      dv.setBigUint64(p, BigInt(i + 1), true); // d_next = cookie for next entry
      dv.setBigUint64(p + 8, BigInt(i + 1), true);
      dv.setUint32(p + 16, nameBytes.length, true);
      dv.setUint8(p + 20, type);
      b.set(nameBytes, p + 24);
      used += recLen;
    }
    dv.setUint32(bufusedPtr, used, true);
    return ERRNO.SUCCESS;
  }

  path_create_directory(fd, pathPtr, pathLen) {
    const { path: p, err } = this._resolve(fd, this._cstrLen(pathPtr, pathLen));
    if (err) return this.setErrno(err);
    if (this.dirs.has(p) || this.files.has(p)) return this.setErrno(ERRNO.EXIST);
    this.dirs.add(p);
    return ERRNO.SUCCESS;
  }

  path_filestat_get(fd, flags, pathPtr, pathLen, statPtr) {
    const { path: p, err } = this._resolve(fd, this._cstrLen(pathPtr, pathLen));
    if (err) return this.setErrno(err);
    if (this.dirs.has(p)) { this._writeFilestat(statPtr, 3, 0, inodeOf(p)); return ERRNO.SUCCESS; }
    const data = this.files.get(p);
    if (!data) return this.setErrno(ERRNO.NOENT);
    this._writeFilestat(statPtr, 4, data.length, inodeOf(p));
    return ERRNO.SUCCESS;
  }

  path_link(oldFd, oldFlags, oldPathPtr, oldPathLen, newFd, newPathPtr, newPathLen) {
    const old = this._resolve(oldFd, this._cstrLen(oldPathPtr, oldPathLen));
    const next = this._resolve(newFd, this._cstrLen(newPathPtr, newPathLen));
    if (old.err) return this.setErrno(old.err);
    if (next.err) return this.setErrno(next.err);
    const data = this.files.get(old.path);
    if (!data) return this.setErrno(ERRNO.NOENT);
    if (this.files.has(next.path)) return this.setErrno(ERRNO.EXIST);
    this.files.set(next.path, data);
    return ERRNO.SUCCESS;
  }

  path_readlink(fd, pathPtr, pathLen, bufPtr, bufLen, bufusedPtr) {
    const { path: p, err } = this._resolve(fd, this._cstrLen(pathPtr, pathLen));
    if (err) return this.setErrno(err);
    const target = this.symlinks.get(p);
    if (!target) return this.setErrno(ERRNO.INVAL); // not a symlink
    const bytes = enc.encode(target);
    if (bytes.length > bufLen) return this.setErrno(ERRNO.NAMETOOLONG);
    new Uint8Array(this.mem.buffer).set(bytes, bufPtr);
    this.view().setUint32(bufusedPtr, bytes.length, true);
    return ERRNO.SUCCESS;
  }

  path_remove_directory(fd, pathPtr, pathLen) {
    const { path: p, err } = this._resolve(fd, this._cstrLen(pathPtr, pathLen));
    if (err) return this.setErrno(err);
    if (!this.dirs.has(p)) return this.setErrno(ERRNO.NOENT);
    const prefix = `${p}/`;
    for (const q of this.files.keys()) if (q.startsWith(prefix)) return this.setErrno(ERRNO.NOTEMPTY);
    for (const q of this.dirs) if (q !== p && q.startsWith(prefix)) return this.setErrno(ERRNO.NOTEMPTY);
    this.dirs.delete(p);
    return ERRNO.SUCCESS;
  }

  path_rename(oldFd, oldPathPtr, oldPathLen, newFd, newPathPtr, newPathLen) {
    const old = this._resolve(oldFd, this._cstrLen(oldPathPtr, oldPathLen));
    const next = this._resolve(newFd, this._cstrLen(newPathPtr, newPathLen));
    if (old.err) return this.setErrno(old.err);
    if (next.err) return this.setErrno(next.err);
    if (this.files.has(old.path)) {
      this.files.set(next.path, this.files.get(old.path));
      this.files.delete(old.path);
    } else if (this.symlinks.has(old.path)) {
      this.symlinks.set(next.path, this.symlinks.get(old.path));
      this.symlinks.delete(old.path);
    } else if (this.dirs.has(old.path)) {
      this.dirs.delete(old.path); this.dirs.add(next.path);
    } else return this.setErrno(ERRNO.NOENT);
    return ERRNO.SUCCESS;
  }

  path_symlink(oldPathPtr, oldPathLen, fd, newPathPtr, newPathLen) {
    const target = this._cstrLen(oldPathPtr, oldPathLen);
    const { path: p, err } = this._resolve(fd, this._cstrLen(newPathPtr, newPathLen));
    if (err) return this.setErrno(err);
    this.symlinks.set(p, target);
    return ERRNO.SUCCESS;
  }

  path_unlink_file(fd, pathPtr, pathLen) {
    const { path: p, err } = this._resolve(fd, this._cstrLen(pathPtr, pathLen));
    if (err) return this.setErrno(err);
    if (this.files.delete(p)) return ERRNO.SUCCESS;
    if (this.symlinks.delete(p)) return ERRNO.SUCCESS; // unlink() also removes symlinks
    return this.setErrno(ERRNO.NOENT);
  }

  poll_oneoff(inPtr, outPtr, nsubscriptions, neventsPtr) {
    // Correct WASI errno for an operation the prototype deliberately does not
    // implement; clang/lld do not subscribe to anything in practice.
    return this.setErrno(ERRNO.NOSYS);
  }

  fd_write(fd, iovs, iovsLen, nwrittenPtr) {
    const f = this._fd(fd);
    if (!f) return this.setErrno(ERRNO.BADF);
    let n = 0;
    if (f.fsFlags & 1) f.offset = f.data?.length ?? 0; // O_APPEND
    const b = new Uint8Array(this.mem.buffer);
    for (const [ptr, len] of this._iov(iovs, iovsLen)) {
      const chunk = b.subarray(ptr, ptr + len);
      if (f.kind === 'stdout') this.stdout.push(dec.decode(chunk));
      else if (f.kind === 'stderr') this.stderr.push(dec.decode(chunk));
      else {
        // POSIX write semantics: overwrite in place, extend only past EOF.
        // Allocating exactly offset+len truncated the file on an in-bounds
        // overwrite, which made clang's two 4-byte object patches lose 636 B.
        const old = f.data ?? new Uint8Array(0);
        const end = f.offset + chunk.length;
        const next = new Uint8Array(Math.max(old.length, end));
        next.set(old); // preserve trailing bytes beyond the written range
        next.set(chunk, f.offset);
        f.data = next; f.offset = end; f.dirty = true;
      }
      n += len;
    }
    this.view().setUint32(nwrittenPtr, n, true);
    return ERRNO.SUCCESS; // success does NOT clear a stale errno
  }

  fd_read(fd, iovs, iovsLen, nreadPtr) {
    const f = this._fd(fd);
    if (!f) return this.setErrno(ERRNO.BADF);
    const src = f.kind === 'stdin' ? this.stdin : (f.data ?? new Uint8Array(0));
    const b = new Uint8Array(this.mem.buffer);
    let n = 0;
    for (const [ptr, len] of this._iov(iovs, iovsLen)) {
      const take = Math.min(len, Math.max(0, src.length - f.offset));
      if (take) b.set(src.subarray(f.offset, f.offset + take), ptr);
      f.offset += take; n += take;
    }
    this.view().setUint32(nreadPtr, n, true);
    return ERRNO.SUCCESS;
  }

  fd_seek(fd, offset, whence, newOffsetPtr) {
    const f = this._fd(fd);
    if (!f) return this.setErrno(ERRNO.BADF);
    // std streams have no fd_seek right; node:wasi returns NOTCAPABLE (76),
    // which production clang expects. SPIPE (70) made its driver exit 71.
    if (f.kind === 'stdin' || f.kind === 'stdout' || f.kind === 'stderr') return this.setErrno(ERRNO.NOTCAPABLE);
    const size = f.data?.length ?? 0;
    const off = BigInt.asUintN(64, BigInt(offset));
    let base;
    if (whence === 0) base = 0n;
    else if (whence === 1) base = BigInt(f.offset);
    else if (whence === 2) base = BigInt(size);
    else return this.setErrno(ERRNO.INVAL);
    const next = Number(BigInt.asUintN(64, base + off));
    f.offset = next;
    this.view().setBigUint64(newOffsetPtr, BigInt(next), true);
    return ERRNO.SUCCESS;
  }

  // GNU ld.bfd (wasi-sdk build) imports fd_tell; clang.wasm multicall does not.
  fd_tell(fd, retPtr) {
    return this.fd_seek(fd, 0, 1, retPtr);
  }

  fd_close(fd) {
    const f = this._fd(fd);
    if (!f) return this.setErrno(ERRNO.BADF);
    // std streams are kept open (browser host simplification).
    if (f.kind !== 'stdin' && f.kind !== 'stdout' && f.kind !== 'stderr') {
      // Persist only files this fd actually changed. Read-only files still
      // point at the pack's original bytes, so closing them must not replace
      // that view with a private copy.
      if (f.kind === 'file' && f.path && f.dirty) this.files.set(f.path, f.data ?? new Uint8Array(0));
      f.closed = true;
    }
    // The stale-errno fix: a clean close must leave errno at 0.
    return this.resetErrno();
  }

  fd_fdstat_get(fd, statPtr) {
    const f = this._fd(fd);
    if (!f) return this.setErrno(ERRNO.BADF);
    const dv = this.view();
    const kind = f.kind === 'stdin' ? 2 : (f.kind === 'stdout' || f.kind === 'stderr' ? 4 : f.kind === 'dir' ? 3 : 0); // char device / tty / dir / regular
    dv.setUint8(statPtr, kind);
    dv.setUint16(statPtr + 2, 0, true);
    // preview1 rights: fd 0/1/2 are char devices (read/write only); real files
    // and directories need PATH_OPEN / FD_READ / FD_SEEK / *_FILESTAT_GET etc.
    // The old prototype returned 0x40 (FD_WRITE) for every non-stdin fd, which
    // made clang skip -I directories it had successfully stat'ed.
    const stdRights = f.kind === 'stdin' ? 0x2n : 0x40n;
    const rights = f.kind === 'stdin' || f.kind === 'stdout' || f.kind === 'stderr'
      ? stdRights : 0x3fffffffn;
    dv.setBigUint64(statPtr + 8, rights, true);
    dv.setBigUint64(statPtr + 16, rights, true);
    return ERRNO.SUCCESS;
  }

  path_open(fd, dirflags, pathPtr, pathLen, oflags, rightsLo, rightsHi, fdflags, openedFdPtr) {
    const { path, err } = this._resolve(fd, this._cstrLen(pathPtr, pathLen));
    if (err) return this.setErrno(err);
    let data = this.files.get(path);
    if (data && (oflags & 8)) data = new Uint8Array(0); // O_TRUNC
    const isDir = data === undefined && this.dirs.has(path);
    if (data === undefined && !isDir) {
      if (oflags & 1) { // O_CREAT — create an in-memory file
        data = new Uint8Array(0); this.files.set(path, data);
      } else return this.setErrno(ERRNO.NOENT);
    }
    const nfd = this.nextFd++;
    if (isDir) {
      this.fds.set(nfd, { kind: 'dir', path, fsFlags: 0 });
    } else {
      // Do NOT copy the file here. A read-only open (the common case: clang
      // headers, lld archives) can read the pack's verified bytes in place.
      // The old Uint8Array.from(data) copied every opened file and fd_close
      // then wrote the copy back, so a single ESP32 link duplicated ~260 MB
      // of archives and headers. Writes copy-on-write in fd_write instead.
      this.fds.set(nfd, {
        kind: 'file', path, inode: inodeOf(path), data, offset: 0, fsFlags: 0,
        dirty: !!(oflags & 8), // O_TRUNC changed the contents
      });
    }
    this.view().setUint32(openedFdPtr, nfd, true);
    return ERRNO.SUCCESS;
  }

  _cstrLen(ptr, len) {
    return dec.decode(new Uint8Array(this.mem.buffer).subarray(ptr, ptr + len));
  }

  fd_prestat_get(fd, statPtr) {
    const path = this.preopens.get(fd);
    if (path === undefined) return this.setErrno(ERRNO.BADF);
    const dv = this.view();
    dv.setUint8(statPtr, 0); // __WASI_PREOPENTYPE_DIR
    dv.setUint32(statPtr + 4, enc.encode(path).length, true);
    return ERRNO.SUCCESS;
  }
  fd_prestat_dir_name(fd, pathPtr, pathLen) {
    const path = this.preopens.get(fd);
    if (path === undefined) return this.setErrno(ERRNO.BADF);
    const bytes = enc.encode(path);
    if (bytes.length > pathLen) return this.setErrno(ERRNO.NAMETOOLONG);
    new Uint8Array(this.mem.buffer).set(bytes, pathPtr);
    return ERRNO.SUCCESS;
  }

  clock_time_get(id, precisionLo, precisionHi, timePtr) {
    // The reference copy used process.hrtime.bigint(), which does not exist in
    // a browser. Use it when present (Node tests), otherwise performance.now().
    const now = () => (typeof process !== 'undefined' && process.hrtime
      ? process.hrtime.bigint()
      : BigInt(Math.round(performance.now() * 1e6)));
    let ns;
    if (id === 0 || id === 1 || id === 2 || id === 3) ns = now();
    else return this.setErrno(ERRNO.INVAL);
    this.view().setBigUint64(timePtr, BigInt.asUintN(64, ns), true);
    return ERRNO.SUCCESS;
  }
  clock_res_get(id, resPtr) {
    this.view().setBigUint64(resPtr, 1000n, true);
    return ERRNO.SUCCESS;
  }

  random_get(bufPtr, bufLen) {
    const b = new Uint8Array(this.mem.buffer);
    const rnd = globalThis.crypto.getRandomValues(new Uint8Array(bufLen));
    b.set(rnd, bufPtr);
    return ERRNO.SUCCESS;
  }

  args_sizes_get(argcPtr, bufSizePtr) {
    const parts = this.args.map(a => enc.encode(a + '\0'));
    const dv = this.view();
    dv.setUint32(argcPtr, parts.length, true);
    dv.setUint32(bufSizePtr, parts.reduce((n, p) => n + p.length, 0), true);
    return ERRNO.SUCCESS;
  }
  args_get(argvPtr, bufPtr) {
    const dv = this.view(), b = new Uint8Array(this.mem.buffer);
    let p = bufPtr;
    this.args.forEach((a, i) => {
      dv.setUint32(argvPtr + i * 4, p, true);
      const bytes = enc.encode(a + '\0'); b.set(bytes, p); p += bytes.length;
    });
    return ERRNO.SUCCESS;
  }
  environ_sizes_get(countPtr, bufSizePtr) {
    const entries = Object.entries(this.env).map(([k, v]) => `${k}=${v}`);
    const parts = entries.map(e => enc.encode(e + '\0'));
    const dv = this.view();
    dv.setUint32(countPtr, parts.length, true);
    dv.setUint32(bufSizePtr, parts.reduce((n, p) => n + p.length, 0), true);
    return ERRNO.SUCCESS;
  }
  environ_get(environPtr, bufPtr) {
    const dv = this.view(), b = new Uint8Array(this.mem.buffer);
    const entries = Object.entries(this.env).map(([k, v]) => `${k}=${v}`);
    let p = bufPtr;
    entries.forEach((e, i) => {
      dv.setUint32(environPtr + i * 4, p, true);
      const bytes = enc.encode(e + '\0'); b.set(bytes, p); p += bytes.length;
    });
    return ERRNO.SUCCESS;
  }

  proc_exit(code) { throw new WasiExitError(code); }
}

export function createWasiImports(host) {
  const m = 'wasi_snapshot_preview1';
  const f = (fn) => (...a) => fn.apply(host, a);
  return {
    [m]: {
      args_get: f(host.args_get),
      args_sizes_get: f(host.args_sizes_get),
      environ_get: f(host.environ_get),
      environ_sizes_get: f(host.environ_sizes_get),
      clock_res_get: f(host.clock_res_get),
      clock_time_get: f(host.clock_time_get),
      fd_close: f(host.fd_close),
      fd_fdstat_get: f(host.fd_fdstat_get),
      fd_fdstat_set_flags: f(host.fd_fdstat_set_flags),
      fd_filestat_get: f(host.fd_filestat_get),
      fd_filestat_set_size: f(host.fd_filestat_set_size),
      fd_filestat_set_times: f(host.fd_filestat_set_times),
      fd_pread: f(host.fd_pread),
      fd_prestat_get: f(host.fd_prestat_get),
      fd_prestat_dir_name: f(host.fd_prestat_dir_name),
      fd_read: f(host.fd_read),
      fd_readdir: f(host.fd_readdir),
      fd_seek: f(host.fd_seek),
      fd_tell: f(host.fd_tell),
      fd_write: f(host.fd_write),
      path_create_directory: f(host.path_create_directory),
      path_filestat_get: f(host.path_filestat_get),
      path_link: f(host.path_link),
      path_open: f(host.path_open),
      path_readlink: f(host.path_readlink),
      path_remove_directory: f(host.path_remove_directory),
      path_rename: f(host.path_rename),
      path_symlink: f(host.path_symlink),
      path_unlink_file: f(host.path_unlink_file),
      poll_oneoff: f(host.poll_oneoff),
      proc_exit: f(host.proc_exit),
      random_get: f(host.random_get),
    },
  };
}
