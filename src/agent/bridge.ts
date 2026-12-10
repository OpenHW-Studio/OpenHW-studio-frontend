/**
 * AgentBridge — WS client (R2). Dials the localhost relay, executes
 * tools/call via AgentBackend, emits tools/progress during runs.
 *
 * Enabled only when `?agent=1` or localStorage openhw.agentBridge=1
 * (dev-only flag; prod default OFF). Auto-reconnect with backoff.
 * Exposes window.OpenHWAgent for the in-browser panel (direct calls, no WS).
 *
 * Room selection (which relay room this tab's bridge joins), highest
 * precedence first:
 *  1. explicit `room` arg to createAgentBridge
 *  2. page URL ?room=<name> (e.g. /simulator?agent=1&room=live1)
 *  3. ?room= on the relay URL (explicit relayUrl arg, ?agentRelayUrl= page
 *     param, or VITE_AGENT_RELAY_URL env)
 *  4. localStorage openhw.agentRoom
 *  5. 'dev1'
 * The resolved room is sent in bridge/hello (relay routing key) and also
 * stamped onto the WS URL query, replacing any stale room= there.
 * Keep this precedence in sync with the relay's MCP-side room precedence
 * (see openhw-studio-agent-relay/src/index.ts header).
 */
import { AGENT_TOOLS_VERSION } from './tools.schema.ts';

const DEFAULT_URL = 'ws://127.0.0.1:8765/agent';
const ROOM_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const PROGRESS_TOOLS = new Set(['agent.run', 'agent.compile']);
const PROGRESS_INTERVAL_MS = 5000;

function sanitizeRoom(v) {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return ROOM_RE.test(t) ? t : null;
}
function pageParam(name) {
  try { return new URLSearchParams(window.location.search).get(name); } catch { return null; }
}
function roomFromUrlString(u) {
  try { return sanitizeRoom(new URL(u, window.location.href).searchParams.get('room')); } catch { return null; }
}

export function isAgentBridgeEnabled() {
  try {
    const q = new URLSearchParams(window.location.search);
    if (q.get('agent') === '1') return true;
    if (window.localStorage.getItem('openhw.agentBridge') === '1') return true;
  } catch { /* ignore */ }
  return false;
}

export function resolveAgentRoom(explicitRoom, relayUrlRaw) {
  const fromStorage = (() => {
    try { return sanitizeRoom(window.localStorage.getItem('openhw.agentRoom')); } catch { return null; }
  })();
  return sanitizeRoom(explicitRoom)
    || sanitizeRoom(pageParam('room'))
    || sanitizeRoom(pageParam('agentRoom'))
    || roomFromUrlString(relayUrlRaw)
    || fromStorage
    || 'dev1';
}

