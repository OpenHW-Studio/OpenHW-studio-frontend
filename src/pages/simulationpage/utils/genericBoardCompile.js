import { boardCompToDisplayName } from "./hardwareUtils";
import { getCachedHex, setCachedHex } from "../../../services/offlineCache.js";
import { compileCode } from "../../../services/simulatorService.js";
import { COMPILER_MODES, getCompilerMode } from "../../../compile/compilePreference.js";
import { formatCompileProgress } from "../../../compile/compileProgress.js";

/**
 * Generic per-board compile domain: arduino sketches for every board family.
 * (library.txt read, shared-cache key, compileCode, cache write,
 *  boardHexMap + first-firmware-wins result.)
 *
 * Artifact + firmware-payload contract per board family:
 *   uno/nano  → artifacts ['hex','elf'], boardHexMap = compiled.hex (Intel HEX text)
 *   rp2040    → artifacts ['uf2','elf'], boardHexMap = compiled.hex (UF2BASE64:…)
 *   esp32     → artifacts ['bin','elf'], boardHexMap = base64 .bin (raw, no prefix)
 *   stm32f1/4 → artifacts ['bin','elf'], boardHexMap = base64 .bin (raw, no prefix)
 * Runners auto-detect (ELF magic / ':' HEX / raw bin) so payload shape drifts
 * don't break boot. MicroPython boards skip compile: the runner boots the
 * bundled MP image + injects main.py over the REPL (see runners + gap docs).
 *
 * Pure function of (args, ctx); returns { result }. Mutations flow through
 * ctx.boardHexMap.
 */
