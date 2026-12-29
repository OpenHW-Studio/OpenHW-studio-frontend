/**
 * Server routing resolver for Hybrid Cloud-Auth + School LAN Campus Server mode.
 *
 * Priority order:
 *   1. `?campus=<url>` query parameter
 *   2. Manual custom server URL in `localStorage` (`openhw_campus_server_url`)
 *   3. Classroom `lanServerUrl` provided by the Cloud
 *   4. Default Cloud API URL (`VITE_API_BASE_URL` or `/api`)
 */

export const CAMPUS_STORAGE_KEY = 'openhw_campus_server_url';
export const CAMPUS_CLASSROOM_STORAGE_KEY = 'openhw_campus_classroom_url';
export const CAMPUS_QUERY_PARAM = 'campus';
export const DEFAULT_PROBE_TIMEOUT_MS = 1500;
const SIX_DIGIT_CODE_RE = /^\d{6}$/;

export type ServerRouteSource = 'query' | 'manual' | 'classroom' | 'cloud';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface ResolveServerOptions {
  /** Override `window.location.search` (e.g. for tests or SSR). */
  search?: string | null;
  /** Override `localStorage` (e.g. for tests). */
  storage?: StorageLike | null;
  /** Classroom `lanServerUrl` supplied by Cloud metadata. */
  lanServerUrl?: string | null;
  /** Explicit Cloud fallback URL (defaults to `VITE_API_BASE_URL` or `/api`). */
  cloudUrl?: string | null;
}

export interface ResolvedServer {
  baseUrl: string;
  source: ServerRouteSource;
  isCampus: boolean;
}

export interface HealthProbeOptions {
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface HealthProbeResult {
  ok: boolean;
  url: string;
  status: number | null;
  latencyMs: number;
  campusMode?: boolean;
  payload?: unknown;
  error?: string;
}

export interface ResolveActiveServerOptions extends ResolveServerOptions {
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface ActiveServerResolution extends ResolvedServer {
  fallbackUsed: boolean;
  attemptedUrl: string | null;
  probe: HealthProbeResult | null;
}

function getDefaultStorage(): StorageLike | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Access can throw in restricted iframes / privacy modes.
  }
  return null;
}

function getDefaultSearch(): string {
  try {
    if (typeof window !== 'undefined' && typeof window.location?.search === 'string') {
      return window.location.search;
    }
  } catch {
    // Ignore non-browser environments.
  }
  return '';
}

/**
 * Default Cloud API base URL configured at build time.
 */
export function getCloudBaseUrl(): string {
  const envUrl =
    typeof import.meta !== 'undefined' &&
    import.meta.env &&
    typeof import.meta.env.VITE_API_BASE_URL === 'string'
      ? import.meta.env.VITE_API_BASE_URL.trim()
      : '';
  if (!envUrl) return '/api';
  return envUrl.replace(/\/+$/, '') || '/api';
}

/**
 * Validate and normalize a Campus Server URL.
 * Accepts only `http:` or `https:` URLs and strips trailing slashes.
 * Returns `null` for empty, malformed, or unsafe URLs.
 */
export function normalizeServerUrl(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512) return null;
  if (/[\u0000-\u001F\u007F]/.test(trimmed)) return null;

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (parsed.username || parsed.password) {
      return null;
    }
    const path = parsed.pathname.replace(/\/+$/, '');
    return `${parsed.origin}${path}`;
  } catch {
    return null;
  }
}

/**
 * Build the health check URL for a normalized campus server base URL.
 */
export function buildCampusHealthUrl(serverUrl: string): string | null {
  const normalized = normalizeServerUrl(serverUrl);
  if (!normalized) return null;
  if (normalized.endsWith('/api')) {
    return `${normalized}/health`;
  }
  return `${normalized}/api/health`;
}

/**
 * Read `?campus=<url>` from a query string.
 */
export function getCampusQueryParam(search?: string | null): string | null {
  const query = search === undefined ? getDefaultSearch() : search || '';
  if (!query) return null;
  try {
    const params = new URLSearchParams(query);
    return normalizeServerUrl(params.get(CAMPUS_QUERY_PARAM));
  } catch {
    return null;
  }
}

/**
 * Read the manually configured Campus Server URL from storage.
 */
