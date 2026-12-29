import axios from 'axios';
import { getAdminToken, getToken } from './authService.js';
import { resolveServerUrl } from '../config/serverRouting';
import { BROWSER_COMPILE_CACHE_REVISION, COMPILER_MODES, getCompilerMode } from '../compile/compilePreference.js';
import { captureError, summarizeCompileError } from './errorReport.js';

export const API_BASE_URL = import.meta.env.VITE_API_BASE_URL ? `${import.meta.env.VITE_API_BASE_URL}` : '/api';
const COMPILER_URL = API_BASE_URL;
const API_ORIGIN = COMPILER_URL.replace(/\/api$/, '');

// ─── Frontend IndexedDB Compile Cache for Uno & Pico ───────────────────────
const DB_NAME = 'OpenHW_Compile_Cache';
const DB_VERSION = 1;
const STORE_NAME = 'compile_results';

function getIndexedDB() {
    return new Promise((resolve, reject) => {
        const request = window.indexedDB.open(DB_NAME, DB_VERSION);
        request.onupgradeneeded = (e) => {
            const db = e.target.result;
            if (!db.objectStoreNames.contains(STORE_NAME)) {
                db.createObjectStore(STORE_NAME);
            }
        };
        request.onsuccess = (e) => resolve(e.target.result);
        request.onerror = (e) => reject(e.target.error);
    });
}

async function getLocalCompileCache(hash) {
    try {
        const db = await getIndexedDB();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(STORE_NAME, 'readonly');
            const store = tx.objectStore(STORE_NAME);
            const req = store.get(hash);
            req.onsuccess = () => resolve(req.result || null);
            req.onerror = () => reject(req.error);
        });
    } catch {
        return null;
    }
}

async function setLocalCompileCache(hash, data) {
    try {
        const db = await getIndexedDB();
        
        // Save the current item with a timestamp for LRU tracking
        const entry = { ...data, timestamp: Date.now() };
        
        await new Promise((resolve, reject) => {
            const tx = db.transaction(STORE_NAME, 'readwrite');
            const store = tx.objectStore(STORE_NAME);
            const req = store.put(entry, hash);
            req.onsuccess = () => resolve();
            req.onerror = () => reject(req.error);
        });

        // Prune database: keep only the 10 most recently used entries
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        
        const allKeysRequest = store.getAllKeys();
        allKeysRequest.onsuccess = () => {
            const keys = allKeysRequest.result;
            const allItemsRequest = store.getAll();
            allItemsRequest.onsuccess = () => {
                const items = allItemsRequest.result;
                const entries = keys.map((key, i) => ({ key, timestamp: items[i].timestamp || 0 }));
                
                if (entries.length > 10) {
                    entries.sort((a, b) => a.timestamp - b.timestamp); // oldest first
                    const toDelete = entries.slice(0, entries.length - 10);
                    for (const item of toDelete) {
                        store.delete(item.key);
                    }
                    console.log(`[Compile Cache] 🧹 Pruned ${toDelete.length} oldest entries from client-side IndexedDB.`);
                }
            };
        };
    } catch (err) {
        console.warn('[Compile Cache] IndexedDB error:', err);
    }
}

/**
 * Board → default firmware artifacts requested from the compiler-worker.
 * The backend derives the same defaults from the fqbn, so this is only
 * about being explicit: the frontend states what it will consume.
 *   Uno (avr)      → hex (simulator) + elf (GDB)
 *   Pico (rp2040)  → uf2 (simulator) + elf (GDB)
 *   ESP32          → bin (merged flash image @0) + elf (GDB)
 *   STM32F1/F4     → bin (raw flash image) + elf (GDB)
 *   Retro (8086emu)→ asm passthrough (assembled in-WASM; no compiler call)
 */
export const DEFAULT_ARTIFACTS_BY_FAMILY = Object.freeze({
    avr: Object.freeze(['hex', 'elf']),
    rp2040: Object.freeze(['uf2', 'elf']),
    esp32: Object.freeze(['bin', 'elf']),
    stm32: Object.freeze(['bin', 'elf']),
    retro: Object.freeze(['asm']),
});

export function defaultArtifactsForFqbn(fqbn) {
    const lowered = String(fqbn || '').toLowerCase();
    if (lowered.includes('rp2040')) return [...DEFAULT_ARTIFACTS_BY_FAMILY.rp2040];
    if (lowered.includes('esp32')) return [...DEFAULT_ARTIFACTS_BY_FAMILY.esp32];
    if (lowered.includes('stm32') || lowered.includes('stmicroelectronics')) return [...DEFAULT_ARTIFACTS_BY_FAMILY.stm32];
    if (lowered.startsWith('retro:')) return [...DEFAULT_ARTIFACTS_BY_FAMILY.retro];
    return [...DEFAULT_ARTIFACTS_BY_FAMILY.avr];
}

