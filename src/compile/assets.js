/**
 * assets.js — the ONLY place the in-browser compiler learns where its static
 * bytes live.
 *
 * Dev: the `compile-assets` Vite middleware serves `/compile-assets/*` from
 * the out-of-repo wasm-compiler folder (see vite.config.js).
 * Prod: set VITE_COMPILE_ASSET_BASE to the static origin prefix. Nothing is
 * ever vendored into public/.
 */
const RAW_BASE = import.meta.env?.VITE_COMPILE_ASSET_BASE || '/compile-assets';
const BASE = String(RAW_BASE).replace(/\/+$/, '');

export function assetUrl(p) {
  const path = String(p ?? '');
  if (/^https?:\/\//i.test(path)) return path;
  return `${BASE}/${path.replace(/^\/+/, '')}`;
}

export const COMPILE_ASSET_BASE = BASE;