export function getManualCampusUrl(storage?: StorageLike | null): string | null {
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (!store) return null;
  try {
    return normalizeServerUrl(store.getItem(CAMPUS_STORAGE_KEY));
  } catch {
    return null;
  }
}

/**
 * Persist or clear the manual Campus Server URL in storage.
 * Returns the normalized URL that was saved, or `null` when cleared/invalid.
 */
export function setManualCampusUrl(
  url: string | null | undefined,
  storage?: StorageLike | null,
): string | null {
  const store = storage === undefined ? getDefaultStorage() : storage;
  const normalized = normalizeServerUrl(url);
  if (!store) return normalized;

  try {
    if (normalized) {
      store.setItem(CAMPUS_STORAGE_KEY, normalized);
    } else {
      store.removeItem(CAMPUS_STORAGE_KEY);
    }
  } catch {
    // Ignore quota / security errors.
  }
  return normalized;
}

/**
 * Read the cached classroom `lanServerUrl` synced from the Cloud.
 */
export function getCachedClassroomLanUrl(storage?: StorageLike | null): string | null {
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (!store) return null;
  try {
    return normalizeServerUrl(store.getItem(CAMPUS_CLASSROOM_STORAGE_KEY));
  } catch {
    return null;
  }
}

/**
 * Persist or clear the classroom `lanServerUrl` synced from Cloud metadata.
 */
export function syncClassroomLanServerUrl(
  url: string | null | undefined,
  storage?: StorageLike | null,
): string | null {
  const store = storage === undefined ? getDefaultStorage() : storage;
  const normalized = normalizeServerUrl(url);
  if (!store) return normalized;

  try {
    if (normalized) {
      store.setItem(CAMPUS_CLASSROOM_STORAGE_KEY, normalized);
    } else {
      store.removeItem(CAMPUS_CLASSROOM_STORAGE_KEY);
    }
  } catch {
    // Ignore quota / security errors.
  }
  return normalized;
}

export interface ResolveCampusCodeResult {
  ok: boolean;
  code: string;
  lanServerUrl: string | null;
  classroomName?: string;
  campusBoxId?: string | null;
  error?: string;
}

/**
 * Resolve a 6-digit school/class join code via `/api/campus/resolve/:code`.
 */
export async function resolveCampusJoinCode(
  rawCode: string,
  options: { cloudUrl?: string | null; fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): Promise<ResolveCampusCodeResult> {
  const code = String(rawCode || '').trim();
  if (!SIX_DIGIT_CODE_RE.test(code)) {
    return {
      ok: false,
      code,
      lanServerUrl: null,
      error: 'Enter a valid 6-digit school code.',
    };
  }

  const fetchImpl = options.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    return { ok: false, code, lanServerUrl: null, error: 'fetch is unavailable' };
  }

  const base =
    typeof options.cloudUrl === 'string' && options.cloudUrl.trim()
      ? options.cloudUrl.trim().replace(/\/+$/, '')
      : getCloudBaseUrl();
  const resolveUrl = `${base}/campus/resolve/${encodeURIComponent(code)}`;
  const timeoutMs =
    typeof options.timeoutMs === 'number' && options.timeoutMs > 0
      ? options.timeoutMs
      : 4000;

  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;

  try {
    const res = await fetchImpl(resolveUrl, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller ? controller.signal : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        ok: false,
        code,
        lanServerUrl: null,
        error:
          typeof data?.message === 'string'
            ? data.message
            : `No school server found (HTTP ${res.status}).`,
      };
    }

    const normalized = normalizeServerUrl(data?.lanServerUrl);
    if (!normalized) {
      return {
        ok: false,
        code,
        lanServerUrl: null,
        error: 'Cloud returned an invalid school server URL.',
      };
    }

    return {
      ok: true,
      code,
      lanServerUrl: normalized,
      classroomName: typeof data?.classroomName === 'string' ? data.classroomName : undefined,
      campusBoxId: typeof data?.campusBoxId === 'string' ? data.campusBoxId : null,
    };
  } catch (err) {
    return {
      ok: false,
      code,
      lanServerUrl: null,
      error: err instanceof Error ? err.message : 'Failed to reach OpenHW Cloud.',
    };
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
  }
}

/**
 * Synchronously resolve the preferred server URL without probing health.
 *
 * Priority:
 *   1. `?campus=` query param
 *   2. manual custom server URL in `localStorage`
 *   3. classroom `lanServerUrl` from Cloud
 *   4. Cloud fallback
 */