/**
 * Read one artifact out of a compile response, regardless of whether the
 * caller uses the new `artifacts` map or the legacy top-level fields.
 * Returns { fileName, encoding, data } or null.
 */
export function getResponseArtifact(compiled, name) {
    const entry = compiled?.artifacts?.[name];
    if (entry && typeof entry.data === 'string') return entry;
    if (name === 'hex' && typeof compiled?.hex === 'string' && compiled.hex) {
        return { fileName: compiled.artifactName || 'firmware.hex', encoding: 'utf8', data: compiled.hex.startsWith('UF2BASE64:') ? compiled.hex : compiled.hex };
    }
    if (name === 'uf2' && typeof compiled?.hex === 'string' && compiled.hex.startsWith('UF2BASE64:')) {
        return { fileName: compiled.artifactName || 'firmware.uf2', encoding: 'base64', data: compiled.hex.slice('UF2BASE64:'.length) };
    }
    // ESP32/STM32 `.bin` arrives as raw base64 (no prefix) in the artifacts
    // map; the legacy top-level `hex` field may also carry it when bin is
    // the primary artifact type.
    if (name === 'bin') {
        if (typeof compiled?.hex === 'string' && compiled.hex && compiled.artifactType === 'bin') {
            return { fileName: compiled.artifactName || 'firmware.bin', encoding: 'base64', data: compiled.hex };
        }
    }
    if (name === 'elf' && typeof compiled?.elf === 'string' && compiled.elf) {
        const raw = compiled.elf.startsWith('ELFBASE64:') ? compiled.elf.slice('ELFBASE64:'.length) : compiled.elf;
        return { fileName: compiled.elfName || 'firmware.elf', encoding: 'base64', data: raw };
    }
    return null;
}

async function computePayloadHash(payload, compilerMode = COMPILER_MODES.BACKEND) {
    const data = {
        code: payload.code || '',
        files: Array.isArray(payload.files)
            ? payload.files.map(f => ({ name: f.name, content: f.content })).sort((a, b) => a.name.localeCompare(b.name))
            : [],
        fqbn: payload.fqbn || 'arduino:avr:uno',
        builder: payload.builder || 'arduino-cli',
        libraries_txt: payload.libraries_txt || '',
        artifacts: Array.isArray(payload.artifacts) ? [...payload.artifacts].sort() : []
    };
    // Backend entries keep the historical key (no `compiler` field) so the
    // existing IndexedDB cache stays valid. Browser entries get their own key
    // namespace: a browser artifact is never served to a backend-default user.
    if (compilerMode === COMPILER_MODES.BROWSER) {
        data.compiler = `${COMPILER_MODES.BROWSER}:r${BROWSER_COMPILE_CACHE_REVISION}`;
    }
    const str = JSON.stringify(data);
    const msgUint8 = new TextEncoder().encode(str);
    const hashBuffer = await window.crypto.subtle.digest('SHA-1', msgUint8);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
}
// ─────────────────────────────────────────────────────────────────────────────

const getUserAuthConfig = () => {
    const token = getToken();
    return token ? { headers: { Authorization: `Bearer ${token}` } } : {};
};

const getAdminAuthConfig = () => {
    const adminToken = getAdminToken();
    const userToken = getToken();
    console.log("[SimulatorService] Auth Tokens - Admin:", !!adminToken, "User:", !!userToken);
    const token = adminToken || userToken;
    return token ? { headers: { Authorization: `Bearer ${token}` } } : {};
};

/**
 * Compile seam shared by every caller in the simulator.
 *
 * Legacy contract (kept): pass `artifacts` (e.g. ['hex','elf'] or
 * ['uf2','elf','map']) alongside `fqbn`; the backend returns an `artifacts`
 * map with exactly those files plus the legacy top-level `hex`/`elf` fields.
 */
function emitCompileProgress(onProgress, event) {
    if (!onProgress) return;
    try {
        onProgress(event);
    } catch {
        // A UI logger must never break a compile.
    }
}

function backendCompileErrorMessage(error) {
    if (error.response && error.response.data && error.response.data.diagnostics) {
        const diagnostics = error.response.data.diagnostics || {};
        const stage = diagnostics.stage ? ` stage=${diagnostics.stage}` : '';
        const category = diagnostics.category ? ` category=${diagnostics.category}` : '';
        const highlights = Array.isArray(diagnostics.highlights) ? diagnostics.highlights.slice(0, 6).join('\n') : '';
        const hint = diagnostics.hint ? `\nHint: ${diagnostics.hint}` : '';
        const details = (error.response.data.details || '').trim();
        const body = highlights || details || error.response.data.error || 'Unknown compile failure';
        return `Compilation Failed:${stage}${category}\n${body}${hint}`;
    }
    return null;
}

