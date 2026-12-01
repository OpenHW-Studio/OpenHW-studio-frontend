# In-browser WASM compiler — integration plan

Status: **plan — 2026-12-01**
Owner lane: `md`
Source of truth for the compiler: `/home/danish1075/Pictures/wasm-compiler`
(`plan.md`, `web/*`, `data/fqbns.json`).

---

## 1. Goal

Let a user compile an Arduino sketch **in the browser** with the real
`clang`/`ld.lld` WASM toolchain and the hash-pinned core/library packs, then
boot the result in the existing runners — with the backend compiler still the
default and the automatic fallback whenever the browser path cannot produce an
honest artifact.

Replace the F1 menu's engine selector (Backend QEMU / Frontend Engine on
`origin/danish`) with a **compiler selector**:

| Choice | Behavior |
|---|---|
| **Backend compiler** (default) | Today's `POST /api/compile` path, unchanged. |
| **In-browser compiler** | WASM compile first; backend only as a logged fallback. |

The choice is a global user preference (`localStorage`), not a per-board
`attrs` value, and is read by the single `compileCode` seam.

---

## 2. What exists today

- `src/services/simulatorService.js` → `compileCode(payload)` is the **only**
  compile entry point used by the simulator (`genericBoardCompile.js`, firmware
  flows, GDB artifact registration). It already:
  - normalizes `artifacts` per family (`hex|uf2|bin` + `elf`),
  - hashes the payload and serves an IndexedDB cache,
  - maps `/api/compile` errors into a readable `Compilation Failed:` message.
- Backend response contract (`openhw-studio-backend/src/controllers/compileController.js`,
  `src/compiler/artifactSelector.js`): legacy `hex/elf/artifactType/artifactName/
  stdout/diagnostics` + `artifacts: { name: { fileName, encoding, data } }`.
- `wasm-compiler/web/` is the production browser runtime:
  - `worker.js` — module worker entry; message protocol
    `{type:'build', mode:'fqbn', source, cfg}` → `{type:'progress'}` and
    `{type:'result', ok, artifact, packaged, merged, steps, error, cache}`
  - `full-worker.js` — FQBN build pipeline (AVR, RP2040, STM32, ESP32)
  - `wasi.js`, `toolchain.js`, `elf-package.js`, `esp32-image.js`,
    `esp32-assets.js`, `base-url.js`
  - JSON indexes: `fqbns.json`, `board-options.json`, `board-runtime.json`,
    `pack-files.json`, `libraries.json`, `esp32-fs.json`
  - packs: 14 core packs (~202.5 MB) + toolchain (`clang.wasm` 77 MB,
    `bundle.json` 16 MB, `include.tgz` 1.1 MB) + ESP32 sysroots/overlays.
- `md` no longer shows the old ESP32 engine selector (removed in `89a641bf`).
  `origin/danish` (`8131e292`) still has it; see §8.

---

## 3. Non-negotiables

1. **Backend is the default and the reference.** No behavior change for users
   who never opt in.
2. **Never fake or reuse an artifact.** No toolchain, unknown FQBN, unpacked
   library, missing asset, worker crash or timeout means *no browser result*,
   a visible compile-log line with the reason, and an automatic backend retry.
3. **One compile seam.** All routing lives in `compileCode`; callers keep
   sending the same payload and reading the same result shape.
4. **No engine edits.** Runners and `src/engines/*` stay untouched; the adapter
   feeds them the same `.hex` / `UF2BASE64:` / base64 `.bin` payloads they
   already accept.
5. **Packs are immutable and hash-verified.** The client sends a pack only when
   its size and `sha256` match the registry/manifest entry.
6. **The toolchain is not vendored into git or `public/`.** It is served from a
   configurable static origin (or the Vite dev middleware) and pinned by hash.
7. **Build stays green**, and `public/version.json` noise is reverted.

---

## 4. Architecture

```
Editor / compileGenericBoard
        │  payload { code, files, fqbn, target, libraries_txt, artifacts, ... }
        ▼
simulatorService.compileCode
        │
        ├── preference = backend ──────────────▶ POST /api/compile
        │
        └── preference = browser
                │
                ├── registry/preflight (FQBN, libraries, assets, opt-in) ── fail ──▶ backend (logged)
                ▼
        src/compile/CompileClient (singleton)
                │  postMessage({type:'build', mode:'fqbn', source, cfg})
                ▼
        Module Worker (src/compile/worker/compile-worker.js)
          ├─ ported web/* runtime (wasi, toolchain, full-worker, packagers)
          ├─ toolchain + pack fetch from VITE_COMPILE_ASSET_BASE
          └─ progress / result
                │
                ▼
        result adapter → backend-compatible shape
          hex | UF2BASE64:… | base64 .bin | ELFBASE64:…
          artifacts{hex|uf2|bin, elf}, stdout, diagnostics, compiler:'browser'
                │
                └── any failure ──▶ backend retry + visible log reason
```

