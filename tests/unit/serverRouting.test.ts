import { describe, expect, it, vi } from 'vitest';
import {
  CAMPUS_CLASSROOM_STORAGE_KEY,
  CAMPUS_STORAGE_KEY,
  buildCampusHealthUrl,
  getCachedClassroomLanUrl,
  getManualCampusUrl,
  normalizeServerUrl,
  probeCampusHealth,
  resolveActiveServer,
  resolveCampusJoinCode,
  resolveServerUrl,
  setManualCampusUrl,
  syncClassroomLanServerUrl,
  type StorageLike,
} from '../../src/config/serverRouting';

function createMemoryStorage(initial: Record<string, string> = {}): StorageLike {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem: (key) => (map.has(key) ? map.get(key)! : null),
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

describe('serverRouting', () => {
  it('normalizes valid http/https URLs and rejects invalid or unsafe schemes', () => {
    expect(normalizeServerUrl(' http://192.168.1.50:5000/// ')).toBe('http://192.168.1.50:5000');
    expect(normalizeServerUrl('https://openhw-campus.local/')).toBe('https://openhw-campus.local');
    expect(normalizeServerUrl('https://openhw-campus.local/api/')).toBe('https://openhw-campus.local/api');
    expect(normalizeServerUrl('javascript:alert(1)')).toBeNull();
    expect(normalizeServerUrl('not-a-url')).toBeNull();
    expect(normalizeServerUrl('https://user:pass@openhw.local')).toBeNull();
    expect(normalizeServerUrl(`https://openhw.local/${'a'.repeat(520)}`)).toBeNull();
    expect(normalizeServerUrl('https://openhw.local\nX-Injected: 1')).toBeNull();
    expect(normalizeServerUrl('')).toBeNull();
  });

  it('builds health URLs without duplicating /api', () => {
    expect(buildCampusHealthUrl('http://192.168.1.50:5000')).toBe('http://192.168.1.50:5000/api/health');
    expect(buildCampusHealthUrl('http://192.168.1.50:5000/api')).toBe('http://192.168.1.50:5000/api/health');
    expect(buildCampusHealthUrl('invalid')).toBeNull();
  });

  it('enforces priority: ?campus= -> localStorage -> classroom lanServerUrl -> Cloud', () => {
    const cloudUrl = 'https://cloud.openhw.test/api';
    const storage = createMemoryStorage({
      [CAMPUS_STORAGE_KEY]: 'http://10.0.0.2:5000',
    });

    // 1. ?campus= wins over everything
    expect(
      resolveServerUrl({
        search: '?campus=https://query-campus.local:5000/',
        storage,
        lanServerUrl: 'http://10.0.0.3:5000',
        cloudUrl,
      }),
    ).toEqual({
      baseUrl: 'https://query-campus.local:5000',
      source: 'query',
      isCampus: true,
    });

    // 2. manual localStorage wins over classroom & cloud
    expect(
      resolveServerUrl({
        search: '',
        storage,
        lanServerUrl: 'http://10.0.0.3:5000',
        cloudUrl,
      }),
    ).toEqual({
      baseUrl: 'http://10.0.0.2:5000',
      source: 'manual',
      isCampus: true,
    });

    // 3. classroom lanServerUrl wins over cloud
    expect(
      resolveServerUrl({
        search: '',
        storage: createMemoryStorage(),
        lanServerUrl: 'http://10.0.0.3:5000/',
        cloudUrl,
      }),
    ).toEqual({
      baseUrl: 'http://10.0.0.3:5000',
      source: 'classroom',
      isCampus: true,
    });

    // 4. Cloud fallback when nothing else is set
    expect(
      resolveServerUrl({
        search: '',
        storage: createMemoryStorage(),
        lanServerUrl: null,
        cloudUrl,
      }),
    ).toEqual({
      baseUrl: cloudUrl,
      source: 'cloud',
      isCampus: false,
    });
  });

  it('ignores invalid ?campus= and persists/clears manual URL in storage', () => {
    const storage = createMemoryStorage();
    expect(setManualCampusUrl('http://campus.local:5000/', storage)).toBe('http://campus.local:5000');
    expect(getManualCampusUrl(storage)).toBe('http://campus.local:5000');

    expect(
      resolveServerUrl({
        search: '?campus=javascript:alert(1)',
        storage,
        cloudUrl: 'https://cloud.openhw.test/api',
      }),
    ).toEqual({
      baseUrl: 'http://campus.local:5000',
      source: 'manual',
      isCampus: true,
    });

    setManualCampusUrl(null, storage);
    expect(getManualCampusUrl(storage)).toBeNull();
  });

  it('probeCampusHealth returns ok=true with campusMode on healthy response', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ status: 'ok', campusMode: true }),
    })) as unknown as typeof fetch;

    const result = await probeCampusHealth('http://192.168.1.50:5000', {
      timeoutMs: 1500,
      fetchImpl: fetchMock,
    });

    expect(result.ok).toBe(true);
    expect(result.status).toBe(200);
    expect(result.campusMode).toBe(true);
    expect(result.url).toBe('http://192.168.1.50:5000/api/health');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('probeCampusHealth aborts and returns ok=false when timed out', async () => {
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const err = new Error('The operation was aborted');
          err.name = 'AbortError';
          reject(err);
        });
      });
    }) as unknown as typeof fetch;

    const result = await probeCampusHealth('http://192.168.1.50:5000', {
      timeoutMs: 20,
      fetchImpl: fetchMock,
    });

    expect(result.ok).toBe(false);
    expect(result.status).toBeNull();
    expect(result.error).toContain('Timed out after 20ms');
  });

  it('resolveActiveServer falls back to Cloud automatically when campus server is unreachable', async () => {
    const fetchFail = vi.fn(async () => {
      throw new Error('ECONNREFUSED');
    }) as unknown as typeof fetch;

    const resolution = await resolveActiveServer({
      search: '?campus=http://192.168.99.99:5000',
      cloudUrl: 'https://cloud.openhw.test/api',
      timeoutMs: 1500,
      fetchImpl: fetchFail,
    });

    expect(resolution.baseUrl).toBe('https://cloud.openhw.test/api');
    expect(resolution.source).toBe('cloud');
    expect(resolution.isCampus).toBe(false);
    expect(resolution.fallbackUsed).toBe(true);
    expect(resolution.attemptedUrl).toBe('http://192.168.99.99:5000');
    expect(resolution.probe?.ok).toBe(false);
  });

  it('resolveActiveServer skips probing when already using Cloud', async () => {
    const fetchMock = vi.fn() as unknown as typeof fetch;

    const resolution = await resolveActiveServer({
      search: '',
      storage: createMemoryStorage(),
      lanServerUrl: null,
      cloudUrl: 'https://cloud.openhw.test/api',
      fetchImpl: fetchMock,
    });

    expect(resolution.source).toBe('cloud');
    expect(resolution.fallbackUsed).toBe(false);
    expect(resolution.probe).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('syncs and falls back to cached classroom lanServerUrl in storage', () => {
    const storage = createMemoryStorage();
    expect(syncClassroomLanServerUrl('https://school-box.local/', storage)).toBe(
      'https://school-box.local',
    );
    expect(getCachedClassroomLanUrl(storage)).toBe('https://school-box.local');
    expect(storage.getItem(CAMPUS_CLASSROOM_STORAGE_KEY)).toBe('https://school-box.local');

    expect(
      resolveServerUrl({
        search: '',
        storage,
        cloudUrl: 'https://cloud.openhw.test/api',
      }),
    ).toEqual({
      baseUrl: 'https://school-box.local',
      source: 'classroom',
      isCampus: true,
    });

    syncClassroomLanServerUrl(null, storage);
    expect(getCachedClassroomLanUrl(storage)).toBeNull();
  });

  it('resolveCampusJoinCode validates 6-digit code and resolves lanServerUrl', async () => {
    const bad = await resolveCampusJoinCode('12ab');
    expect(bad.ok).toBe(false);
    expect(bad.error).toContain('6-digit');

    const fetchOk = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        lanServerUrl: 'https://openhw.local/',
        classroomName: 'Embedded Lab 101',
      }),
    })) as unknown as typeof fetch;

    const ok = await resolveCampusJoinCode('482910', {
      cloudUrl: 'https://cloud.openhw.test/api',
      fetchImpl: fetchOk,
    });
    expect(ok.ok).toBe(true);
    expect(ok.lanServerUrl).toBe('https://openhw.local');
    expect(ok.classroomName).toBe('Embedded Lab 101');
    expect(fetchOk).toHaveBeenCalledWith(
      'https://cloud.openhw.test/api/campus/resolve/482910',
      expect.any(Object),
    );
  });
});