/**
 * The backend is the reference compiler: POST /api/compile and map the
 * response/errors exactly as before the in-browser route existed.
 */
const sleepMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Poll-based compile avoids proxy/CDN 60-100s request timeouts on slow
 * toolchains (such as cold ESP32 builds), falling back to synchronous
 * POST /api/compile if /compile/async is unavailable.
 */
async function compileOnBackend(payload) {
    const authConfig = getUserAuthConfig();
    const tClientStart = Date.now();
    console.info('[BackendCompile] Request:', { board: payload?.board, fqbn: payload?.fqbn, compilerUrl: COMPILER_URL });
    try {
        const asyncStart = await axios.post(`${COMPILER_URL}/compile/async`, payload, {
            ...authConfig,
            timeout: 30000,
        });
        const jobId = asyncStart?.data?.jobId;
        if (jobId) {
            console.info('[BackendCompile] Polling job:', jobId);
            const deadline = Date.now() + 5 * 60 * 1000;
            let pollErrors = 0;
            let pollAttempt = 0;
            while (Date.now() < deadline) {
                const delayMs = pollAttempt < 5 ? 400 : (pollAttempt < 15 ? 800 : 1200);
                pollAttempt += 1;
                await sleepMs(delayMs);
                try {
                    const statusRes = await axios.get(`${COMPILER_URL}/compile/jobs/${encodeURIComponent(jobId)}`, {
                        ...authConfig,
                        timeout: 15000,
                    });
                    pollErrors = 0;
                    const job = statusRes?.data;
                    if (job?.status === 'done') {
                        if (job.result && (job.result.hex || job.result.buildId)) {
                            console.info('[BackendCompile] Done in', `${Date.now() - tClientStart}ms`, { cache: job.result.cache, timing: job.result.timing || null });
                            return job.result;
                        }
                        throw new Error('No hex returned from compiler');
                    }
                    if (job?.status === 'failed') {
                        console.warn('[BackendCompile] Failed in', `${Date.now() - tClientStart}ms`, job.error?.timing || job.error || {});
                        throw { response: { status: job.httpStatus || 400, data: job.error || {} } };
                    }
                } catch (pollErr) {
                    if (pollErr?.response && pollErr.response.status !== 502 && pollErr.response.status !== 503 && pollErr.response.status !== 504) {
                        throw pollErr;
                    }
                    pollErrors += 1;
                    if (pollErrors >= 5) throw pollErr;
                }
            }
            throw new Error('Compilation timed out after 5 minutes');
        }
    } catch (asyncErr) {
        const status = asyncErr?.response?.status;
        // Only fall back to synchronous POST /compile when the endpoint does not exist.
        if (status !== 404 && status !== 405) {
            const mapped = backendCompileErrorMessage(asyncErr);
            if (mapped) throw new Error(mapped);
            throw asyncErr;
        }
    }

    try {
        const response = await axios.post(`${COMPILER_URL}/compile`, payload, authConfig);
        if (response.data && (response.data.hex || response.data.buildId)) {
            console.info('[BackendCompile] Sync done in', `${Date.now() - tClientStart}ms`, { cache: response.data.cache, timing: response.data.timing || null });
            return response.data;
        }
        throw new Error('No hex returned from compiler');
    } catch (error) {
        console.warn('[BackendCompile] Sync failed in', `${Date.now() - tClientStart}ms`, error?.response?.data?.timing || error?.message);
        const mapped = backendCompileErrorMessage(error);
        if (mapped) throw new Error(mapped);
        throw error;
    }
}

function normalizeFailureReason(error) {
    const message = String(error?.message || error || 'unknown browser compile failure');
    const lines = message.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const errLine = lines.find((l) => /\b(fatal )?error:/i.test(l));
    const head = lines[0] || '';
    const focused = errLine && errLine !== head ? `${head} | ${errLine}` : message;
    const oneLine = focused.replace(/\s+/g, ' ').trim();
    return oneLine.length > 400 ? `${oneLine.slice(0, 400)}…` : oneLine;
}

/**
 * Compiles an Arduino sketch through the user's chosen compiler.
 *
 * `backend` (default) is today's POST /api/compile path, unchanged.
 * `browser` runs the hash-pinned WASM toolchain in a module worker and only
 *          retries on the backend when it cannot produce a real artifact; the
 *          retry carries `compilerFallback` + a logged reason.
 *
 * Cache keys are compiler-scoped: a browser artifact is never served to a
 * backend-default user.
 *
 * @param {object|string} input compile payload (or bare sketch source)
 * @param {{ onProgress?: (event: object) => void, forceBackend?: boolean }} [options]
 */
const RP2040_BT_INCLUDE_RE = /^\s*#\s*include\s*[<"](?:BLE|BTstackLib|SerialBT|BluetoothAudio|BluetoothHCI|BluetoothHIDMaster|KeyboardBLE|MouseBLE|JoystickBLE|KeyboardBT|MouseBT|JoystickBT|HID_Bluetooth)\.h[>"]/m;

