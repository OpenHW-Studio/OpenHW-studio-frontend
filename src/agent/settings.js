/**
 * AI Agent UI settings persistence.
 *
 * MCP settings (URL/room/token) and non-secret BYOK settings persist in
 * localStorage. The BYOK API key persists in sessionStorage by default
 * (per-tab, cleared on tab close); only when the user checks "remember on
 * this device" does it go to localStorage. Keys are NEVER written to
 * project files, memory.md, telemetry, console logs, or exports — this
 * module only touches web storage, and callers must not log the key.
 *
 * Initial MCP URL/room follow bridge.ts precedence: explicit page params
 * (?agentRelayUrl= / ?relayUrl= / ?room=), VITE_AGENT_RELAY_URL env,
 * localStorage openhw.agentBridge/openhw.agentRoom, then defaults.
 * Saved UI settings win over stored legacy values, except an explicit
 * ?room= page param which always wins for the room.
 */
import { resolveAgentRoom } from './bridge.ts';

const PREFIX = 'openhw.agentUi.';
export const SETTINGS_KEYS = {
  mode: `${PREFIX}mode`,
  permission: `${PREFIX}permission`,
  mcpUrl: `${PREFIX}mcpUrl`,
  mcpRoom: `${PREFIX}mcpRoom`,
  mcpToken: `${PREFIX}mcpToken`,
  byokProvider: `${PREFIX}byokProvider`,
  byokBaseUrl: `${PREFIX}byokBaseUrl`,
  byokModel: `${PREFIX}byokModel`,
  byokTemperature: `${PREFIX}byokTemperature`,
  byokRemember: `${PREFIX}byokRemember`,
  byokKey: `${PREFIX}byokKey`,
};

export const DEFAULT_MCP_URL = 'ws://127.0.0.1:8765/agent';

function lsGet(k) {
  try { return window.localStorage.getItem(k); } catch { return null; }
}
function lsSet(k, v) {
  try {
    if (v === null || v === undefined || v === '') window.localStorage.removeItem(k);
    else window.localStorage.setItem(k, String(v));
  } catch { /* storage unavailable */ }
}
function ssGet(k) {
  try { return window.sessionStorage.getItem(k); } catch { return null; }
}
function ssSet(k, v) {
  try {
    if (v === null || v === undefined || v === '') window.sessionStorage.removeItem(k);
    else window.sessionStorage.setItem(k, String(v));
  } catch { /* storage unavailable */ }
}
function pageParam(name) {
  try { return new URLSearchParams(window.location.search).get(name); } catch { return null; }
}

export function defaultMcpUrl() {
  return pageParam('agentRelayUrl')
    || pageParam('relayUrl')
    || (typeof import.meta !== 'undefined' && import.meta.env?.VITE_AGENT_RELAY_URL)
    || DEFAULT_MCP_URL;
}

export function defaultMcpRoom() {
  // ?room= (or ?agentRoom=) override respected, then legacy storage, then dev1.
  return resolveAgentRoom(null, defaultMcpUrl());
}

export function loadByokKey() {
  return ssGet(SETTINGS_KEYS.byokKey) || lsGet(SETTINGS_KEYS.byokKey) || '';
}

export function saveByokKey(key, remember) {
  const v = String(key || '');
  if (remember) {
    lsSet(SETTINGS_KEYS.byokKey, v);
    ssSet(SETTINGS_KEYS.byokKey, null);
  } else {
    ssSet(SETTINGS_KEYS.byokKey, v);
    lsSet(SETTINGS_KEYS.byokKey, null);
  }
}

export function clearByokKey() {
  ssSet(SETTINGS_KEYS.byokKey, null);
  lsSet(SETTINGS_KEYS.byokKey, null);
}

/** Where the currently-stored key lives: 'session' | 'local' | null. */
export function byokKeyStorage() {
  if (ssGet(SETTINGS_KEYS.byokKey)) return 'session';
  if (lsGet(SETTINGS_KEYS.byokKey)) return 'local';
  return null;
}

export function loadAgentSettings() {
  const savedRoom = lsGet(SETTINGS_KEYS.mcpRoom);
  const pageRoom = pageParam('room') || pageParam('agentRoom');
  const tempRaw = lsGet(SETTINGS_KEYS.byokTemperature);
  const temp = tempRaw === null || tempRaw === '' ? null : Number(tempRaw);
  return {
    mode: lsGet(SETTINGS_KEYS.mode) === 'byok' ? 'byok' : 'mcp',
    permission: ['ask', 'readonly', 'auto'].includes(lsGet(SETTINGS_KEYS.permission))
      ? lsGet(SETTINGS_KEYS.permission)
      : 'ask',
    mcpUrl: lsGet(SETTINGS_KEYS.mcpUrl) || defaultMcpUrl(),
    mcpRoom: pageRoom || savedRoom || defaultMcpRoom(),
    mcpToken: lsGet(SETTINGS_KEYS.mcpToken) || '',
    byokProvider: lsGet(SETTINGS_KEYS.byokProvider) || 'openai',
    byokBaseUrl: lsGet(SETTINGS_KEYS.byokBaseUrl) || '',
    byokModel: lsGet(SETTINGS_KEYS.byokModel) || '',
    byokTemperature: Number.isFinite(temp) ? temp : null,
    byokRemember: lsGet(SETTINGS_KEYS.byokRemember) === '1',
    byokKey: loadByokKey(),
  };
}

export function saveAgentSettings(s) {
  if (!s) return;
  lsSet(SETTINGS_KEYS.mode, s.mode === 'byok' ? 'byok' : 'mcp');
  if (['ask', 'readonly', 'auto'].includes(s.permission)) lsSet(SETTINGS_KEYS.permission, s.permission);
  lsSet(SETTINGS_KEYS.mcpUrl, s.mcpUrl);
  lsSet(SETTINGS_KEYS.mcpRoom, s.mcpRoom);
  lsSet(SETTINGS_KEYS.mcpToken, s.mcpToken);
  lsSet(SETTINGS_KEYS.byokProvider, s.byokProvider);
  lsSet(SETTINGS_KEYS.byokBaseUrl, s.byokBaseUrl);
  lsSet(SETTINGS_KEYS.byokModel, s.byokModel);
  lsSet(SETTINGS_KEYS.byokTemperature, s.byokTemperature === null || s.byokTemperature === undefined || s.byokTemperature === '' ? null : s.byokTemperature);
  lsSet(SETTINGS_KEYS.byokRemember, s.byokRemember ? '1' : '0');
  // Key handled separately via saveByokKey so remember/session semantics stay in one place.
}

/** Redact token=… from a relay URL for display (status lines, titles). */
export function redactUrl(u) {
  if (!u) return u;
  try {
    const x = new URL(u, typeof window !== 'undefined' ? window.location.href : undefined);
    if (x.searchParams.has('token')) x.searchParams.set('token', '••••');
    return x.toString();
  } catch {
    return String(u).replace(/([?&]token=)[^&\s]+/gi, '$1••••');
  }
}