### 4.1 New frontend modules

```
src/compile/
  compilePreference.js     get/set 'backend' | 'browser' (localStorage)
  browserSupport.js        14-FQBN table; fqbn → family/board/mode/packs; library check
  compileClient.js         worker lifecycle, request ids, progress, timeout, crash → throw
  browserCompile.js        payload → build cfg → client → backend-shaped result
  compileError.js          reason codes + log wording
  assets.js                assetUrl() against VITE_COMPILE_ASSET_BASE
  worker/compile-worker.js entry: port of wasm-compiler/web/worker.js
  runtime/wasi.js          ported verbatim (module path updated)
  runtime/toolchain.js     ported; asset URLs from assets.js
  runtime/full-worker.js   ported verbatim
  runtime/elf-package.js   ported verbatim
  runtime/esp32-image.js   ported verbatim
  runtime/esp32-assets.js  ported; URLs from assets.js
  runtime/manifests.js     fqbns.json / board-options.json / libraries.json loaders
```

Rules for the port:
- Keep upstream file contents byte-for-byte where possible; only `import`
  paths change. Keep a header note with the upstream path and pin date.
- `web/base-url.js` is replaced by `src/compile/assets.js`:
  `assetUrl(p) = (VITE_COMPILE_ASSET_BASE || '/compile-assets') + '/' + p`.
- No UI code (`full-ui.js`, `index.html`, `zip-upload.js`, `library-zip.js`)
  is ported in phase 1. ZIP-upload libraries fall back to backend.
- Worker is created with
  `new Worker(new URL('./worker/compile-worker.js', import.meta.url), { type: 'module' })`
  so Vite bundles it once.

### 4.2 Asset hosting

Dev: a Vite plugin (`compileAssetsPlugin` in `vite.config.js`) serves
`/compile-assets/*` from `VITE_COMPILE_ASSET_DIR` (default
`/home/danish1075/Pictures/wasm-compiler` + the toolchain cache), with the same
size/sha256 checks and immutable cache headers as `web/dev-server.mjs`.
Prod: set `VITE_COMPILE_ASSET_BASE` to the static origin prefix; the files are
uploaded outside this repo.

Route map (`compile-assets/` root):

| URL | Source |
|---|---|
| `fqbns.json`, `board-options.json`, `board-runtime.json`, `pack-files.json`, `libraries.json`, `esp32-fs.json` | `wasm-compiler/data|web/*.json` |
| `toolchain/clang-v3/{clang.wasm,bundle.json,include.tgz}` | `wasm-compiler-cache/toolchain/clang-v3/` |
| `packs/main/<repoPath>` | `wasm-compiler/<repoPath>` (allowlist from `fqbns.json` + manifests) |
| `packs/esp32/<key>.tar.br` | `wasm-compiler/web/assets/esp32/` |
| `stm32-sysroot.tar.br` | `wasm-compiler/web/` |

The browser caches toolchain and packs with the Cache API, so a second compile
is offline-capable for anything already used.

### 4.3 Browser support matrix (14 FQBNs)

| Family | FQBNs | Primary artifact |
|---|---|---|
| AVR | `arduino:avr:uno`, `nano:cpu=atmega328old`, `mega:cpu=atmega2560`, `leonardo` | Intel HEX |
| RP2040 | `rp2040:rp2040:rpipico`, `rpipicow`, `rpipico2`, `rpipico2:arch=riscv` | UF2 |
| STM32 | `STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8`, `Nucleo_64:pnum=NUCLEO_F411RE` | raw `.bin` |
| ESP32 | `esp32:esp32:esp32`, `esp32s3`, `esp32c3`, `esp32c6` | merged `.bin` |

Anything else (F4/F1 variants beyond the two, Pico2W/eth, GD32, ATTiny, retro,
micro:bit, MicroPython) → backend. Libraries must resolve to a `packed` row in
the board's `libraries.json`; `library.txt` entries that are not packed → backend.

### 4.4 Result adapter

`browserCompile()` converts the worker result to the existing contract:

- AVR: `packaged.kind === 'hex'` → `hex` = UTF-8 text of `packaged.bytes`
- RP2040: `packaged.kind === 'uf2'` → `hex` = `UF2BASE64:` + base64
- STM32: `packaged.kind === 'bin'` → `hex` = base64, `artifactType: 'bin'`
- ESP32: `merged.bytes` → `hex` = base64, `artifactType: 'bin'`
- ELF from `result.artifact.bytes` → `artifacts.elf` (`encoding: 'base64'`),
  `elf = 'ELFBASE64:' + base64`
- always: `artifacts[primary]` with `fileName/encoding/data`, plus
  `success: true`, `stdout` (concatenated step stderr/stdout), `diagnostics`,
  `compileSource: 'browser'`, `cache: 'browser'`, `steps`, `totalMs`.
- `buildId = 'browser-' + sha256(source+cfg).slice(0, 16)`.

The IndexedDB compile cache in `compileCode` stays *above* the routing layer,
keyed by the same payload hash, and only stores completed backend-shaped
results. It must never serve a browser result to a backend-default user
silently — the cache entry records `compileSource`, and a cached browser result
is ignored when the preference is `backend`.

### 4.5 Fallback triggers (all logged)

| Code | Trigger | Log line |
|---|---|---|
| `E_BROWSER_DISABLED` | preference is backend | (no log) |
| `E_BROWSER_UNSUPPORTED_FQBN` | not in the 14-FQBN table | `in-browser: <fqbn> has no browser core pack — using backend compiler` |
| `E_BROWSER_UNSUPPORTED_LIBRARY` | `library.txt` row not packed | `in-browser: library <name> is not packed for <fqbn> — using backend` |
| `E_BROWSER_ASSET` | toolchain/pack fetch or hash failure | `in-browser: <asset> failed — using backend compiler` |
| `E_BROWSER_COMPILE` | worker result `ok:false` | first fatal step message, then backend |
| `E_BROWSER_WORKER` | worker `error`/crash | `in-browser: compiler worker failed — using backend` |
| `E_BROWSER_TIMEOUT` | no result within 180 s | `in-browser: compile timed out — using backend` |

A failed browser attempt **must clear** any previous artifact for that board;
the backend retry then supplies the real one. The compile log shows both the
reason and the backend fallback entry.

### 4.6 F1 menu + preference

- New block above "System & Emulation Controls":
  `COMPILER` — two buttons, **Backend compiler** / **In-browser compiler**,
  same visual language as the old engine block.
- Default `backend`; `localStorage['openhw.compiler.mode']`.
- The selector writes the preference and closes the menu. It does not restart a
  running simulation; the next compile uses the new choice. A status line in the
  menu says `Applies to the next compile/run`.
- On `origin/danish`, the old `ESP32 Sim Engine` block is *replaced* by this
  block; the `esp32SimulationMode` plumbing is left in place for that branch's
  runners, just no longer exposed in F1.
- The compile banner (`genericBoardCompile` / compile log) labels the route:
  `Compiling for … (in-browser)` and, on fallback,
  `in-browser unavailable: <reason> — compiling on backend`.

---

## 5. Phases

### P0 — plan + fixtures (this document)
- [x] Write this plan.
- [ ] Freeze the 14-FQBN table and copy `data/fqbns.json` + manifests into the
  frontend test fixtures (`tests/fixtures/compile/`), so unit tests do not
  depend on the out-of-repo compiler folder.

### P1 — runtime port (no behavior change)
- [ ] Add `src/compile/{assets.js,runtime/*,worker/compile-worker.js}`.
- [ ] Port `worker.js` imports from `./wasi.js` → `../runtime/wasi.js`, etc.
- [ ] Replace `base-url.js` with `assets.js`; no absolute host.
- [ ] Add `compileAssetsPlugin` to `vite.config.js` (dev only, dir from
  `VITE_COMPILE_ASSET_DIR`), with hash/size verification.
- [ ] Smoke test in the browser console: `compileClient` builds the AVR Uno
  blink example and returns a hex string; no UI wiring yet.

### P2 — routing + preference
- [ ] `compilePreference.js` + unit tests (default backend, persistence,
  corrupt value → backend).
- [ ] `browserSupport.js` + unit tests (14 FQBNs, library gate, unknown FQBN).
- [ ] `browserCompile.js` adapter + unit tests for the four artifact shapes.
- [ ] Wire into `compileCode`:
  - read preference;
  - if browser, run preflight + browser compile;
  - on error, `console.warn` + return `backendCompile(payload, { reason })`;
  - record `compileSource` in the IndexedDB entry.
- [ ] Keep the existing backend path as a named helper, unchanged.