export async function compileCode(input, options = {}) {
    const payload = typeof input === 'string' ? { code: input } : (input || {});
    let targetFqbn = String(payload.fqbn || '').trim();
    if (/^rp2040:rp2040:rpipico2?w$/i.test(targetFqbn)) {
        const allSrc = [
            String(payload.code || ''),
            ...(Array.isArray(payload.files) ? payload.files.map((f) => String(f?.content || '')) : []),
        ].join('\n');
        if (RP2040_BT_INCLUDE_RE.test(allSrc)) {
            targetFqbn = `${targetFqbn}:ipbtstack=ipv4btcble`;
            payload.fqbn = targetFqbn;
        }
    }
    if (!Array.isArray(payload.artifacts) || payload.artifacts.length === 0) {
        payload.artifacts = defaultArtifactsForFqbn(targetFqbn);
    }
    const loweredFqbn = targetFqbn.toLowerCase();
    const isArmBoard = loweredFqbn.includes('rp2040') || loweredFqbn.includes('esp32')
        || loweredFqbn.includes('stm32') || loweredFqbn.includes('stmicroelectronics');
    const isUnoOrPico = targetFqbn.includes('avr') || isArmBoard
        || payload.target === 'uno' || payload.target === 'pico'
        || payload.target === 'esp32' || payload.target === 'stm32f1' || payload.target === 'stm32f4'
        || payload.target === 'rp2040';
    const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;
    const mode = options.forceBackend ? COMPILER_MODES.BACKEND : getCompilerMode();
    let backendHash = '';
    let fallback = null;

    const setCache = async (hash, data) => {
        if (!hash) return;
        try {
            await setLocalCompileCache(hash, data);
        } catch (e) {
            console.warn('[Compile Cache] Client cache write error:', e);
        }
    };

    if (mode === COMPILER_MODES.BROWSER) {
        let browserHash = '';
        try {
            browserHash = await computePayloadHash(payload, COMPILER_MODES.BROWSER);
            const cachedResult = await getLocalCompileCache(browserHash);
            if (cachedResult && cachedResult.hex && cachedResult.compileSource === COMPILER_MODES.BROWSER) {
                console.log('[Compile Cache] 🟢 in-browser compile cache hit.');
                setTimeout(() => { setLocalCompileCache(browserHash, cachedResult); }, 50);
                emitCompileProgress(onProgress, {
                    phase: 'cache',
                    level: 'info',
                    message: 'Using the cached in-browser compile.',
                });
                return cachedResult;
            }
        } catch (e) {
            console.warn('[Compile Cache] Client cache lookup error:', e);
        }

        emitCompileProgress(onProgress, {
            phase: 'browser-start',
            level: 'info',
            message: `Compiling for ${targetFqbn || 'the board'} in the browser...`,
        });

        const startedAt = (globalThis.performance?.now?.() ?? Date.now());
        // Retry once on cold-start-class failures before backend
        // fallback: the first compile in a fresh page/context races
        // compile-worker boot (worker module + clang.wasm load,
        // registry/manifest fetch) and intermittently fell back to
        // the backend roughly every other run (T2 alternation), while
        // warm consecutive compiles always stayed in-browser. A
        // genuine compile error fails identically on retry and still
        // falls back after the second attempt.
        let browserError = null;
        for (let attempt = 0; attempt < 2 && !browserError; attempt++) {
            try {
                const { compileInBrowser } = await import('../compile/browserCompile.js');
                const result = await compileInBrowser(payload, {
                    timeoutMs: options.timeoutMs,
                    onProgress: (event) => emitCompileProgress(onProgress, {
                        phase: event?.phase || 'browser',
                        level: 'debug',
                        detail: event?.detail,
                        percent: event?.percent,
                    }),
                });
                const elapsedMs = Math.round((globalThis.performance?.now?.() ?? Date.now()) - startedAt);
                await setCache(browserHash, result);
                emitCompileProgress(onProgress, {
                    phase: 'browser-done',
                    level: 'info',
                    message: `In-browser compile finished in ${(elapsedMs / 1000).toFixed(1)} s.`,
                    ms: elapsedMs,
                });
                return result;
            } catch (error) {
                if (error?.code === 'E_BROWSER_CANCELLED') throw error;
                const coldFailure = ['E_BROWSER_COMPILE', 'E_BROWSER_WORKER', 'E_BROWSER_TIMEOUT', 'E_BROWSER_ASSET'].includes(error?.code || '')
                    || /HTTP \d{3}|failed to fetch|networkerror|load failed/i.test(String(error?.message || ''));
                if (attempt === 0 && coldFailure) {
                    console.warn(`[Compile] cold in-browser compile failed (${error?.code || 'E_BROWSER_COMPILE'}): ${String(error?.message || '').slice(0, 200)} — retrying once before backend fallback`);
                    continue;
                }
                browserError = error;
            }
        }
        if (browserError) {
            const error = browserError;
            const message = String(error?.message || '');
            const inferredCode = /HTTP \d{3}|failed to fetch|networkerror|load failed/i.test(message)
                ? 'E_BROWSER_ASSET'
                : 'E_BROWSER_COMPILE';
            const code = error?.code === 'E_BROWSER_WORKER' && /timed out/i.test(message)
                ? 'E_BROWSER_TIMEOUT'
                : (error?.code === 'E_BROWSER_COMPILE'
                    && /HTTP \d{3}|failed to fetch|networkerror|load failed/i.test(message)
                    ? 'E_BROWSER_ASSET'
                    : (error?.code || inferredCode));
            const reason = normalizeFailureReason(error);
            fallback = { code, reason };
            captureError({
                source: 'browser-compile',
                severity: 'error',
                message: `${code}: ${reason}`,
                detail: { code, reason, ...(summarizeCompileError(error) || {}) },
                fqbn: targetFqbn || payload.fqbn || null,
                board: payload.board || null,
                stack: error?.stack || null,
            });
            console.warn(`[Compile] in-browser unavailable (${code}): ${reason}`);
            emitCompileProgress(onProgress, {
                phase: 'fallback',
                level: 'warn',
                code,
                message: `in-browser unavailable: ${reason} — compiling on backend`,
            });
            try {
                globalThis.dispatchEvent?.(new CustomEvent('openhw:compiler-fallback', { detail: fallback }));
            } catch {
                // No DOM (unit tests) — the log line above is the contract.
            }
        }
    }

    let hash = '';
    if (isUnoOrPico) {
        try {
            hash = await computePayloadHash(payload);
            backendHash = hash;
            const cachedResult = await getLocalCompileCache(hash);
            if (cachedResult) {
                console.log(`[Compile Cache] 🟢 client-side IndexedDB cache hit! Bypassing compile network request.`);
                // Touch timestamp in background to keep LRU fresh
                setTimeout(() => setLocalCompileCache(hash, cachedResult), 50);
                // A fallback is a per-run diagnostic, never part of the
                // cached artifact: a later backend-mode hit must not replay
                // an old fallback reason.
                const cachedResponse = {
                    ...cachedResult,
                    compileSource: cachedResult.compileSource || COMPILER_MODES.BACKEND,
                };
                delete cachedResponse.compilerFallback;
                if (fallback) cachedResponse.compilerFallback = fallback;
                return cachedResponse;
            }
        } catch (e) {
            console.warn('[Compile Cache] Client cache lookup error:', e);
        }
    }

    let result;
    try {
        result = await compileOnBackend(payload);
    } catch (backendError) {
        captureError({
            source: 'backend-compile',
            severity: 'error',
            message: String(backendError?.message || backendError || 'Backend compile failed'),
            detail: {
                ...(summarizeCompileError(backendError) || {}),
                responseData: backendError?.response?.data ?? null,
                fallback: fallback || null,
            },
            fqbn: targetFqbn || payload.fqbn || null,
            board: payload.board || null,
            stack: backendError?.stack || null,
        });
        throw backendError;
    }
    const response = {
        ...result,
        compileSource: COMPILER_MODES.BACKEND,
        ...(fallback ? { compilerFallback: fallback } : {}),
    };
    if (isUnoOrPico && (hash || backendHash)) {
        const { compilerFallback: _fallback, ...cacheable } = response;
        await setCache(hash || backendHash, cacheable);
        console.log(`[Compile Cache] 💾 Saved compile result to client-side IndexedDB cache.`);
    }
    if (fallback) {
        emitCompileProgress(onProgress, {
            phase: 'backend-done',
            level: 'warn',
            message: 'Backend compile finished after the in-browser fallback.',
        });
    }
    return response;
}