export async function compileGenericBoard(args, ctx) {
  const {
    boardComp,
    kind,
    targetFqbn,
    compileUnit,
    compileSource,
    projectFiles,
    activeCodeFileId,
    code,
  } = args;
  const {
    boardHexMap,
    boardElfMap,
    boardBleMap,
    appendConsoleEntry,
    logSerial,
    logCompileSummary,
    setCompileStatus,
  } = ctx;
  let { result } = ctx;
            const libFile = (projectFiles || []).find(f => f.path === `project/${boardComp.id}/library.txt`)
              || (projectFiles || []).find(f => f.path === 'project/library.txt' || f.name === 'library.txt');
            const librariesTxt = libFile
              ? (libFile.id === activeCodeFileId ? code : (libFile.content || ''))
              : '';

            // USB-CDC mode (board attr `usbCdc`): the guest keeps arduino-pico's
            // `Serial` (the real USB CDC device) instead of the UART0 monitor
            // path, so the USB-DEV cell can prove the CDC itself. It changes
            // the compiled source, so it MUST be part of the cache key.
            const usbCdcAttr = String((boardComp && boardComp.attrs && boardComp.attrs.usbCdc) ?? '').toLowerCase();
            const usbCdcMode = usbCdcAttr === '1' || usbCdcAttr === 'true' || usbCdcAttr === 'on' || usbCdcAttr === 'yes';

            const rawBuilder = boardComp?.attrs?.builder;
            const resolvedBuilder = typeof rawBuilder === 'string'
              ? rawBuilder.trim()
              : (rawBuilder && typeof rawBuilder === 'object'
                ? String(rawBuilder.value ?? rawBuilder.default ?? '').trim()
                : '');
            const boardBuilder = resolvedBuilder === 'arduino-pico' ? 'arduino-cli' : resolvedBuilder;
            const cacheKeyBoard = `${kind}:${boardComp.id}${usbCdcMode ? ':usbcdc' : ''}${boardBuilder ? `:${boardBuilder}` : ''}:${getCompilerMode()}`;
            const cacheSource = [
              compileSource,
              targetFqbn,
              ...compileUnit.files.map((f) => `${f.name}\n${f.content || ''}`),
              librariesTxt,
            ].join('\n/*__SPLIT__*/\n');

            appendConsoleEntry(
              "info",
              `Compiling for ${boardCompToDisplayName(boardComp, kind)}${getCompilerMode() === COMPILER_MODES.BROWSER ? " (in-browser)" : ""}...`,
              "simulator",
            );
            let compiled = await getCachedHex(cacheSource, cacheKeyBoard);
            if (compiled) {
              logSerial(`Using cached compilation for ${boardComp.id}...`);
            } else {
              logSerial(`Compiling ${boardComp.id}...`);
              // Per-family artifacts: the backend registry decides supported
              // names; arduino-cli emits them from the installed core.
              // Pico kinds: rp2040/rp2350/rp2354b + pico_w/pico_2_w/pico_eth/pico_2_eth.
              // STM32 kinds: stm32f1/stm32f4 + all variant kinds (start with
              // 'stm32' / contain 'f103'/'f4' — same bin+elf contract).
              const isPicoKind = kind === 'rp2040' || kind === 'rp2350' || kind === 'rp2354b' || String(kind || '').startsWith('pico');
              const isStmKind = String(kind || '').startsWith('stm32') || kind === 'stm32f1' || kind === 'stm32f4';
              const artifacts =
                isPicoKind ? ['uf2', 'elf'] :
                String(kind || '').startsWith('esp32') ? ['bin', 'elf'] :
                isStmKind ? ['bin', 'elf'] :
                ['hex', 'elf'];
              // Pico Serial compat: arduino-pico `Serial` is USB CDC, which
              // pico-emu does not model — UART0 (GP0/GP1) is the monitor
              // path. Rewrite bare `Serial.` → `Serial1.` (word-boundary,
              // Serial1/Serial2 untouched) before compile.
              //
              // GLOBAL replace (the `g` flag is load-bearing): without it
              // `String.replace` rewrites only the FIRST `Serial.` in the
              // sketch, so every LATER print/println stayed on USB CDC and
              // was silently dropped by the guest (arduino-pico's
              // `SerialUSB::write` discards data while the CDC is not
              // connected). Symptom seen live 2026-10-20 on every Pico
              // board: the sketch's first output line never reached the
              // monitor and the Pico-2 EEPROM cell produced NO serial at
              // all (its payload prints all sat on the CDC).
              let effectiveSource = compileSource;
              let effectiveFiles = compileUnit.files;
              if (isPicoKind && !usbCdcMode) {
                const rewriteSerial = (src) => String(src || '').replace(/\bSerial\.(?![0-9])/g, 'Serial1.');
                // Only rewrite when the sketch actually uses bare Serial.
                if (/\bSerial\.(?![0-9])/.test(String(compileSource || ''))) {
                  effectiveSource = rewriteSerial(compileSource);
                }
                effectiveFiles = (compileUnit.files || []).map((f) =>
                  /\bSerial\.(?![0-9])/.test(String(f.content || ''))
                    ? { ...f, content: rewriteSerial(f.content) }
                    : f,
                );
              }
              try {
                const compilePayload = {
                  code: effectiveSource,
                  files: effectiveFiles,
                  sketchName: compileUnit.sketchName,
                  fqbn: targetFqbn,
                  target: kind,
                  builder: boardBuilder || undefined,
                  libraries_txt: librariesTxt,
                  artifacts,
                  // Board-derived language (python/assembly boards never
                  // reach arduino-cli; this is always 'arduino' here, but
                  // explicit so the e2e payload assertion is unambiguous).
                  language: compileUnit.language || 'arduino',
                };
                if (typeof window !== 'undefined') {
                  window.__openhwLastCompilePayload = compilePayload;
                }
                compiled = await compileCode(compilePayload, {
                  forceBackend: boardBuilder === 'pico-sdk' || boardBuilder === 'esp-idf',
                  // ESP32 Xtensa links that overflow IRAM0 under ld.lld retry
                  // with GNU ld.bfd (Bluedroid-class sketches, FEATURES #17):
                  // that retry alone runs >80 s in wasm, so the whole compile
                  // legitimately exceeds the 180 s worker timeout and was
                  // terminated mid-link. Give esp32-family compiles room.
                  timeoutMs: String(targetFqbn || '').startsWith('esp32:') ? 600000 : undefined,
                  onProgress: (event) => {
                    if (!event) return;
                    const formatted = formatCompileProgress(event);
                    if (formatted) setCompileStatus?.(formatted);
                    if (event.phase === "fallback" || event.level === "warn") {
                      appendConsoleEntry("warn", event.message, "simulator");
                    } else if (event.phase === "browser-start" || event.phase === "browser-done") {
                      appendConsoleEntry("info", event.message, "simulator");
                    }
                  },
                });
                setCachedHex(cacheSource, cacheKeyBoard, compiled);
              } catch (compileErr) {
                if (typeof window !== 'undefined') {
                  // Failure side-channel for the /report error collector
                  // (success path below only fires when an artifact exists).
                  window.__openhwLastCompileResult = {
                    success: false,
                    fqbn: targetFqbn,
                    boardId: boardComp.id,
                    compileSource: 'failed',
                    // Browser-attempt reason must survive the backend
                    // retry masking it (see compileCode fallback record).
                    compilerFallback: compileErr?.compilerFallback || null,
                    browserError: compileErr?.code === 'E_BROWSER_COMPILE'
                      ? { code: compileErr.code, message: String(compileErr.message || '') }
                      : null,
                    errorCode: compileErr?.code || null,
                    error: String(compileErr?.message || compileErr || 'Compile failed'),
                    diagnostics: compileErr?.diagnostics || null,
                    browserCompile: compileErr?.browserCompile || null,
                    finishedAt: Date.now(),
                  };
                }
                throw compileErr;
              }
            }

            boardHexMap[boardComp.id] = compiled.hex;
            if (boardElfMap && typeof compiled?.elf === 'string' && compiled.elf) {
              boardElfMap[boardComp.id] = compiled.elf.startsWith('ELFBASE64:')
                ? compiled.elf.slice('ELFBASE64:'.length)
                : compiled.elf;
            }
            if (boardBleMap && (
              /btcble/i.test(String(compiled?.fqbn || targetFqbn || ''))
              || /^\s*#\s*include\s*[<"](?:BLE|BTstackLib|SerialBT|BluetoothAudio|BluetoothHCI|BluetoothHIDMaster|KeyboardBLE|MouseBLE|JoystickBLE|KeyboardBT|MouseBT|JoystickBT|HID_Bluetooth)\.h[>"]/m.test(String(compileSource || code || ''))
            )) {
              boardBleMap[boardComp.id] = true;
            }
            if (typeof window !== 'undefined') {
              // Debug side-channel for e2e: which compiler produced the
              // artifact, and why a browser attempt fell back.
              window.__openhwLastCompileResult = {
                success: true,
                fqbn: targetFqbn,
                boardId: boardComp.id,
                compileSource: compiled.compileSource || 'backend',
                compilerFallback: compiled.compilerFallback || null,
                artifactType: compiled.artifactType || null,
                cache: compiled.cache || null,
                totalMs: compiled.totalMs || null,
                browserCompile: compiled.browserCompile
                  ? {
                      family: compiled.browserCompile.family || null,
                      packs: compiled.browserCompile.packs || null,
                      steps: (compiled.browserCompile.steps || []).map((s) => ({
                        name: s.name, tool: s.tool, exit: s.exit, ms: s.ms, fatal: !!s.fatal,
                      })),
                    }
                  : null,
                diagnostics: compiled.diagnostics || null,
                finishedAt: Date.now(),
              };
            }
            logCompileSummary(compiled, boardComp, kind);
            if (!result) result = compiled;

  return { result };
}