export function resolveServerUrl(options: ResolveServerOptions = {}): ResolvedServer {
  const fromQuery = getCampusQueryParam(options.search);
  if (fromQuery) {
    return { baseUrl: fromQuery, source: 'query', isCampus: true };
  }

  const fromManual = getManualCampusUrl(options.storage);
  if (fromManual) {
    return { baseUrl: fromManual, source: 'manual', isCampus: true };
  }

  const fromClassroom =
    normalizeServerUrl(options.lanServerUrl) ||
    (options.lanServerUrl === undefined ? getCachedClassroomLanUrl(options.storage) : null);
  if (fromClassroom) {
    return { baseUrl: fromClassroom, source: 'classroom', isCampus: true };
  }

  const rawCloud = typeof options.cloudUrl === 'string' && options.cloudUrl.trim()
    ? options.cloudUrl.trim().replace(/\/+$/, '')
    : getCloudBaseUrl();

  return {
    baseUrl: rawCloud || '/api',
    source: 'cloud',
    isCampus: false,
  };
}

/**
 * Probe `<url>/api/health` with a short timeout (default 1500 ms).
 * Never throws; returns `{ ok: false, error }` on timeout or network failure.
 */
export async function probeCampusHealth(
  url: string,
  options: HealthProbeOptions = {},
): Promise<HealthProbeResult> {
  const timeoutMs =
    typeof options.timeoutMs === 'number' && options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_PROBE_TIMEOUT_MS;
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const healthUrl = buildCampusHealthUrl(url);
  const start = Date.now();

  if (!healthUrl) {
    return {
      ok: false,
      url: String(url || ''),
      status: null,
      latencyMs: 0,
      error: 'Invalid campus server URL',
    };
  }

  if (typeof fetchImpl !== 'function') {
    return {
      ok: false,
      url: healthUrl,
      status: null,
      latencyMs: 0,
      error: 'fetch is unavailable',
    };
  }

  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;

  try {
    const res = await fetchImpl(healthUrl, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller ? controller.signal : undefined,
    });
    const latencyMs = Math.max(0, Date.now() - start);
    if (!res.ok) {
      return {
        ok: false,
        url: healthUrl,
        status: res.status,
        latencyMs,
        error: `HTTP ${res.status}`,
      };
    }

    let payload: unknown = null;
    let campusMode: boolean | undefined;
    try {
      payload = await res.json();
      if (payload && typeof payload === 'object' && 'campusMode' in payload) {
        campusMode = Boolean((payload as { campusMode?: unknown }).campusMode);
      }
    } catch {
      // A 200 without JSON is still considered healthy.
    }

    return {
      ok: true,
      url: healthUrl,
      status: res.status,
      latencyMs,
      campusMode,
      payload,
    };
  } catch (err) {
    const latencyMs = Math.max(0, Date.now() - start);
    const isAbort =
      err instanceof Error && (err.name === 'AbortError' || /abort/i.test(err.message));
    return {
      ok: false,
      url: healthUrl,
      status: null,
      latencyMs,
      error: isAbort
        ? `Timed out after ${timeoutMs}ms`
        : err instanceof Error
          ? err.message
          : String(err),
    };
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
  }
}

/**
 * Resolve the active server URL and probe the campus server when selected.
 * Automatically falls back to the Cloud URL if the campus server is unreachable.
 */
export async function resolveActiveServer(
  options: ResolveActiveServerOptions = {},
): Promise<ActiveServerResolution> {
  const candidate = resolveServerUrl(options);
  if (!candidate.isCampus) {
    return {
      ...candidate,
      fallbackUsed: false,
      attemptedUrl: null,
      probe: null,
    };
  }

  const probe = await probeCampusHealth(candidate.baseUrl, {
    timeoutMs: options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS,
    fetchImpl: options.fetchImpl,
  });

  if (probe.ok) {
    return {
      ...candidate,
      fallbackUsed: false,
      attemptedUrl: candidate.baseUrl,
      probe,
    };
  }

  const fallback = resolveServerUrl({
    search: '',
    storage: null,
    lanServerUrl: null,
    cloudUrl: options.cloudUrl,
  });

  return {
    ...fallback,
    fallbackUsed: true,
    attemptedUrl: candidate.baseUrl,
    probe,
  };
}