### P3 — F1 selector
- [ ] Add the compiler block to `F1MenuOverlay.jsx` (both branches; see §8).
- [ ] Pass `compilerPreference` / `setCompilerPreference` from `SimulatorPage`.
- [ ] Remove the `ESP32 Sim Engine` block on `origin/danish` when that branch is
  the one being deployed (do not carry it into `md`).
- [ ] Update the mobile F1 menu only if it exposes the same selector today
  (it does not on `md`).

### P4 — tests + evidence
- [ ] Unit: preference, support matrix, adapter, fallback codes, cache source.
- [ ] e2e `tests/e2e/compile-browser.spec.js`:
  1. backend default: `/api/compile` called, no worker request;
  2. F1 → In-browser, reload, preference persisted;
  3. AVR Uno compile with `/api/compile` **blocked** → hex artifact, runner
     boots, serial output matches;
  4. unsupported FQBN with browser preference → `/api/compile` receives the
     retry and the compile log shows the reason;
  5. worker/toolchain failure (route abort) → backend retry;
  6. per-family boot smoke: Pico (UF2), STM32 (bin), ESP32 (merged bin).
- [ ] Performance note: first AVR compile includes 94 MB toolchain + 0.95 MB
  pack; second compile should reuse the module (record cold/warm ms).
- [ ] `npm run build` green; `public/version.json` reverted.

### P5 — production hosting + rollout
- [ ] Publish `compile-assets/` to the static origin (hash-pinned, immutable).
- [ ] Set `VITE_COMPILE_ASSET_BASE` in the deployed build.
- [ ] Keep `backend` as the default until the browser matrix has boot evidence
  per family; flip the default only by product decision.
- [ ] Document the asset upload + hash verification in `docs/`.

---

## 6. Test matrix

| Case | Expected |
|---|---|
| preference unset | backend, `compileSource: 'backend'` |
| preference `browser`, Uno blink | browser hex, boots, `compileSource: 'browser'` |
| preference `browser`, Nano/Mega/Leonardo | same, correct FQBN pack |
| preference `browser`, Pico/Pico W/Pico 2/RV32 | UF2 base64 with `UF2BASE64:` prefix |
| preference `browser`, BluePill/F411 | raw base64 `.bin` |
| preference `browser`, ESP32/S3/C3/C6 | merged base64 `.bin`, `0xE9` app present |
| preference `browser`, unsupported FQBN | one logged reason + backend result |
| preference `browser`, unpacked library | one logged reason + backend result |
| toolchain 404/abort | one logged reason + backend result |
| worker throws | one logged reason + backend result |
| 180 s timeout | one logged reason + backend result |
| backend down + browser supported | browser result still returned |
| backend down + browser unsupported | honest failure, no artifact |
| cached browser result, preference backend | cache ignored, backend compile |
| reload after selecting browser | selection persists |

---

## 7. Risks and limits

- **First-load weight**: 94 MB toolchain + 1–30 MB pack. Use `Cache-Encoding`,
  immutable caching, a progress line in the compile log, and lazily create the
  worker only on the first browser compile.
- **Worker memory**: clang.wasm is 77 MB; ESP32 packs are 22–29 MB compressed.
  Keep one worker, one build at a time; terminate on timeout and fall back.
- **Coverage**: 14 FQBNs only; everything else stays backend. This is a feature
  toggle, not a migration.
- **Library surface**: packed catalog only in P1–P4. ZIP upload / GitHub SHA
  libraries remain backend until the library-manager port is scheduled.
- **Asset origin**: production needs an upload step outside this repo; until
  then the browser choice is dev-only (middleware) and falls back honestly in
  production if the origin is not configured.
- **`origin/danish` divergence**: the old engine block lives only there. The F1
  change must be applied on the branch that is actually deployed.

---

## 8. Branch note

- `md` (this checkout): no engine selector in F1; add the compiler selector.
- `origin/danish` (`8131e292`…`4d2757ab`): has `ESP32 Sim Engine`
  (`Backend QEMU` / `Frontend Engine`) and `esp32SimulationMode` plumbing.
  Replace that block with the compiler selector; leave the engine mode
  variables intact so the branch's ESP32 runner behavior is unchanged.
- No push/merge without the user's word.

---

## 9. Definition of done

- F1 shows exactly one compiler selector, backend selected by default.
- Browser compile works for the 14 FQBNs with real artifacts and boots in the
  runners; the compile log names the route.
- Every unsupported/failed case falls back to backend with a visible reason and
  never reuses a stale artifact.
- Preference persists across reloads.
- Unit + e2e evidence in §6; `npm run build` green; `public/version.json` clean.
