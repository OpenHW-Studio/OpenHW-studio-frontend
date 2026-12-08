/**
 * compile-assets Vite plugin (dev only).
 *
 * Serves the in-browser compiler's static bytes at /compile-assets/* from the
 * out-of-repo wasm-compiler folder. Nothing is copied into this repo and
 * nothing is vendored into public/ — the same shape a production static
 * origin will use (VITE_COMPILE_ASSET_BASE).
 *
 * Pack bytes stay brotli in the source tree. The browser asks for .tar.gz
 * (the published static-host shape), so this middleware transcodes on demand
 * and keeps X-Pack-SHA256 pinned to the SOURCE .tar.br digest, exactly like
 * wasm-compiler/web/dev-server.mjs.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';

const PREFIX = '/compile-assets';

const TOOLCHAIN_FILES = Object.freeze({
  'clang.wasm': {
    bytes: 80735841,
    sha256: '7546c54c07c392e231ea450f8e3aaa6680346ffeb08e13d97d970b26d88666e5',
    type: 'application/wasm',
  },
  'include.tgz': {
    bytes: 1111224,
    sha256: '0298d7c982208f1d78fb7b3cb39980fa993218858a4c7b7ec6ba19695fb31c1d',
    type: 'application/gzip',
  },
});

const SHA_CACHE = new Map();

function sha256File(file) {
  const st = fs.statSync(file);
  const key = `${file}:${st.size}:${st.mtimeMs}`;
  const hit = SHA_CACHE.get(key);
  if (hit) return hit;
  const sha = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  const value = { sha, bytes: st.size };
  SHA_CACHE.set(key, value);
  if (SHA_CACHE.size > 256) SHA_CACHE.delete(SHA_CACHE.keys().next().value);
  return value;
}

function writeText(res, status, text, headers = {}) {
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(text);
}

function writeJson(res, status, value) {
  const body = JSON.stringify(value, null, 2) + '\n';
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(Buffer.byteLength(body)),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function safeJoin(root, rel) {
  const full = path.resolve(root, rel);
  return full.startsWith(path.resolve(root) + path.sep) ? full : null;
}

function normalizeRepoPath(value) {
  let rel = String(value || '').replace(/\\/g, '/');
  const distMatch = /(?:^|\/)(dist\/.+)$/.exec(rel);
  if (distMatch) rel = distMatch[1];
  if (!rel || rel.startsWith('/') || rel.includes('..')) return null;
  return rel;
}

export function compileAssetsPlugin(options = {}) {
  const root = path.resolve(
    options.root || process.env.VITE_COMPILE_ASSET_DIR || '/home/danish1075/Pictures/wasm-compiler',
  );
  const toolchainRoot = path.resolve(
    options.toolchainRoot
      || process.env.VITE_COMPILE_TOOLCHAIN_DIR
      || '/home/danish1075/Pictures/wasm-compiler-cache/toolchain/clang-v3',
  );

  let allowlist = null;

  function loadAllowlist() {
    if (allowlist) return allowlist;
    const packs = new Map();
    const manifests = new Map();
    const registryFile = path.join(root, 'data/fqbns.json');
    if (!fs.existsSync(registryFile)) {
      allowlist = { packs, manifests, fqbnCount: 0, error: `missing ${registryFile}` };
      return allowlist;
    }
    const registry = JSON.parse(fs.readFileSync(registryFile, 'utf8'));
    for (const board of registry.fqbns || []) {
      for (const core of [board.corePack, board.prunedPack]) {
        const coreRel = normalizeRepoPath(core?.repoPath || core?.path);
        if (coreRel && core?.bytes != null && core?.sha256) {
          packs.set(coreRel, { bytes: core.bytes, sha256: core.sha256, name: board.fqbn });
        }
        for (const layer of core?.layers || []) {
          const layerRel = normalizeRepoPath(layer?.repoPath || layer?.path);
          if (layerRel && layer?.bytes != null && layer?.sha256) {
            packs.set(layerRel, { bytes: layer.bytes, sha256: layer.sha256, name: layer.key || board.fqbn });
          }
        }
      }
      if (board.libraryManifest) {
        const manifestFile = path.join(root, board.libraryManifest);
        if (fs.existsSync(manifestFile)) {
          manifests.set(board.slug, manifestFile);
          const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
          for (const row of [...(manifest.libraries || manifest.rows || []), ...(manifest.extensions || [])]) {
            if (row.status !== 'packed' || !row.pack) continue;
            const rel = normalizeRepoPath(row.pack.repoPath || row.pack.path);
            if (!rel || row.pack.bytes == null || !row.pack.sha256) continue;
            packs.set(rel, {
              bytes: row.pack.bytes,
              sha256: row.pack.sha256,
              name: `${row.name}@${row.pack.version ?? '?'}`,
            });
          }
        }
      }
    }
    const runtimeFile = path.join(root, 'web/board-runtime.json');
    if (fs.existsSync(runtimeFile)) {
      const runtime = JSON.parse(fs.readFileSync(runtimeFile, 'utf8'));
      for (const board of runtime.boards || []) {
        for (const p of board.packs || []) {
          const rel = normalizeRepoPath(p?.repoPath || p?.path);
          if (rel && p?.bytes != null && p?.sha256 && !packs.has(rel)) {
            packs.set(rel, { bytes: p.bytes, sha256: p.sha256, name: board.fqbn || p.key });
          }
        }
      }
    }
    const libIndexFile = path.join(root, 'libraries/index.json');
    if (fs.existsSync(libIndexFile)) {
      const libIndex = JSON.parse(fs.readFileSync(libIndexFile, 'utf8'));
      for (const entry of libIndex.entries || []) {
        const rel = normalizeRepoPath(entry.repoPath || entry.path);
        if (!rel || entry.bytes == null || !entry.sha256 || packs.has(rel)) continue;
        packs.set(rel, {
          bytes: entry.bytes,
          sha256: entry.sha256,
          name: `${entry.name}@${entry.version ?? '?'}`,
        });
      }
    }
    allowlist = { packs, manifests, fqbnCount: registry.fqbns?.length ?? 0, error: null };
    return allowlist;
  }

  function serveFile(req, res, file, { type, headers = {}, cache = 'no-cache' } = {}) {
    let buf;
    try {
      buf = fs.readFileSync(file);
    } catch (err) {
      writeText(res, 503, `compile asset unreadable: ${err.message}`);
      return;
    }
    res.writeHead(200, {
      'Content-Type': type || 'application/octet-stream',
      'Content-Length': String(buf.length),
      'Cache-Control': cache,
      ...headers,
    });
    if (req.method === 'HEAD') res.end();
    else res.end(buf);
  }

  function servePinnedPack(req, res, rel, { gzip }) {
    const sourceRel = rel.endsWith('.tar.gz') ? rel.replace(/\.tar\.gz$/, '.tar.br') : rel;
    const spec = loadAllowlist().packs.get(sourceRel);
    if (!spec) {
      writeText(res, 404, 'pack not in verified FQBN registry');
      return;
    }
    const file = safeJoin(root, sourceRel);
    if (!file) {
      writeText(res, 404, 'invalid pack path');
      return;
    }
    let buf;
    try {
      buf = fs.readFileSync(file);
    } catch (err) {
      writeText(res, 503, `pack unreadable: ${err.message}`);
      return;
    }
    const sha = crypto.createHash('sha256').update(buf).digest('hex');
    if (buf.length !== spec.bytes || sha !== spec.sha256) {
      writeText(res, 503, `registry pack hash/size mismatch: ${sourceRel}`);
      return;
    }
    let out = buf;
    const headers = {
      'X-Pack-SHA256': sha,
      'X-Pack-Name': spec.name,
      'X-Pack-Provenance': 'read-only wasm-compiler dist - real CI pack',
      'Cache-Control': 'public, max-age=31536000, immutable',
    };
    if (gzip) {
      try {
        out = zlib.gzipSync(zlib.brotliDecompressSync(buf), { level: 6 });
      } catch (err) {
        writeText(res, 503, `pack transcode failed: ${err.message}`);
        return;
      }
      headers['Content-Type'] = 'application/gzip';
    } else {
      headers['Content-Type'] = 'application/x-tar';
      headers['Content-Encoding'] = 'br';
    }
    headers['Content-Length'] = String(out.length);
    res.writeHead(200, headers);
    if (req.method === 'HEAD') res.end();
    else res.end(out);
  }

  function serveAuxPack(req, res, route, key) {
    const gzip = route.endsWith('.tar.gz');
    const file = path.join(root, 'web/assets/esp32', `${key}.tar.br`);
    if (!/^[a-z0-9-]+$/.test(key) || !fs.existsSync(file)) {
      writeText(res, 404, 'unknown esp32 aux pack');
      return;
    }
    const buf = fs.readFileSync(file);
    const sha = crypto.createHash('sha256').update(buf).digest('hex');
    const headers = {
      'X-Pack-SHA256': sha,
      'X-Pack-Key': key,
      'X-Pack-Provenance': 'deterministic copy/repack of pinned toolchain + main-lane inputs',
      'Cache-Control': 'public, max-age=31536000, immutable',
    };
    let out = buf;
    if (gzip) {
      try {
        out = zlib.gzipSync(zlib.brotliDecompressSync(buf), { level: 6 });
      } catch (err) {
        writeText(res, 503, `aux pack transcode failed: ${err.message}`);
        return;
      }
      headers['Content-Type'] = 'application/gzip';
    } else {
      headers['Content-Type'] = 'application/x-tar';
      headers['Content-Encoding'] = 'br';
    }
    headers['Content-Length'] = String(out.length);
    res.writeHead(200, headers);
    if (req.method === 'HEAD') res.end();
    else res.end(out);
  }

  return {
    name: 'openhw-compile-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = new URL(req.url, 'http://localhost');
        if (!url.pathname.startsWith(PREFIX + '/')) return next();
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          writeText(res, 405, 'GET or HEAD only');
          return;
        }
        let pathname;
        try {
          pathname = decodeURIComponent(url.pathname);
        } catch {
          writeText(res, 400, 'invalid URL encoding');
          return;
        }
        const rel = pathname.slice(PREFIX.length).replace(/^\/+/, '');

        if (rel === 'health') {
          const allow = loadAllowlist();
          const toolchain = Object.fromEntries(Object.entries(TOOLCHAIN_FILES).map(([name, spec]) => {
            const file = path.join(toolchainRoot, name);
            let ok = false;
            try { ok = sha256File(file).sha === spec.sha256; } catch { /* missing */ }
            return [name, { ok, bytes: spec.bytes }];
          }));
          writeJson(res, 200, {
            ok: !allow.error && Object.values(toolchain).every((v) => v.ok),
            roots: { assets: root, toolchain: toolchainRoot },
            fqbnCount: allow.fqbnCount,
            packs: allow.packs.size,
            toolchain,
            error: allow.error,
          });
          return;
        }

        if (rel === 'manifests/fqbns.json') {
          serveFile(req, res, path.join(root, 'data/fqbns.json'), { type: 'application/json; charset=utf-8' });
          return;
        }
        if (rel === 'manifests/board-runtime.json') {
          serveFile(req, res, path.join(root, 'web/board-runtime.json'), { type: 'application/json; charset=utf-8' });
          return;
        }
        if (rel === 'manifests/board-options.json') {
          serveFile(req, res, path.join(root, 'web/board-options.json'), { type: 'application/json; charset=utf-8' });
          return;
        }
        if (rel === 'manifests/core-libraries.json') {
          serveFile(req, res, path.join(root, 'data/core-libraries.json'), { type: 'application/json; charset=utf-8' });
          return;
        }
        if (rel === 'manifests/libraries-index.json') {
          serveFile(req, res, path.join(root, 'libraries/index.json'), { type: 'application/json; charset=utf-8' });
          return;
        }
        if (rel === 'manifests/esp32-fs.json') {
          serveFile(req, res, path.join(root, 'web/esp32-fs.json'), { type: 'application/json; charset=utf-8' });
          return;
        }
        const libManifest = /^manifests\/libraries\/([A-Za-z0-9._-]+)\.json$/.exec(rel);
        if (libManifest) {
          const file = loadAllowlist().manifests.get(libManifest[1]);
          if (!file) {
            writeText(res, 404, 'unknown FQBN library manifest');
            return;
          }
          serveFile(req, res, file, { type: 'application/json; charset=utf-8' });
          return;
        }

        if (rel.startsWith('toolchain/clang-v3/')) {
          const name = rel.slice('toolchain/clang-v3/'.length);
          const spec = TOOLCHAIN_FILES[name];
          if (!spec || name.includes('/')) {
            writeText(res, 404, 'unknown toolchain asset');
            return;
          }
          const file = path.join(toolchainRoot, name);
          let stat;
          try {
            stat = fs.statSync(file);
          } catch {
            writeText(res, 503, `toolchain asset missing: ${name}`);
            return;
          }
          if (stat.size !== spec.bytes || sha256File(file).sha !== spec.sha256) {
            writeText(res, 503, `toolchain asset failed hash verification: ${name}`);
            return;
          }
          res.writeHead(200, {
            'Content-Type': spec.type,
            'Content-Length': String(spec.bytes),
            'Cache-Control': 'public, max-age=31536000, immutable',
            'X-Toolchain-Version': 'clang-v3',
            'X-Toolchain-SHA256': spec.sha256,
            'X-Toolchain-Provenance': 'reference artifact - not our build',
          });
          if (req.method === 'HEAD') {
            res.end();
            return;
          }
          fs.createReadStream(file).pipe(res);
          return;
        }

        if (rel.startsWith('packs/main/')) {
          const repoRel = rel.slice('packs/main/'.length);
          servePinnedPack(req, res, repoRel, { gzip: repoRel.endsWith('.tar.gz') });
          return;
        }

        if (rel.startsWith('packs/esp32/')) {
          const key = rel.slice('packs/esp32/'.length).replace(/\.tar\.(br|gz)$/, '');
          serveAuxPack(req, res, rel, key);
          return;
        }

        if (rel === 'stm32-sysroot.tar.br' || rel === 'stm32-sysroot.tar.gz') {
          const file = path.join(root, 'web/stm32-sysroot.tar.br');
          if (!fs.existsSync(file)) {
            writeText(res, 503, 'stm32 sysroot missing');
            return;
          }
          const buf = fs.readFileSync(file);
          const sha = crypto.createHash('sha256').update(buf).digest('hex');
          const headers = {
            'X-Sysroot-Sha256': sha,
            'Cache-Control': 'public, max-age=31536000, immutable',
          };
          let out = buf;
          if (rel.endsWith('.gz')) {
            out = zlib.gzipSync(zlib.brotliDecompressSync(buf), { level: 6 });
            headers['Content-Type'] = 'application/gzip';
          } else {
            headers['Content-Type'] = 'application/x-tar';
            headers['Content-Encoding'] = 'br';
          }
          headers['Content-Length'] = String(out.length);
          res.writeHead(200, headers);
          if (req.method === 'HEAD') res.end();
          else res.end(out);
          return;
        }

        next();
      });
    },
  };
}