/**
 * Flash firmware to a physical board.
 */
export async function flashFirmware({ port, fqbn, hex, baudRate, resetMethod }) {
    const response = await axios.post(`${COMPILER_URL}/compile/flash`, { port, fqbn, hex, baudRate, resetMethod }, getUserAuthConfig());
    return response.data;
}

export async function listHardwarePorts(showAll = false) {
    const response = await axios.get(`${COMPILER_URL}/compile/ports`, {
        params: { showAll: showAll ? 'true' : 'false' },
        ...(getUserAuthConfig()),
    });
    return response.data?.ports || [];
}

/**
 * Library Management
 */
export async function fetchInstalledLibraries() {
    const response = await axios.get(`${COMPILER_URL}/lib-list`, getUserAuthConfig());
    return response.data.libraries || [];
}

export async function searchLibraries(query) {
    const response = await axios.get(`${COMPILER_URL}/lib-search?q=${encodeURIComponent(query)}`, getUserAuthConfig());
    return response.data.libraries || [];
}

export async function installLibrary(name) {
    const response = await axios.post(`${COMPILER_URL}/lib-install`, { name }, getAdminAuthConfig());
    return response.data;
}

export async function uninstallLibrary(name) {
    const response = await axios.post(`${COMPILER_URL}/lib-uninstall`, { name }, getAdminAuthConfig());
    return response.data;
}

