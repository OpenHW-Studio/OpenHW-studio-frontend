// Layered in-memory VFS for build workers.
//
// A build mounts immutable base layers (clang resource headers, verified
// core/library pack files) and writes only into a small top overlay
// (/build/*, patched linker scripts, tool outputs). Keeping the bases shared
// avoids re-copying thousands of Map entries ("re-mounting" every pack file)
// on every build/retry: base layers are treated as immutable for the
// lifetime of the layered view, all writes land in the overlay.
//
// Surface matches the subset of Map the WASI host and builders use:
// get/set/has/delete/keys/values/entries/[Symbol.iterator]/size/clear.
// clear() resets the whole view (overlay + layers) for GC-after-link.

const DELETED = Symbol('vfs-deleted');

export class LayeredVfs {
  /**
   * @param {Map<string, Uint8Array>[]} baseLayers bottom-to-top immutable layers
   */
  constructor(baseLayers = []) {
    this.layers = [...baseLayers];
    this.overlay = new Map();
    this._keysCache = null;
  }

  _invalidate() {
    this._keysCache = null;
  }

  get(key) {
    if (this.overlay.has(key)) {
      const v = this.overlay.get(key);
      return v === DELETED ? undefined : v;
    }
    for (let i = this.layers.length - 1; i >= 0; i--) {
      const layer = this.layers[i];
      if (layer.has(key)) return layer.get(key);
    }
    return undefined;
  }

  has(key) {
    if (this.overlay.has(key)) return this.overlay.get(key) !== DELETED;
    for (let i = this.layers.length - 1; i >= 0; i--) {
      if (this.layers[i].has(key)) return true;
    }
    return false;
  }

  set(key, value) {
    this.overlay.set(key, value);
    this._invalidate();
    return this;
  }

  delete(key) {
    const existed = this.has(key);
    this.overlay.set(key, DELETED);
    this._invalidate();
    return existed;
  }

  /** Append an immutable layer on top of the current stack (below overlay). */
  addLayer(map) {
    this.layers.push(map);
    this._invalidate();
    return this;
  }

  clear() {
    this.overlay.clear();
    this.layers = [];
    this._invalidate();
  }

  _keyArray() {
    if (this._keysCache) return this._keysCache;
    const seen = new Map();
    for (const layer of this.layers) {
      for (const k of layer.keys()) seen.set(k, true);
    }
    for (const [k, v] of this.overlay) {
      if (v === DELETED) seen.delete(k);
      else seen.set(k, true);
    }
    this._keysCache = [...seen.keys()];
    return this._keysCache;
  }

  keys() {
    return this._keyArray()[Symbol.iterator]();
  }

  values() {
    const out = [];
    for (const k of this.keys()) out.push(this.get(k));
    return out[Symbol.iterator]();
  }

  entries() {
    const out = [];
    for (const k of this.keys()) out.push([k, this.get(k)]);
    return out[Symbol.iterator]();
  }

  [Symbol.iterator]() {
    return this.entries();
  }

  get size() {
    return this._keyArray().length;
  }

  forEach(cb, thisArg = undefined) {
    for (const k of this.keys()) cb.call(thisArg, this.get(k), k, this);
  }
}
