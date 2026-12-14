/**
 * Build a static /compile-assets bundle from an out-of-repo wasm-compiler
 * checkout for production Nginx serving (mirroring vite-plugins/compile-assets.js).
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';

const args = process.argv.slice(2);
const srcRoot = path.resolve(args[0] || process.env.WASM_COMPILER_DIR || '../wasm-compiler');
const outDir = path.resolve(args[1] || process.env.COMPILE_ASSETS_OUT || './compile-assets-dist');

if (!fs.existsSync(path.join(srcRoot, 'data/fqbns.json'))) {
  if (process.env.ALLOW_MISSING_WASM_COMPILER === '1') {
    console.log(`[bundle-compile-assets] Skipping: ${srcRoot} not found`);
    fs.mkdirSync(outDir, { recursive: true });
    process.exit(0);
  }
  console.error(`[bundle-compile-assets] Missing wasm-compiler at ${srcRoot}`);
  process.exit(1);
}

function normalizeRepoPath(value) {
  let rel = String(value || '').replace(/\\/g, '/');
  const distMatch = /(?:^|\/)(dist\/.+)$/.exec(rel);
  if (distMatch) rel = distMatch[1];
  if (!rel || rel.startsWith('/') || rel.includes('..')) return null;
  return rel;
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function copyFile(src, dest) {
  if (!fs.existsSync(src)) return false;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
  return true;
}

function transcodeBrotliToGzip(src, dest) {
  const buf = fs.readFileSync(src);
  const gz = zlib.gzipSync(zlib.brotliDecompressSync(buf), { level: 6 });
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, gz);
}

async function fetchToolchain() {
  const refPath = path.join(srcRoot, 'toolchain/reference-cache.json');
  const spec = JSON.parse(fs.readFileSync(refPath, 'utf8'));
  const tcOut = path.join(outDir, 'toolchain/clang-v3');
  fs.mkdirSync(tcOut, { recursive: true });

  const localCandidates = [
    path.join(srcRoot, spec.bootstrapDir || 'toolchain/clang-v3'),
    spec.location || '',
  ].filter(Boolean);

  for (const fileSpec of spec.files || []) {
    const dest = path.join(tcOut, fileSpec.name);
    let buf = null;

    for (const dir of localCandidates) {
      const candidate = path.join(dir, fileSpec.name);
      if (fs.existsSync(candidate)) {
        const b = fs.readFileSync(candidate);
        if (b.length === fileSpec.bytes && sha256(b) === fileSpec.sha256) {
          buf = b;
          console.log(`[bundle-compile-assets] toolchain ${fileSpec.name}: copied local`);
          break;
        }
      }
    }

    if (!buf) {
      const url = new URL(fileSpec.name, spec.urlBase).toString();
      console.log(`[bundle-compile-assets] toolchain ${fileSpec.name}: downloading ${url}`);
      const res = await fetch(url);
      if (!res.ok) {
        throw new Error(`Failed to download ${url}: ${res.status} ${res.statusText}`);
      }
      buf = Buffer.from(await res.arrayBuffer());
      if (buf.length !== fileSpec.bytes || sha256(buf) !== fileSpec.sha256) {
        throw new Error(`Toolchain SHA/size mismatch for ${fileSpec.name}`);
      }
    }

    fs.writeFileSync(dest, buf);
  }
}

async function main() {
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  // 1. Manifests
  const manifestMap = [
    ['data/fqbns.json', 'manifests/fqbns.json'],
    ['web/board-runtime.json', 'manifests/board-runtime.json'],
    ['web/board-options.json', 'manifests/board-options.json'],
    ['data/core-libraries.json', 'manifests/core-libraries.json'],
    ['libraries/index.json', 'manifests/libraries-index.json'],
    ['web/esp32-fs.json', 'manifests/esp32-fs.json'],
  ];
  for (const [srcRel, destRel] of manifestMap) {
    copyFile(path.join(srcRoot, srcRel), path.join(outDir, destRel));
  }

  // 2. Collect allowlisted packs from fqbns.json, library manifests, board-runtime.json, libraries/index.json
  const packs = new Map();
  const registry = JSON.parse(fs.readFileSync(path.join(srcRoot, 'data/fqbns.json'), 'utf8'));
  for (const board of registry.fqbns || []) {
    for (const core of [board.corePack, board.prunedPack]) {
      const coreRel = normalizeRepoPath(core?.repoPath || core?.path);
      if (coreRel && core?.bytes != null && core?.sha256) {
        packs.set(coreRel, { bytes: core.bytes, sha256: core.sha256 });
      }
      for (const layer of core?.layers || []) {
        const layerRel = normalizeRepoPath(layer?.repoPath || layer?.path);
        if (layerRel && layer?.bytes != null && layer?.sha256) {
          packs.set(layerRel, { bytes: layer.bytes, sha256: layer.sha256 });
        }
      }
    }
    if (board.libraryManifest) {
      const mPath = path.join(srcRoot, board.libraryManifest);
      if (fs.existsSync(mPath)) {
        copyFile(mPath, path.join(outDir, `manifests/libraries/${board.slug}.json`));
        const manifest = JSON.parse(fs.readFileSync(mPath, 'utf8'));
        for (const row of [...(manifest.libraries || manifest.rows || []), ...(manifest.extensions || [])]) {
          if (row.status !== 'packed' || !row.pack) continue;
          const rel = normalizeRepoPath(row.pack.repoPath || row.pack.path);
          if (rel && row.pack.bytes != null && row.pack.sha256) {
            packs.set(rel, { bytes: row.pack.bytes, sha256: row.pack.sha256 });
          }
        }
      }
    }
  }

  const runtimePath = path.join(srcRoot, 'web/board-runtime.json');
  if (fs.existsSync(runtimePath)) {
    const runtime = JSON.parse(fs.readFileSync(runtimePath, 'utf8'));
    for (const board of runtime.boards || []) {
      for (const p of board.packs || []) {
        const rel = normalizeRepoPath(p?.repoPath || p?.path);
        if (rel && p?.bytes != null && p?.sha256 && !packs.has(rel)) {
          packs.set(rel, { bytes: p.bytes, sha256: p.sha256 });
        }
      }
    }
  }

  const libIndexPath = path.join(srcRoot, 'libraries/index.json');
  if (fs.existsSync(libIndexPath)) {
    const libIndex = JSON.parse(fs.readFileSync(libIndexPath, 'utf8'));
    for (const entry of libIndex.entries || []) {
      const rel = normalizeRepoPath(entry.repoPath || entry.path);
      if (rel && entry.bytes != null && entry.sha256 && !packs.has(rel)) {
        packs.set(rel, { bytes: entry.bytes, sha256: entry.sha256 });
      }
    }
  }

  // 3. Transcode allowlisted packs (.tar.br -> .tar.gz)
  let packCount = 0;
  for (const [rel, spec] of packs.entries()) {
    const srcFile = path.join(srcRoot, rel);
    if (!fs.existsSync(srcFile)) {
      console.warn(`[bundle-compile-assets] Missing pack: ${rel}`);
      continue;
    }
    const buf = fs.readFileSync(srcFile);
    if (buf.length !== spec.bytes || sha256(buf) !== spec.sha256) {
      throw new Error(`Pack hash/size mismatch: ${rel}`);
    }
    if (rel.endsWith('.tar.br')) {
      const gzRel = rel.replace(/\.tar\.br$/, '.tar.gz');
      transcodeBrotliToGzip(srcFile, path.join(outDir, 'packs/main', gzRel));
    } else {
      copyFile(srcFile, path.join(outDir, 'packs/main', rel));
    }
    packCount += 1;
  }

  // 4. ESP32 aux packs & STM32 sysroot
  const esp32Dir = path.join(srcRoot, 'web/assets/esp32');
  if (fs.existsSync(esp32Dir)) {
    for (const name of fs.readdirSync(esp32Dir)) {
      if (!name.endsWith('.tar.br')) continue;
      const key = name.slice(0, -'.tar.br'.length);
      transcodeBrotliToGzip(
        path.join(esp32Dir, name),
        path.join(outDir, `packs/esp32/${key}.tar.gz`),
      );
    }
  }

  const stm32Sysroot = path.join(srcRoot, 'web/stm32-sysroot.tar.br');
  if (fs.existsSync(stm32Sysroot)) {
    transcodeBrotliToGzip(stm32Sysroot, path.join(outDir, 'stm32-sysroot.tar.gz'));
  }

  // 5. Toolchain (clang.wasm + include.tgz)
  await fetchToolchain();

  console.log(`[bundle-compile-assets] Done: ${packCount} packs + manifests + toolchain -> ${outDir}`);
}

main().catch((err) => {
  console.error('[bundle-compile-assets] Failed:', err);
  process.exit(1);
});