export async function fetchLibraryConfig() {
    const response = await axios.get(`${COMPILER_URL}/admin/lib-config`, getAdminAuthConfig());
    return {
        permanent: response.data.permanent || [],
        totalSize: response.data.totalSize || 0
    };
}

export async function uploadLibraryConfig(permanent) {
    const response = await axios.post(`${COMPILER_URL}/admin/lib-config/upload`, { permanent }, getAdminAuthConfig());
    return response.data;
}

export async function fetchLibraryCache() {
    const response = await axios.get(`${COMPILER_URL}/admin/lib-cache`, getAdminAuthConfig());
    return response.data.cached || [];
}

export async function clearLibraryCache(name = null) {
    const response = await axios.delete(`${COMPILER_URL}/admin/lib-cache`, { 
        ...getAdminAuthConfig(), 
        data: name ? { name } : {} 
    });
    return response.data;
}

export async function fetchLibrariesInfo(names) {
    const response = await axios.get(`${COMPILER_URL}/lib-info?names=${encodeURIComponent(names.join(','))}`, getUserAuthConfig());
    return response.data.libraries || {};
}

/**
 * Custom Components
 */

export async function approveCustomComponent(payload) {
    const response = await axios.post(`${COMPILER_URL}/admin/components/approve`, payload, getAdminAuthConfig());
    return response.data;
}

export async function rejectCustomComponent(submissionId) {
    const response = await axios.delete(`${COMPILER_URL}/admin/components/reject/${submissionId}`, getAdminAuthConfig());
    return response.data;
}

export async function fetchPendingComponents() {
    const response = await axios.get(`${COMPILER_URL}/admin/components/pending`, getAdminAuthConfig());
    return response.data.components || [];
}

export async function submitCustomComponent(payload) {
    const response = await axios.post(`${COMPILER_URL}/components/submit`, payload, getUserAuthConfig());
    return response.data;
}

export async function getInstalledComponents() {
    const response = await axios.get(`${COMPILER_URL}/admin/components/installed`, getAdminAuthConfig());
    return response.data.components || [];
}

let _publicComponentsCache = null;
let _publicComponentsCacheAt = 0;
let _publicComponentsInFlight = null;
const PUBLIC_COMPONENTS_TTL_MS = 30000;

export function invalidatePublicComponentsCache() {
    _publicComponentsCache = null;
    _publicComponentsCacheAt = 0;
}

export async function deleteInstalledComponent(id) {
    const response = await axios.delete(`${COMPILER_URL}/admin/components/installed/${id}`, getAdminAuthConfig());
    invalidatePublicComponentsCache();
    return response.data;
}

export async function fetchPublicInstalledComponents(forceRefresh = false) {
    const now = Date.now();
    if (!forceRefresh && _publicComponentsCache && (now - _publicComponentsCacheAt) < PUBLIC_COMPONENTS_TTL_MS) {
        return _publicComponentsCache;
    }
    if (_publicComponentsInFlight) {
        return _publicComponentsInFlight;
    }
    _publicComponentsInFlight = axios
        .get(`${COMPILER_URL}/components/public-installed`)
        .then((response) => {
            const list = response.data.components || [];
            _publicComponentsCache = list;
            _publicComponentsCacheAt = Date.now();
            return list;
        })
        .finally(() => {
            _publicComponentsInFlight = null;
        });
    return _publicComponentsInFlight;
}

export async function fetchComponentsVersion() {
    try {
        const response = await axios.get(`${COMPILER_URL}/components/version`);
        return response.data?.version ?? null;
    } catch (e) {
        return null;
    }
}

export async function backupInstalledComponents() {
    const response = await axios.get(`${COMPILER_URL}/admin/components/backup`, getAdminAuthConfig());
    return response.data.components || [];
}

export async function fetchInstalledComponentsWithFiles() {
    return fetchPublicInstalledComponents();
}

/**
 * Sharing & Live Sessions
 */
export async function createSharedSimulation(payload) {
    const config = getAdminAuthConfig();
    console.log("[SimulatorService] createSharedSimulation auth config:", config);
    const response = await axios.post(`${COMPILER_URL}/simulations/share`, payload, config);
    return response.data;
}

export async function fetchSharedSimulation(shareId) {
    const response = await axios.get(`${COMPILER_URL}/simulations/share/${shareId}`, getAdminAuthConfig());
    return response.data?.project || null;
}