export function createAgentBridge({ backend, relayUrl, room, token }) {
  const urlRaw = relayUrl
    || pageParam('agentRelayUrl')
    || pageParam('relayUrl')
    || (typeof import.meta !== 'undefined' && import.meta.env?.VITE_AGENT_RELAY_URL)
    || DEFAULT_URL;
  const resolvedRoom = resolveAgentRoom(room, urlRaw);
  // Optional relay token (AI Agent UI Settings), passed as ?token= query
  // param — the bridge has no header channel on WebSocket. Never stored on
  // state separately (state.url already carries it; UI redacts for display).
  const resolvedToken = typeof token === 'string' ? token.trim() : '';
  // Stamp the resolved room onto the dial URL (replaces a stale room=dev1
  // baked into DEFAULT/env URLs when the page asked for a different room).
  let url;
  try {
    const u = new URL(urlRaw, window.location.href);
    u.searchParams.set('room', resolvedRoom);
    if (resolvedToken) u.searchParams.set('token', resolvedToken);
    url = u.toString();
  } catch {
    url = `${urlRaw}${urlRaw.includes('?') ? '&' : '?'}room=${resolvedRoom}`;
    if (resolvedToken) url += `&token=${encodeURIComponent(resolvedToken)}`;
  }
  const state = {
    ws: null,
    connected: false,
    helloAcked: false,
    room: resolvedRoom,
    url,
    retryMs: 1000,
    closed: false,
  };

  const send = (obj) => {
    try { state.ws?.send(JSON.stringify(obj)); } catch { /* ignore */ }
  };

  const connect = () => {
    if (state.closed) return;
    let ws;
    try {
      ws = new WebSocket(state.url);
    } catch {
      scheduleReconnect();
      return;
    }
    state.ws = ws;
    ws.onopen = () => {
      state.connected = true;
      state.retryMs = 1000;
      send({ v: 1, id: `hello-${Date.now()}`, type: 'bridge/hello', room: state.room, toolsVersion: AGENT_TOOLS_VERSION });
    };
    ws.onmessage = async (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg?.type === 'ping') { send({ v: 1, type: 'pong' }); return; }
      if (msg?.type === 'hello/ack') { state.helloAcked = true; return; }
      if (msg?.type !== 'tools/call') return;
      const { id, tool, args } = msg;
      // Progress heartbeat for long tools: relay resets its idle timer on
      // every tools/progress (overall cap 10 min). Backend phase emits
      // (compile/run via opts.onProgress) plus a 5s ticker here cover cold
      // compiles that sit inside a single backend await for minutes.
      let progressTimer = null;
      if (PROGRESS_TOOLS.has(tool)) {
        send({ v: 1, type: 'tools/progress', id, pct: 10, note: `${tool} started` });
        let elapsedSec = 0;
        progressTimer = setInterval(() => {
          elapsedSec += PROGRESS_INTERVAL_MS / 1000;
          send({
            v: 1, type: 'tools/progress', id,
            pct: Math.min(90, 10 + elapsedSec),
            note: `${tool} still running (${elapsedSec}s elapsed)`,
          });
        }, PROGRESS_INTERVAL_MS);
      }
      try {
        const result = await backend.call(tool, args || {}, {
          onProgress: (p) => send({ v: 1, type: 'tools/progress', id, pct: p?.pct, note: p?.note }),
        });
        // Always send the full backend result: relay resolves msg.result, so
        // dropping it on failure leaked the raw frame ({id,type:'tools/result'})
        // to MCP clients and lost payloads like errors[]/type/pins.
        send({ v: 1, id, type: 'tools/result', ok: !!result.ok, result, error: result.ok ? undefined : result.error });
      } catch (err) {
        send({ v: 1, id, type: 'tools/result', ok: false, error: String(err?.message || err) });
      } finally {
        if (progressTimer) clearInterval(progressTimer);
      }
    };
    ws.onclose = () => {
      state.connected = false;
      state.helloAcked = false;
      scheduleReconnect();
    };
    ws.onerror = () => {
      try { ws.close(); } catch { /* ignore */ }
    };
  };

  const scheduleReconnect = () => {
    if (state.closed) return;
    setTimeout(() => connect(), state.retryMs);
    state.retryMs = Math.min(15000, state.retryMs * 2);
  };

  const start = () => {
    // window handle for the in-browser panel (same backend, no WS).
    try {
      window.OpenHWAgent = {
        call: (tool, args) => backend.call(tool, args || {}),
        toolsVersion: AGENT_TOOLS_VERSION,
        bridgeState: state,
        // Panel activity feed: every backend.call (bridge WS + panel) lands
        // here via the backend call log.
        getCallLog: () => (typeof backend.getCallLog === 'function' ? backend.getCallLog() : []),
        getUndoDepth: () => (typeof backend.getUndoDepth === 'function' ? backend.getUndoDepth() : 0),
        // Registry probe for panel/tests: dynamic (injected) component
        // types + catalog entries, e.g. to verify undo unregisters them.
        getRegistryProbe: () => (typeof backend.getRegistryProbe === 'function'
          ? backend.getRegistryProbe()
          : Promise.resolve({ dynamicTypes: [], catalogTypes: [], catalogCount: 0 })),
      };
    } catch { /* ignore */ }
    connect();
  };

  const stop = () => {
    state.closed = true;
    try { state.ws?.close(); } catch { /* ignore */ }
  };

  return { state, start, stop };
}
