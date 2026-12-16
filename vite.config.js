import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import wasm from 'vite-plugin-wasm'
import path from 'path'
import { fileURLToPath } from 'url'
import fs from 'fs'
import { compileAssetsPlugin } from './vite-plugins/compile-assets.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const emulatorPath = env.VITE_EMULATOR_PATH
  const defaultEmulatorPath = '../openhw-studio-emulator'
  const dockerEmulatorPath = path.resolve(__dirname, 'src/emulator')
  
  let resolvedEmulatorPath = null
  if (emulatorPath) {
    resolvedEmulatorPath = path.resolve(__dirname, emulatorPath)
  } else if (fs.existsSync(path.resolve(__dirname, defaultEmulatorPath))) {
    resolvedEmulatorPath = path.resolve(__dirname, defaultEmulatorPath)
  } else if (fs.existsSync(dockerEmulatorPath)) {
    resolvedEmulatorPath = dockerEmulatorPath;
  }

  // Engine bytes: runners import by exact npm-shaped specifiers; these
  // aliases are the single resolution point (repo bytes now, npm packages
  // later — flip targets, not sources).
  //
  // WHY REPO BYTES (2026-10-20) and not the owner folders:
  //  1. the container build (Dockerfile / .github/workflows/deploy.yml)
  //     checks out ONLY this repo + openhw-studio-emulator — the owner
  //     folders do not exist there, and an alias to a missing path is a
  //     HARD BUILD FAILURE ("Could not load …"). This bit us for real:
  //     the owner's `esp32 emu/dist/` was deleted mid-session, so
  //     `npm run build` failed with ENOENT on worker-proxy.js.
  //  2. the owner rebuilds those folders every few minutes, so "dev reads
  //     the folder" can never equal "deploy reads a committed snapshot".
  // So every engine's bytes are committed under src/engines/<engine>/ and
  // dev + build + runtime fallback all read the same files. The vendor
  // mirrors under public/vendor/board-engines/ carry the same bytes plus
  // the OpenHW patches and stay in sync (see each README's refresh
  // recipe).
  //
  // Engine sourcing: the owner's live folders carry the newest engine work
  // (I2C/SPI mirror fixes), so when they exist they are the DEFAULT in this
  // working tree. `OPENHW_ENGINE_FROM=snapshot` forces the committed engine
  // bytes (CI/container behavior, where the owner folders do not exist).
  // `OPENHW_ENGINE_FROM=owner` still forces the folders explicitly.
  const picoFolder = '/home/danish1075/Documents/rp2350/Pico-emu/web';
  // (esp32Folder removed: legacy esp32-emu engine retired; all ESP32
  // boards boot on esp32sim via esp32sc-runner.)
  const stm32f4Folder = '/home/danish1075/Documents/stm32 F4/site';
  // STM32F4 now follows the same folder-first rule as Pico/ESP32: dev reads
  // the owner's build when it is present, snapshot/CI reads the byte-matched
  // committed mirror. The facade, emulator, glue and wasm are ONE matched set
  // (see docs/engine-bytes.md) — never mix a folder JS with a repo wasm.
  const engineSource = process.env.OPENHW_ENGINE_FROM;
  const engineFromOwner = engineSource === 'owner'
    || (engineSource !== 'snapshot' && fs.existsSync(picoFolder));
  // OPENHW_F4_ENGINE=npm is a benchmark-only A/B switch (old npm pair).
  // It is NOT a deploy mode: normal dev/build use the folder or the mirror.
  const f4EngineDir = process.env.OPENHW_F4_ENGINE === 'npm'
    ? path.resolve(__dirname, 'node_modules/stm32f4-emu/site')
    : (engineFromOwner && fs.existsSync(path.join(stm32f4Folder, 'emulator.js'))
      ? stm32f4Folder
      : path.resolve(__dirname, 'src/engines/stm32f4-emu'));
  // Engine bytes committed in THIS repo (dev + build + deploy + runtime
  // fallback all resolve the same files) — see the alias block below.
  const f1EngineDir = path.resolve(__dirname, 'src/engines/stm32f1-emu');
  const picoEngineDir = engineFromOwner
    ? picoFolder
    : path.resolve(__dirname, 'src/engines/pico-emu');
  // (esp32EngineDir removed with the legacy esp32-emu engine.)
  const ownerWasmEngineDir = env.VITE_COMPILE_ASSET_DIR
    ? path.resolve(env.VITE_COMPILE_ASSET_DIR, 'src/engine')
    : '/home/danish1075/Pictures/wasm-compiler/src/engine';
  const wasmEngineDir = engineSource !== 'snapshot' && fs.existsSync(path.join(ownerWasmEngineDir, 'index.js'))
    ? ownerWasmEngineDir
    : path.resolve(__dirname, 'src/compile/engine');

  const useAlias = !!resolvedEmulatorPath && fs.existsSync(resolvedEmulatorPath);

  // Derive backend proxy target from VITE_API_BASE_URL (or fallback to port 5001)
  let backendProxyTarget = 'http://localhost:5001';
  if (env.VITE_API_BASE_URL) {
    try {
      const parsedUrl = new URL(env.VITE_API_BASE_URL);
      backendProxyTarget = parsedUrl.origin;
    } catch (e) {
      // ignore invalid URL format
    }
  }

  return {
    plugins: [
      wasm(),
      compileAssetsPlugin(),
      react({
        // wt-esp32-emu: isolated emulator worktree used by the ESP32
        // component sweep lane (same sources, different checkout path);
        // without this the refresh preamble leaks into worker modules.
        exclude: [/src[\\\/]worker[\\\/].*/, /openhw-studio-emulator[\\\/].*/, /wt-esp32-emu[\\\/].*/],
      }),
      {
        name: 'version-generator',
        buildStart() {
          let appVer = '0.1.0';
          try {
            const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, 'package.json'), 'utf8'));
            if (pkg.version) appVer = pkg.version;
          } catch (e) {}

          const versionData = {
            version: appVer,
            buildTime: Date.now()
          };
          const publicVersionPath = path.resolve(__dirname, 'public/version.json');
          try {
            fs.writeFileSync(publicVersionPath, JSON.stringify(versionData, null, 2));
          } catch (e) {
            // Non-fatal if read-only
          }
        },
        generateBundle() {
          let appVer = '0.1.0';
          try {
            const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, 'package.json'), 'utf8'));
            if (pkg.version) appVer = pkg.version;
          } catch (e) {}

          this.emitFile({
            type: 'asset',
            fileName: 'version.json',
            source: JSON.stringify({
              version: appVer,
              buildTime: Date.now()
            }, null, 2)
          });
        }
      },
      {
        name: 'engine-precache',
        generateBundle(_options, bundle) {
          // Board engine = simulation worker + board runners + shared
          // registry/execute chunks + render/net workers + raw emulator
          // sources (emitted as ui-*.tsx / logic-*.ts) + wasm.
          // Hashed names change every build, so we emit the resolved list
          // here and sw.js precaches it at install time.
          const engineRe = [
            /^assets\/simulation\.worker-.*\.js$/,
            /^assets\/board\.worker-.*\.js$/,
            /^assets\/avr-runner-.*\.js$/,
            /^assets\/arm-runner-.*\.js$/,
            /^assets\/pico-runner-.*\.js$/,
            /^assets\/esp32-runner-.*\.js$/,
            /^assets\/stm32f1-runner-.*\.js$/,
            /^assets\/stm32f4-runner-.*\.js$/,
            /^assets\/rp2040-runner-.*\.js$/,
            /^assets\/execute-.*\.js$/,
            /^assets\/logic-.*\.js$/,
            /^assets\/emulatorLoader-.*\.js$/,
            /^assets\/display\.render\.worker-.*\.js$/,
            /^assets\/network\.worker-.*\.js$/,
            /^assets\/simulatorConstants-.*\.js$/,
            /^assets\/precompiledBinaries-.*\.js$/,
            /^assets\/guidedProject.*\.js$/,
            /^assets\/ui-.*\.tsx$/,
            /^assets\/logic-.*\.ts$/,
          ];
          const files = Object.keys(bundle)
            .filter((f) => engineRe.some((re) => re.test(f)))
            .map((f) => `/${f}`);
          // Any wasm emitted into the bundle (autowiring/grading engines)
          Object.keys(bundle).forEach((f) => {
            if (f.endsWith('.wasm') && !files.includes(`/${f}`)) files.push(`/${f}`);
          });
          // littlefs.wasm ships via public/wasm (not in bundle) — the sim
          // worker loads it for SD-card / filesystem emulation.
          if (!files.includes('/wasm/littlefs.wasm')) files.push('/wasm/littlefs.wasm');
          files.sort();
          this.emitFile({
            type: 'asset',
            fileName: 'engine-precache.json',
            source: JSON.stringify({ version: 1, buildTime: Date.now(), files }, null, 2),
          });
        }
      }
    ],
    define: {
      __APP_BUILD_TIME__: JSON.stringify(Date.now()),
      // Engine-development switch: runner picks the owner folder's matched
      // glue+wasm for the I2C/SPI/ADC fork path instead of the vendored
      // fork snapshot (which would otherwise hide new engine exports).
      __OPENHW_ENGINE_FROM_OWNER__: JSON.stringify(engineFromOwner),
    },
    worker: {
      format: 'es',
    },
    // ensure esbuild target supports optional catch binding and modern syntax
    esbuild: {
      target: 'es2020',
    },
    assetsInclude: ['**/*.wasm'],
    build: {
      target: 'es2020',
      minify: 'esbuild',
      cssMinify: true,
    },
    resolve: {
      alias: [
        ...(resolvedEmulatorPath ? [{
          find: /^@openhw\/emulator\/schema$/,
          replacement: path.join(resolvedEmulatorPath, 'src/components/component-schema.js'),
        }, {
          find: '@openhw/emulator',
          replacement: resolvedEmulatorPath,
        }] : []),
        // Pico: repo-committed bytes (src/engines/pico-emu) — the glue and
        // its wasm are ONE matched pair (md5 c3b784f0 + 0c74dffe, byte-equal
        // to the owner's `rp2350/Pico-emu/web` build of 2026-10-08).
        // The `.wasm?url` regex form is needed so the query survives
        // aliasing (exact strings don't match with ?url); the replacement
        // `$1` re-appends the query (@rollup/plugin-alias uses
        // String.replace semantics, so captures survive).
        // Pyodide board engine: single resolution point for the committed
        // peripheral model (bridge/peripherals/analog). The Pyodide runtime
        // itself is a CDN ESM module resolved in importEngine(); the Python
        // shims are fetched from the public vendor mirror at boot.
        { find: /^pyodide\/bridge$/, replacement: path.resolve(__dirname, 'src/engines/pyodide/src/bridge.js') },
        { find: /^pyodide\/analog$/, replacement: path.resolve(__dirname, 'src/engines/pyodide/src/analog.js') },
        { find: /^pyodide\/src\/(.*)$/, replacement: path.resolve(__dirname, 'src/engines/pyodide/src') + '/$1' },
        { find: /^pyodide$/, replacement: path.resolve(__dirname, 'src/engines/pyodide/src/runtime.js') },
        { find: /^microbit-emu\/lsm303$/, replacement: path.resolve(__dirname, 'src/engines/microbit/lsm303.ts') },
        { find: /^unkernel\/assets$/, replacement: path.resolve(__dirname, 'src/engines/unkernel/index.ts') },
        { find: 'pico-emu/picoemu.wasm.js', replacement: path.join(picoEngineDir, 'picoemu.wasm.js') },
        { find: /^pico-emu\/picoemu\.wasm\.wasm(\?.*)?$/, replacement: path.join(picoEngineDir, 'picoemu.wasm.wasm') + '$1' },
        // (esp32-emu SAB proxy alias removed: engine retired.)
        // STM32F1 — repo-canonical owner engine bytes (src/engines/… is the
        // single resolution point for dev AND deploy).
        //
        // Why NOT the owner folder (`/home/…/stm32 emu blue pill/pkg`):
        //  1. the folder is a moving target — the owner rebuilds the wasm
        //     every few minutes while working on the CPU core, so "dev
        //     reads the folder" can never equal "deploy reads a committed
        //     snapshot" for more than minutes at a time;
        //  2. the container build (Dockerfile / CI, .github/workflows/
        //     deploy.yml) checks out ONLY this repo + openhw-studio-emulator
        //     — the owner folders do not exist there, and an alias to a
        //     missing path is a HARD BUILD FAILURE ("Could not load …").
        // So the bytes are committed here, copied verbatim from the owner's
        // build (see src/engines/stm32f1-emu/README.md for provenance +
        // the refresh recipe), and dev/deploy/fallback all read them.
        //
        // The wasm-bindgen glue resolves its wasm relative to ITSELF
        // (new URL('stm32_bluepill_wasm_bg.wasm', import.meta.url)), so the
        // glue and the wasm must sit side by side — they do, in pkg/.
        // Aliased per specifier (most specific first): an alias to a
        // directory does NOT carry the package "exports" map, so the
        // subpaths the runner imports must be listed explicitly.
        { find: 'stm32f1-emu/pkg/emulator.js', replacement: path.join(f1EngineDir, 'pkg/emulator.js') },
        { find: 'stm32f1-emu/pkg/stm32f1.js', replacement: path.join(f1EngineDir, 'pkg/stm32f1.js') },
        { find: 'stm32f1-emu/emulator', replacement: path.join(f1EngineDir, 'pkg/emulator.js') },
        { find: 'stm32f1-emu', replacement: path.join(f1EngineDir, 'pkg/stm32f1.js') },
        // UNO R4 (@danish9661/uno-r4-emulator): committed mirror of the
        // dual-engine package (RA4M1 + ESP32-S3 workers). The session
        // facade spawns its own workers from the vendor mirror paths
        // (public/vendor/board-engines/uno-r4/), so this alias only
        // resolves the facade import itself.
        { find: 'uno-r4-emulator', replacement: path.join(__dirname, 'src/engines/uno-r4/js/index.js') },
        // STM32F4: adopted the owner's faster build 2026-11-27. The old
        // folder-first alias was suspended while the folder was mid-rebuild;
        // it is now byte-matched to the committed mirror (facade/emulator/
        // glue/wasm, see docs/engine-bytes.md) and carries translated-block
        // execution (opt-in `tb`, enabled by stm32f4-runner.ts). Anchored
        // regexes avoid the `stm32f4-emu/vendor/...` prefix matching the
        // bare `stm32f4-emu/vendor` specifier.
        { find: /^stm32f4-emu$/, replacement: path.join(f4EngineDir, 'stm32f4.js') },
        { find: /^stm32f4-emu\/stm32f4$/, replacement: path.join(f4EngineDir, 'stm32f4.js') },
        { find: /^stm32f4-emu\/vendor$/, replacement: path.join(f4EngineDir, 'vendor/stm32_periph_wasm.js') },
        { find: /^stm32f4-emu\/wasm(\?.*)?$/, replacement: path.join(f4EngineDir, 'vendor/stm32_periph_wasm_bg.wasm') + '$1' },
        { find: /^stm32f4-emu\/svd\/([^?]+)(\?.*)?$/, replacement: path.join(f4EngineDir, 'vendor/$1') + '$2' },
        // node:crypto has no browser build. The only in-repo consumer is
        // esp32-emu's partition-table MD5 (custom CSV path, never hit on
        // merged-bin boot) — stub it so the worker-entry transform loads.
        { find: 'node:crypto', replacement: path.resolve(__dirname, 'src/worker/shims/node-crypto-stub.ts') },
        {
          find: /^arduino-compiler-wasm$/,
          replacement: path.join(wasmEngineDir, 'index.js'),
        },
        {
          find: /^arduino-compiler-wasm\/(.*)$/,
          replacement: path.join(wasmEngineDir, '$1'),
        },
      ],
    },
    optimizeDeps: {
      // Board-engine emulators are worker-side ES modules with node:fs
      // fallbacks + relative wasm fetches. Pre-bundling them into
      // .vite/deps breaks resolution (deep subpaths, wasm URLs), so keep
      // them native: vite serves them as transformable ESM with proper
      // relative URLs. (Pico works pre-bundled today; excluding it too
      // keeps all four engines on one predictable path.)
      include: useAlias ? [] : ['@openhw/emulator'],
      exclude: ['@openhw/emulator', 'pico-emu', 'stm32f1-emu', 'stm32f4-emu', 'esp32-emu'],
      esbuildOptions: {
         plugins: [
           {
             name: 'raw-html',
             setup(build) {
               build.onResolve({ filter: /\.html\?raw$/ }, (args) => ({
                 path: path.resolve(path.dirname(args.importer), args.path.replace(/\?raw$/, '')),
                 namespace: 'raw-html',
               }))
               build.onLoad({ filter: /.*/, namespace: 'raw-html' }, (args) => ({
                 contents: `export default ${JSON.stringify(fs.readFileSync(args.path, 'utf8'))}`,
                 loader: 'js',
               }))
             },
           },
           {
             name: 'raw-ts',
             setup(build) {
               build.onResolve({ filter: /\.(ts|tsx)\?raw$/ }, (args) => ({
                 path: path.resolve(path.dirname(args.importer), args.path.replace(/\?raw$/, '')),
                 namespace: 'raw-ts',
               }))
               build.onLoad({ filter: /.*/, namespace: 'raw-ts' }, (args) => ({
                 contents: `export default ${JSON.stringify(fs.readFileSync(args.path, 'utf8'))}`,
                 loader: 'js',
               }))
             },
            },
          ],
       },
     },
     ssr: {
      noExternal: ['rp2040js', 'avr8js', '@openhw/emulator', 'littlefs'],
    },
    test: {
      environment: 'jsdom',
      include: ['tests/unit/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}'],
      deps: {
        inline: ['rp2040js', 'avr8js', '@openhw/emulator', 'littlefs'],
      }
    },
    server: {
      proxy: {
        '/api': {
          target: backendProxyTarget,
          changeOrigin: true,
        },
        '/auth': {
          target: backendProxyTarget,
          changeOrigin: true,
        },
      },
      headers: {
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Cross-Origin-Embedder-Policy': 'credentialless',
      },
      watch: {
        // .tmp-vitest holds live Playwright browser profiles (leveldb LOCK/
        // MANIFEST/Code Cache churn constantly during e2e). Without this,
        // vite pushes a full page reload mid-run and every in-flight cell
        // dies with "execution context was destroyed". Never remove.
        ignored: ['**/test-results/**', '**/playwright-report/**', '**/tests/fixtures/binary-cache/**', '**/.tmp-vitest/**']
      },
      fs: {
        allow: [
          path.resolve(__dirname, '..'),
          // Owner engine folders (outside the repo root): folder-first
          // engine bytes for pico / esp32 / stm32f4.
          '/home/danish1075/Documents/rp2350/Pico-emu',
          '/home/danish1075/Documents/esp32 emu',
          '/home/danish1075/Documents/stm32 F4',
          env.VITE_COMPILE_ASSET_DIR || '/home/danish1075/Pictures/wasm-compiler',
          ...(resolvedEmulatorPath ? [resolvedEmulatorPath] : []),
        ],
      },
    },
  }
})