export async function createLiveSimulationSession(payload) {
    const response = await axios.post(`${COMPILER_URL}/live-simulations`, payload, getUserAuthConfig());
    return response.data?.session || null;
}

export async function fetchLiveSimulationSession(sessionCode) {
    const response = await axios.get(`${COMPILER_URL}/live-simulations/${encodeURIComponent(sessionCode)}`, getUserAuthConfig());
    return response.data?.session || null;
}

export async function fetchActiveClassLiveSimulation(classId) {
    const response = await axios.get(`${COMPILER_URL}/live-simulations/class/${encodeURIComponent(classId)}/active`, getUserAuthConfig());
    return response.data?.session || null;
}

export async function endLiveSimulationSession(sessionCode) {
    const response = await axios.post(`${COMPILER_URL}/live-simulations/${encodeURIComponent(sessionCode)}/end`, {}, getUserAuthConfig());
    return response.data || null;
}

export function buildLiveSimulationWsUrl(sessionCode, role = 'student', options = {}) {
    const token = getToken();
    const clientId = options?.clientId ? String(options.clientId) : '';
    // Prefer explicit Campus/Cloud resolveServerUrl().baseUrl override, then API_ORIGIN, then window.location.origin.
    const routed = typeof resolveServerUrl === 'function' ? resolveServerUrl() : null;
    const routedUrl = typeof routed === 'string' ? routed : routed?.baseUrl || '';
    const resolvedOrigin = String(routedUrl || API_ORIGIN || window.location.origin).replace(/\/api\/?$/, '');
    const wsOrigin = resolvedOrigin.replace(/^http/i, 'ws');
    const url = new URL('/api/live-simulations/ws', `${wsOrigin}/`);
    url.searchParams.set('sessionCode', sessionCode);
    url.searchParams.set('role', role);
    if (token) {
        url.searchParams.set('token', token);
    }
    if (clientId) {
        url.searchParams.set('clientId', clientId);
    }
    return url.toString();
}

/**
 * CI/CD & Infrastructure
 */
export async function fetchPendingDeployments() {
    const response = await axios.get(`${COMPILER_URL}/admin/deployments/pending`, getAdminAuthConfig());
    return response.data.pending || [];
}

export async function approveDeploymentAction(runId, repo, env) {
    const response = await axios.post(`${COMPILER_URL}/admin/deployments/approve`, { run_id: runId, repo, environment: env }, getAdminAuthConfig());
    return response.data;
}

export async function rejectDeploymentAction(runId, repo, env) {
    const response = await axios.post(`${COMPILER_URL}/admin/deployments/reject`, { run_id: runId, repo, environment: env }, getAdminAuthConfig());
    return response.data;
}

export async function rollbackDeploymentAction(repo, branch = 'develop') {
    const response = await axios.post(`${COMPILER_URL}/admin/deployments/rollback`, { repo, branch }, getAdminAuthConfig());
    return response.data;
}

export async function fetchDeploymentNotifications() {
    const response = await axios.get(`${COMPILER_URL}/admin/deployments/notifications`, getAdminAuthConfig());
    return response.data.notifications || [];
}

export async function dismissDeploymentNotification(id) {
    const response = await axios.delete(`${COMPILER_URL}/admin/deployments/notifications/${id}`, getAdminAuthConfig());
    return response.data;
}

export async function triggerDeploymentBuild(repo, notificationId = null) {
    const response = await axios.post(`${COMPILER_URL}/admin/deployments/trigger`, { target_repo: repo, notification_id: notificationId }, getAdminAuthConfig());
    return response.data;
}

export async function fetchInfrastructureStatus() {
    try {
        const response = await axios.get(`${COMPILER_URL}/admin/infrastructure/status`, getAdminAuthConfig());
        return response.data.services || [];
    } catch (e) {
        return [];
    }
}

export async function restartInfrastructureService(name) {
    const response = await axios.post(`${COMPILER_URL}/admin/infrastructure/restart`, { name }, getAdminAuthConfig());
    return response.data;
}

export function buildLiveLogStreamUrl(service) {
    const adminToken = getAdminToken();
    const token = adminToken || getToken();
    // In production with a relative /api path, API_ORIGIN is empty.
    // Fall back to window.location.origin so the URL is always absolute.
    const resolvedOrigin = API_ORIGIN || window.location.origin;
    const url = new URL('/api/admin/system-logs/stream', `${resolvedOrigin}/`);
    url.searchParams.set('service', service || 'all');
    if (token) {
        // Warning: Sending token in query param is less secure than header, but required for EventSource
        url.searchParams.set('token', token);
    }
    return url.toString();
}

export async function fetchSystemLogs() {
    const response = await axios.get(`${COMPILER_URL}/admin/system-logs`, getAdminAuthConfig());
    return response.data.logs || [];
}

