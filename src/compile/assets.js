/**
 * assets.js — the ONLY place the in-browser compiler learns where its static
 * bytes live.
 *
 * Dev: the `compile-assets` Vite middleware serves `/compile-assets/*` from
 * the out-of-repo wasm-compiler folder (see vite.config.js).
 * Prod: set VITE_COMPILE_ASSET_BASE to a static origin prefix, or default to
 * the published arduino-compiler-wasm static mirror (CORS-enabled).
 */
const DEFAULT_PROD_BASE = 'https://danish9661.github.io/arduino-compiler-wasm';
const RAW_BASE = import.meta.env?.VITE_COMPILE_ASSET_BASE
  || (import.meta.env?.DEV ? '/compile-assets' : DEFAULT_PROD_BASE);
const BASE = String(RAW_BASE).replace(/\/+$/, '');
const IS_REMOTE_SITE = /^https?:\/\//i.test(BASE);

function mapRemoteManifestPath(cleanPath) {
  if (cleanPath === 'manifests/fqbns.json') return 'fqbns.json';
  if (cleanPath === 'manifests/board-runtime.json') return 'board-runtime.json';
  if (cleanPath === 'manifests/board-options.json') return 'board-options.json';
  if (cleanPath === 'manifests/libraries-index.json') return 'libraries/index.json';
  if (cleanPath === 'manifests/core-libraries.json') return 'data/core-libraries.json';
  if (cleanPath === 'manifests/esp32-fs.json') return 'esp32-fs.json';
  const libMatch = /^manifests\/libraries\/([A-Za-z0-9._-]+)\.json$/.exec(cleanPath);
  if (libMatch) return `data/fqbns/${libMatch[1]}/libraries.json`;
  return cleanPath;
}

export function assetUrl(p) {
  const path = String(p ?? '');
  if (/^https?:\/\//i.test(path)) return path;
  const clean = path.replace(/^\/+/, '');
  const mapped = IS_REMOTE_SITE ? mapRemoteManifestPath(clean) : clean;
  return `${BASE}/${mapped}`;
}

export function localAssetUrl(p) {
  return assetUrl(p);
}

export const COMPILE_ASSET_BASE = BASE;