export async function fetchWorkflowLogs(repo, runId) {
    const response = await axios.get(`${COMPILER_URL}/admin/deployments/logs`, {
        params: { repo, run_id: runId },
        ...getAdminAuthConfig()
    });
    return response.data.logs || [];
}

export async function fetchUsageAnalytics() {
    const response = await axios.get(`${COMPILER_URL}/admin/usage-analytics`, getAdminAuthConfig());
    return response.data.stats || null;
}

/**
 * Public (no-auth) analytics snapshot for the standalone /analytics page.
 * Served by GET /api/public/analytics — already sanitized server-side
 * (no IPs, session ids, coordinates, user agents, or per-session records).
 */
export async function fetchPublicAnalytics() {
    const response = await axios.get(`${COMPILER_URL}/public/analytics`);
    return response.data.stats || null;
}

export async function fetchAuditHistory() {
    const response = await axios.get(`${COMPILER_URL}/admin/audit-history`, getAdminAuthConfig());
    return response.data.logs || [];
}

export async function fetchPublicSystemStatus() {
    const response = await axios.get(`${COMPILER_URL}/public/system-status`);
    return response.data.status || null;
}

export async function fetchMaintenanceStatus() {
    try {
        const response = await axios.get(`${COMPILER_URL}/public/maintenance-status`, { timeout: 5000 });
        return response.data?.enabled === true;
    } catch (e) {
        // Do not lock the simulator into maintenance mode when offline or backend is unreachable.
        // Only an explicit HTTP 503 with maintenance enabled should trigger maintenance mode.
        return e?.response?.status === 503 && (e?.response?.data?.enabled === true || e?.response?.data?.maintenance === true);
    }
}

export async function toggleMaintenanceMode(enabled) {
    const response = await axios.post(`${COMPILER_URL}/admin/maintenance/toggle`, { enabled }, getAdminAuthConfig());
    return response.data;
}

export async function fetchResourceStatus() {
    const response = await axios.get(`${COMPILER_URL}/admin/resource-status`, getAdminAuthConfig());
    return response.data;
}

export async function fetchHostStatus() {
    const response = await axios.get(`${COMPILER_URL}/admin/host-status`, getAdminAuthConfig());
    return response.data;
}


export async function triggerRecalibrate() {
    const response = await axios.post(`${COMPILER_URL}/admin/recalibrate`, {}, getAdminAuthConfig());
    return response.data;
}

export async function downloadCalibrationScripts() {
    const response = await axios.get(`${COMPILER_URL}/admin/recalibrate/scripts`, {
        ...getAdminAuthConfig(),
        responseType: 'blob'
    });
    return response.data;
}

export async function uploadCalibrationScripts(file) {
    const formData = new FormData();
    formData.append('file', file);
    const config = getAdminAuthConfig();
    config.headers['Content-Type'] = 'multipart/form-data';
    const response = await axios.put(`${COMPILER_URL}/admin/recalibrate/scripts`, formData, config);
    return response.data;
}

/**
 * Admin User Management & Email Blocklist APIs
 */
export async function fetchAdminUsers(params = {}) {
    const response = await axios.get(`${COMPILER_URL}/admin/users`, {
        params,
        ...getAdminAuthConfig()
    });
    return response.data;
}

export async function fetchAdminUserById(userId) {
    const response = await axios.get(`${COMPILER_URL}/admin/users/${userId}`, getAdminAuthConfig());
    return response.data;
}

export async function updateAdminUserRole(userId, role) {
    const response = await axios.patch(`${COMPILER_URL}/admin/users/${userId}/role`, { role }, getAdminAuthConfig());
    return response.data;
}

export async function suspendAdminUser(userId, data) {
    const response = await axios.patch(`${COMPILER_URL}/admin/users/${userId}/suspend`, data, getAdminAuthConfig());
    return response.data;
}

export async function unsuspendAdminUser(userId, data = {}) {
    const response = await axios.patch(`${COMPILER_URL}/admin/users/${userId}/unsuspend`, data, getAdminAuthConfig());
    return response.data;
}

export async function blockAdminUser(userId, data = {}) {
    const response = await axios.post(`${COMPILER_URL}/admin/users/${userId}/block`, data, getAdminAuthConfig());
    return response.data;
}

export async function unblockAdminEmail(data = {}) {
    const response = await axios.post(`${COMPILER_URL}/admin/users/unblock`, data, getAdminAuthConfig());
    return response.data;
}

export async function fetchAdminBlockedEmails(params = {}) {
    const response = await axios.get(`${COMPILER_URL}/admin/blocked-emails`, {
        params,
        ...getAdminAuthConfig()
    });
    return response.data;
}

export async function deleteAdminUserPermanently(userId) {
    const response = await axios.delete(`${COMPILER_URL}/admin/users/${userId}`, getAdminAuthConfig());
    return response.data;
}
