import React, { useEffect, useRef, useState } from 'react';
import { BROWSER_TOOLS, TOOL_DESCRIPTIONS, AGENT_TOOLS_VERSION } from './tools.schema.ts';
import { useEditorStore } from '../pages/simulationpage/store/useEditorStore.js';
import {
  loadAgentSettings, saveAgentSettings, saveByokKey, clearByokKey,
  byokKeyStorage, redactUrl,
} from './settings.js';
import { PROVIDER_PRESETS, testProviderConnection, formatProviderError } from './providers.js';
import { buildChatContext, runChatLoop } from './byokLoop.js';
import { MUTATING_TOOLS, MUTATING_TOOL_SET, DESTRUCTIVE_TOOLS, PERMISSION_MODES, permissionDecision } from './permissions.js';

/**
 * AI Agent drawer (standalone; renders even when the MCP bridge is off).
 *
 * Avatar button (TopToolbox) toggles this drawer; opening it lazily
 * initializes the local backend via the `ensureBackend` prop (no relay
 * connection forced). Tabs: Chat (BYOK loop / MCP hint) | Tools (manual
 * runner + activity log) | Trace (trace tables, asserts, telemetry) |
 * Settings (MCP relay, BYOK provider, permissions, project memory).
 *
 * Backend calls go through window.OpenHWAgent.call — the same impl the
 * MCP bridge executes — so BYOK, manual, and relay calls share one path.
 */

const EXAMPLE_ARGS = {
  'agent.getProject': {},
  'agent.place': { type: 'openhw-led', x: 400, y: 150 },
  'agent.wire': { from: 'uno1:13', to: 'led1:A' },
  'agent.run': { capture: { budgetMs: 8000, watch: { pins: ['13'], serial: true, components: [] } }, serialNeedle: 'READY' },
  'agent.getTrace': { sinceSeq: 0, limit: 100 },
  'agent.assert': { assertions: [{ id: 'pin13-high', expect: { PinChange: { pin: '13', state: true } } }] },
  'agent.readFile': { path: 'project/uno1/uno1.ino' },
  'agent.writeFile': { path: 'project/uno1/uno1.ino', content: 'void setup() {}\nvoid loop() {}\n' },
  'agent.patchFile': { path: 'project/uno1/uno1.ino', find: 'void setup() {}', replace: 'void setup() { pinMode(13, OUTPUT); }' },
  'agent.compile': {},
  'agent.createComponent': { type: 'openhw-my-widget', label: 'My Widget' },
  'agent.applyComponent': { type: 'openhw-my-widget' },
  'agent.telemetrySummary': {},
  'agent.memoryRead': {},
  'agent.memoryWrite': { content: '# Project memory\n\n- ', mode: 'replace' },
  'agent.validateCircuit': {},
  'agent.snapshot': {},
  'agent.bridgeStatus': {},
  'agent.undoLast': {},
};

const btnStyle = {
  padding: '5px 10px', borderRadius: 6, border: '1px solid var(--border)',
  background: 'transparent', color: 'var(--text)', fontSize: 12, fontWeight: 700, cursor: 'pointer',
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center', whiteSpace: 'nowrap', minHeight: 28,
};
const inputStyle = {
  padding: '6px 8px', borderRadius: 6, border: '1px solid var(--border)',
  background: 'transparent', color: 'var(--text)', fontSize: 12, width: '100%', boxSizing: 'border-box',
};
const emptyBoxStyle = {
  border: '1px dashed var(--border)', borderRadius: 10, padding: '14px 12px',
  display: 'flex', flexDirection: 'column', gap: 8, alignItems: 'flex-start',
};
const settingsSectionStyle = { borderTop: '1px solid var(--border)', paddingTop: 12 };
const preStyle = {
  fontSize: 11, maxHeight: 160, overflow: 'auto', background: 'rgba(0,0,0,0.3)',
  borderRadius: 6, padding: 8, margin: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-word',
};
const labelStyle = { fontSize: 11, color: 'var(--text3)', display: 'block', marginBottom: 3 };
const sectionTitle = { fontSize: 12, fontWeight: 700, marginBottom: 6 };

function summarizeResult(result) {
  if (!result || typeof result !== 'object') return String(result ?? '');
  if (result.ok === false) return String(result.error || 'failed');
  const bits = [];
  if (result.id) bits.push(`id=${result.id}`);
  if (result.path) bits.push(result.path);
  if (Array.isArray(result.created)) bits.push(`created ${result.created.length}`);
  if (result.project) {
    bits.push(`${(result.project.components || []).length} components, ${(result.project.wires || []).length} wires`);
  }
  if (result.validation) bits.push(`validation safe=${result.validation.safe} errors=${(result.validation.errors || []).length}`);
  if (Array.isArray(result.errors) && result.errors.length) bits.push(`errors: ${result.errors.slice(0, 2).join('; ')}`);
  if (result.verdicts) bits.push(`${result.verdicts.filter((v) => v.pass).length}/${result.verdicts.length} asserts pass`);
  if (typeof result.serial === 'string' && result.serial) bits.push(`serial: ${result.serial.slice(0, 120).replace(/\n/g, ' ')}`);
  if (result.artifactType) bits.push(`artifact=${result.artifactType} fqbn=${result.fqbn || ''}`);
  if (typeof result.depth === 'number') bits.push(`undo depth=${result.depth}`);
  if (bits.length) return bits.join(' · ');
  try { return JSON.stringify(result).slice(0, 220); } catch { return 'ok'; }
}

function setRunningFlag(running) {
  try { window.__openhwAgentRunning = !!running; } catch { /* ignore */ }
  try { window.dispatchEvent(new CustomEvent('openhw-agent-running', { detail: { running: !!running } })); } catch { /* ignore */ }
}

const AGENT_PANEL_SIZE_KEY = 'openhw.agentPanelSize';
const AGENT_PANEL_DEFAULT = { width: 480, height: 640 };
const AGENT_PANEL_MIN = { width: 340, height: 320 };

function loadAgentPanelSize() {
  try {
    const raw = window.localStorage.getItem(AGENT_PANEL_SIZE_KEY);
    if (!raw) return { ...AGENT_PANEL_DEFAULT };
    const parsed = JSON.parse(raw);
    const width = Number(parsed?.width);
    const height = Number(parsed?.height);
    return {
      width: Number.isFinite(width) ? Math.max(AGENT_PANEL_MIN.width, width) : AGENT_PANEL_DEFAULT.width,
      height: Number.isFinite(height) ? Math.max(AGENT_PANEL_MIN.height, height) : AGENT_PANEL_DEFAULT.height,
    };
  } catch {
    return { ...AGENT_PANEL_DEFAULT };
  }
}

function clampAgentPanelSize(width, height) {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  return {
    width: Math.min(Math.max(AGENT_PANEL_MIN.width, width), Math.max(AGENT_PANEL_MIN.width, vw - 24)),
    height: Math.min(Math.max(AGENT_PANEL_MIN.height, height), Math.max(AGENT_PANEL_MIN.height, vh - 176)),
  };
}

export function AgentDrawer({ onClose, ensureBackend, connectMcp, disconnectMcp }) {
  const [panelSize, setPanelSize] = useState(() => loadAgentPanelSize());
  const panelRef = useRef(null);
  const panelSizeRef = useRef(panelSize);
  panelSizeRef.current = panelSize;

  useEffect(() => {
    const clamp = () => {
      setPanelSize((prev) => {
        const next = clampAgentPanelSize(prev.width, prev.height);
        return next.width === prev.width && next.height === prev.height ? prev : next;
      });
    };
    clamp();
    window.addEventListener('resize', clamp);
    return () => window.removeEventListener('resize', clamp);
  }, []);

  const persistPanelSize = (next) => {
    panelSizeRef.current = next;
    try { window.localStorage.setItem(AGENT_PANEL_SIZE_KEY, JSON.stringify(next)); } catch { /* ignore */ }
  };

  const startPanelResize = (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const startY = event.clientY;
    const startSize = panelSizeRef.current;
    const panelEl = panelRef.current;
    const onMove = (moveEvent) => {
      const next = clampAgentPanelSize(
        startSize.width + (startX - moveEvent.clientX),
        startSize.height + (startY - moveEvent.clientY),
      );
      setPanelSize(next);
      persistPanelSize(next);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      window.removeEventListener('blur', onUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      if (panelEl) panelEl.style.pointerEvents = '';
    };
    document.body.style.cursor = 'nwse-resize';
    document.body.style.userSelect = 'none';
    if (panelEl) panelEl.style.pointerEvents = 'none';
    // Capture the pointer on the grip so pointerup/pointercancel are always
    // delivered even if the drag ends outside the browser window — without
    // this, a missed pointerup left the panel stuck at pointer-events:none
    // (panel visible but completely unclickable, clicks fell to the canvas).
    try { event.currentTarget?.setPointerCapture?.(event.pointerId); } catch { /* ignore */ }
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    window.addEventListener('blur', onUp);
  };
  const [tab, setTab] = useState('chat');
  const [settings, setSettings] = useState(() => loadAgentSettings());
  const [tick, setTick] = useState(0);
  const [activity, setActivity] = useState([]);

  // Tools tab
  const [tool, setTool] = useState('agent.getProject');
  const [argsText, setArgsText] = useState('{}');
  const [lastOut, setLastOut] = useState(null);
  const [mcpStatusMsg, setMcpStatusMsg] = useState('');

  // Chat tab
  const [messages, setMessages] = useState([]);
  const [chatInput, setChatInput] = useState('');
  const [running, setRunning] = useState(false);
  const [pendingApproval, setPendingApproval] = useState(null);
  const abortRef = useRef(null);
  const approvalResolveRef = useRef(null);
  const provHistoryRef = useRef([]);
  const lastCompileRef = useRef(null);
  const traceStateRef = useRef(null);
  const streamingIdRef = useRef(null);

  // The drawer unmounts on close (avatar toggle bypasses stopChat): abort
  // any in-flight chat loop and release a pending Ask approval so
  // runChatLoop never hangs forever or keeps executing tools unwatched.
  useEffect(() => () => {
    try { abortRef.current?.abort(); } catch { /* ignore */ }
    const r = approvalResolveRef.current;
    approvalResolveRef.current = null;
    try { r?.(false); } catch { /* ignore */ }
  }, []);

  // Trace tab
  const [trace, setTrace] = useState(null);
  const [telemetry, setTelemetry] = useState(null);
  const [assertText, setAssertText] = useState(JSON.stringify(EXAMPLE_ARGS['agent.assert'], null, 1));
  const [verdicts, setVerdicts] = useState(null);

  // Settings: memory + BYOK test
  const [memory, setMemory] = useState('');
  const [memoryMsg, setMemoryMsg] = useState('');
  const [testMsg, setTestMsg] = useState('');
  const [testing, setTesting] = useState(false);

  const agent = typeof window !== 'undefined' ? window.OpenHWAgent : null;

  // Lazily init the local backend on first open (never forces a WS dial).
  useEffect(() => {
    try { ensureBackend?.(); } catch { /* backend init must never break the page */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const id = setInterval(() => {
      setTick((t) => t + 1);
      try {
        const a = typeof window !== 'undefined' ? window.OpenHWAgent : null;
        setActivity(a?.getCallLog?.().slice(-30).reverse() || []);
      } catch { /* ignore */ }
    }, 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => { traceStateRef.current = trace; }, [trace]);

  const getAgent = () => {
    try { ensureBackend?.(); } catch { /* ignore */ }
    return typeof window !== 'undefined' ? window.OpenHWAgent : null;
  };

  const call = async (t, args) => {
    const a = getAgent();
    if (!a) return { ok: false, error: 'Agent backend not ready yet — open the panel again or reload.' };
    return a.call(t, args || {});
  };

  const patchSettings = (patch) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      try { saveAgentSettings(next); } catch { /* ignore */ }
      return next;
    });
  };

  const patchKey = (key, remember) => {
    setSettings((prev) => ({ ...prev, byokKey: key, byokRemember: remember }));
    try { saveByokKey(key, remember); } catch { /* ignore */ }
  };

  // ── Chat ────────────────────────────────────────────────────────────────
  const pushMsg = (entry) => setMessages((prev) => [...prev.slice(-120), entry]);
  const updateToolEntry = (tcId, patch) => {
    const entryId = `tc-${tcId}`;
    setMessages((prev) => {
      if (!prev.some((m) => m.id === entryId)) {
        return [...prev, {
          id: entryId, kind: 'tool', tool: patch.tool || '', args: patch.args || {},
          status: patch.status || 'running', summary: patch.summary || '', result: patch.result ?? null,
        }];
      }
      return prev.map((m) => (m.id === entryId ? { ...m, ...patch } : m));
    });
  };

  const resolveApproval = (approved) => {
    setPendingApproval(null);
    const r = approvalResolveRef.current;
    approvalResolveRef.current = null;
    try { r?.(approved); } catch { /* ignore */ }
  };

  const stopChat = () => {
    try { abortRef.current?.abort(); } catch { /* ignore */ }
    resolveApproval(false);
  };

  const sendChat = async () => {
    const text = chatInput.trim();
    if (!text || running) return;
    setChatInput('');
    pushMsg({ id: `u-${Date.now()}`, kind: 'user', text });

    if (settings.mode !== 'byok') {
      pushMsg({
        id: `e-${Date.now()}`, kind: 'error',
        text: 'Chat needs BYOK mode: the model runs in this tab with your own provider key. Switch Mode in Settings → BYOK (direct provider), add a key + model, then send again. MCP mode still works for external agents via Tools/Trace.',
      });
      return;
    }
    const presetInfo = PROVIDER_PRESETS[settings.byokProvider] || PROVIDER_PRESETS.custom;
    const baseUrl = settings.byokBaseUrl || presetInfo.baseUrl;
    if (!settings.byokKey) {
      pushMsg({ id: `e-${Date.now()}`, kind: 'error', text: 'No API key set. Add one in Settings → BYOK (stored in sessionStorage by default, never in project files).' });
      return;
    }
    if (!settings.byokModel) {
      pushMsg({ id: `e-${Date.now()}`, kind: 'error', text: 'No model set. Pick a model in Settings → BYOK first.' });
      return;
    }
    if (!baseUrl) {
      pushMsg({ id: `e-${Date.now()}`, kind: 'error', text: 'No base URL set for the Custom provider. Add it in Settings → BYOK.' });
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    setRunning(true);
    setRunningFlag(true);
    streamingIdRef.current = null;
    try {
      const contextText = await buildChatContext({
        callTool: (t, a) => call(t, a),
        userText: text,
        getActiveFile: () => {
          try {
            const st = useEditorStore.getState();
            const f = (st.projectFiles || []).find((x) => x.id === st.activeCodeFileId);
            return f ? { path: f.path || f.id, content: String(f.content || '') } : null;
          } catch { return null; }
        },
        getLastCompile: () => lastCompileRef.current,
        getTraceState: () => traceStateRef.current,
      });

      const onTextDelta = (delta) => {
        if (!streamingIdRef.current) {
          streamingIdRef.current = `a-${Date.now()}`;
          const id = streamingIdRef.current;
          setMessages((prev) => [...prev, { id, kind: 'assistant', text: delta }]);
        } else {
          const id = streamingIdRef.current;
          setMessages((prev) => prev.map((m) => (m.id === id ? { ...m, text: (m.text || '') + delta } : m)));
        }
      };

      const result = await runChatLoop({
        provider: {
          preset: settings.byokProvider, baseUrl, apiKey: settings.byokKey,
          model: settings.byokModel, temperature: settings.byokTemperature,
          permission: settings.permission,
        },
        messages: provHistoryRef.current,
        newUserText: text,
        contextText,
        callTool: (t, a) => call(t, a),
        signal: controller.signal,
        onTextDelta,
        requestApproval: (calls) => new Promise((resolve) => {
          approvalResolveRef.current = resolve;
          setPendingApproval({ calls });
          for (const c of calls) {
            updateToolEntry(c.id, { tool: c.tool, args: c.args, status: 'awaiting-approval', summary: c.reason });
          }
        }),
        onToolEvent: (e) => {
          if (e.type === 'start') {
            updateToolEntry(e.id, { tool: e.tool, args: e.args, status: 'running', summary: 'running…' });
          } else if (e.type === 'blocked') {
            updateToolEntry(e.id, { tool: e.tool, args: e.args, status: 'blocked', summary: e.reason, result: e.result });
          } else if (e.type === 'done') {
            if (e.tool === 'agent.compile') lastCompileRef.current = e.result;
            updateToolEntry(e.id, {
              tool: e.tool, args: e.args,
              status: e.rejected ? 'rejected' : (e.ok ? 'ok' : 'error'),
              summary: summarizeResult(e.result), result: e.result,
            });
          }
        },
      });

      provHistoryRef.current = result.messages || provHistoryRef.current;
      if (streamingIdRef.current && result.text) {
        const id = streamingIdRef.current;
        setMessages((prev) => prev.map((m) => (m.id === id ? { ...m, text: result.text } : m)));
      } else if (result.text) {
        pushMsg({ id: `a-${Date.now()}`, kind: 'assistant', text: result.text });
      }
      if (result.cancelled) {
        pushMsg({ id: `e-${Date.now()}`, kind: 'error', text: 'Stopped.' });
      } else if (!result.ok && result.error) {
        pushMsg({ id: `e-${Date.now()}`, kind: 'error', text: `Provider/tool error: ${result.error}` });
      }
    } catch (err) {
      pushMsg({ id: `e-${Date.now()}`, kind: 'error', text: `Chat failed: ${err?.name === 'AbortError' ? 'Stopped.' : formatProviderError(err)}` });
    } finally {
      streamingIdRef.current = null;
      setRunning(false);
      setRunningFlag(false);
      abortRef.current = null;
      setPendingApproval(null);
      approvalResolveRef.current = null;
    }
  };

  const undoLast = async () => {
    const out = await call('agent.undoLast', {});
    pushMsg({
      id: `undo-${Date.now()}`, kind: out?.ok ? 'assistant' : 'error',
      text: out?.ok ? `Undid: ${out.restored || 'last change'} (depth ${out.depth ?? 0})` : `Undo failed: ${out?.error || 'unknown error'}`,
    });
  };

  // ── Tools tab ───────────────────────────────────────────────────────────
  const pickTool = (next) => {
    setTool(next);
    setArgsText(JSON.stringify(EXAMPLE_ARGS[next] || {}, null, 1));
  };

  const runSelected = async () => {
    let args = {};
    try { args = JSON.parse(argsText || '{}'); }
    catch (err) { setLastOut({ tool, out: { ok: false, error: `args JSON: ${err.message}` } }); return; }
    if (settings.permission === 'readonly' && MUTATING_TOOL_SET.has(tool)) {
      setLastOut({
        tool,
        out: { ok: false, error: permissionDecision(tool, 'readonly').reason },
      });
      return;
    }
    setRunningFlag(true);
    try {
      const out = await call(tool, args);
      if (tool === 'agent.compile') lastCompileRef.current = out;
      setLastOut({ tool, out });
    } finally {
      setRunningFlag(false);
    }
  };

  const runDemo = async () => {
    await call('agent.getProject', {});
    await call('agent.validateCircuit', {});
    await call('agent.startCapture', { watch: { pins: [], serial: true, components: [] } });
    const t = await call('agent.getTrace', { sinceSeq: 0, limit: 50 });
    setTrace(t);
    traceStateRef.current = t;
    const a = await call('agent.assert', { assertions: [] });
    setVerdicts(a?.verdicts || null);
  };

  // ── Trace tab ───────────────────────────────────────────────────────────
  const loadTrace = async () => {
    const t = await call('agent.getTrace', { sinceSeq: 0, limit: 200 });
    setTrace(t);
    traceStateRef.current = t;
  };

  const loadTelemetry = async () => {
    const t = await call('agent.telemetrySummary', {});
    setTelemetry(t);
  };

  const runAsserts = async () => {
    let parsed;
    try { parsed = JSON.parse(assertText || '{}'); }
    catch (err) { setVerdicts([{ id: 'input', pass: false, detail: `JSON: ${err.message}` }]); return; }
    const a = await call('agent.assert', parsed.assertions ? parsed : { assertions: parsed });
    setVerdicts(a?.verdicts || null);
  };

  // ── Settings: MCP / BYOK / memory ───────────────────────────────────────
  const doConnectMcp = async () => {
    saveAgentSettings({ ...settings, mode: 'mcp' });
    setMcpStatusMsg('connecting…');
    try {
      const r = connectMcp?.({ url: settings.mcpUrl, room: settings.mcpRoom, token: settings.mcpToken });
      const out = r && typeof r.then === 'function' ? await r : r;
      setMcpStatusMsg(out?.ok === false ? `connect failed: ${out.error || 'unknown error'}` : 'connect requested — watch status dot');
    } catch (err) {
      setMcpStatusMsg(`connect failed: ${err?.message || err}`);
    }
    setTick((t) => t + 1);
  };

  const doDisconnectMcp = async () => {
    try { await disconnectMcp?.(); } catch { /* ignore */ }
    setMcpStatusMsg('disconnected');
    setTick((t) => t + 1);
  };

  const pickProvider = (presetId) => {
    const info = PROVIDER_PRESETS[presetId] || PROVIDER_PRESETS.custom;
    patchSettings({ byokProvider: presetId, byokBaseUrl: info.baseUrl, byokModel: info.defaultModel });
  };

  const doTestConnection = async () => {
    const presetInfo = PROVIDER_PRESETS[settings.byokProvider] || PROVIDER_PRESETS.custom;
    const baseUrl = settings.byokBaseUrl || presetInfo.baseUrl;
    if (!settings.byokKey || !settings.byokModel || !baseUrl) {
      setTestMsg('Add API key, model, and base URL first.');
      return;
    }
    setTesting(true);
    setTestMsg('testing…');
    try {
      const out = await testProviderConnection({
        preset: settings.byokProvider, baseUrl, apiKey: settings.byokKey,
        model: settings.byokModel, temperature: settings.byokTemperature,
      });
      setTestMsg(`Connected — model replied: “${(out.text || '').slice(0, 80)}”`);
    } catch (err) {
      setTestMsg(`Failed: ${formatProviderError(err)}`);
    } finally {
      setTesting(false);
    }
  };

  const loadMemory = async () => {
    const r = await call('agent.memoryRead', {});
    if (r?.ok) { setMemory(r.content || ''); setMemoryMsg(r.exists ? '' : 'No memory file yet — Save creates project/.agent/memory.md.'); }
    else setMemoryMsg(`Load failed: ${r?.error || 'unknown'}`);
  };

  const saveMemory = async () => {
    const wasReadonly = settings.permission === 'readonly';
    if (wasReadonly) { setMemoryMsg('Read-only mode blocks memoryWrite. Switch permission to Ask/Auto to save.'); return; }
    const r = await call('agent.memoryWrite', { content: memory, mode: 'replace' });
    setMemoryMsg(r?.ok ? `Saved (${r.bytes} bytes).` : `Save failed: ${r?.error || 'unknown'}`);
  };

  const bs = agent?.bridgeState || {};
  const connected = !!(bs.connected && bs.helloAcked);
  void tick;
  const undoDepth = agent?.getUndoDepth?.() ?? 0;
  const events = Array.isArray(trace?.result?.events) ? trace.result.events : (trace?.events || []);
  const pinEvents = events.filter((e) => e.kind === 'PinChange');
  const serialEvents = events.filter((e) => e.kind === 'SerialOutput');
  const kindCounts = events.reduce((m, e) => ({ ...m, [e.kind]: (m[e.kind] || 0) + 1 }), {});

  const statusText = settings.mode === 'byok'
    ? `BYOK · ${settings.byokModel || 'no model'} · tools v${AGENT_TOOLS_VERSION} (${BROWSER_TOOLS.length}) · undo ${undoDepth}`
    : `${connected ? 'MCP connected' : 'MCP · not connected'} · tools v${AGENT_TOOLS_VERSION} (${BROWSER_TOOLS.length}) · undo ${undoDepth}`;

  const tabs = [
    { id: 'chat', label: 'Chat' },
    { id: 'tools', label: 'Tools' },
    // Short label so all four tabs fit even when the canvas (and therefore
    // this panel, maxWidth 100%-24px) is only ~260px wide; full name kept
    // as the aria-label and in the Trace tab content.
    { id: 'trace', label: 'Trace', ariaLabel: 'Trace / Telemetry' },
    { id: 'settings', label: 'Settings' },
  ];

  return (
    <div
      ref={panelRef}
      data-tour-id="agent-panel"
      data-testid="agent-drawer"
      data-no-canvas-scroll="true"
      onWheelCapture={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
      onTouchStartCapture={(e) => e.stopPropagation()}
      onTouchMoveCapture={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      role="complementary"
      aria-label="AI Agent"
      style={{
        position: 'absolute', right: 12, bottom: 104, width: panelSize.width, height: panelSize.height,
        maxWidth: 'calc(100% - 24px)', maxHeight: 'calc(100% - 116px)',
        zIndex: 3000, background: 'var(--bg2, var(--card))', color: 'var(--text)',
        border: '1px solid var(--border)', borderRadius: 14, boxShadow: '0 18px 48px rgba(0,0,0,0.38)',
        display: 'flex', flexDirection: 'column', fontSize: 12, overflow: 'hidden',
      }}
    >
      <div
        data-testid="agent-panel-resize-handle"
        aria-label="Resize AI Agent panel"
        title="Drag to resize"
        onPointerDown={startPanelResize}
        onMouseDown={(e) => e.stopPropagation()}
        style={{
          position: 'absolute', top: 0, left: 0, width: 28, height: 28, zIndex: 30,
          cursor: 'nwse-resize', touchAction: 'none',
          borderTopLeftRadius: 14, borderBottomRightRadius: 10,
          background: 'rgba(127,127,127,0.10)',
          borderRight: '1px solid var(--border)', borderBottom: '1px solid var(--border)',
        }}
      >
        <svg width="28" height="28" viewBox="0 0 28 28" aria-hidden="true" style={{ display: 'block' }}>
          <path d="M4 24 L24 4" stroke="var(--text3)" strokeWidth="1.8" strokeLinecap="round" />
          <path d="M10 24 L24 10" stroke="var(--text3)" strokeWidth="1.8" strokeLinecap="round" opacity="0.7" />
          <path d="M16 24 L24 16" stroke="var(--text3)" strokeWidth="1.8" strokeLinecap="round" opacity="0.5" />
        </svg>
      </div>
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 12px 10px 36px', borderBottom: '1px solid var(--border)', minWidth: 0 }}>
        <span
          data-tour-id="agent-conn-dot"
          data-testid="agent-status-dot"
          title={running ? 'tool running' : connected ? 'MCP relay connected' : 'not connected'}
          style={{
            width: 10, height: 10, borderRadius: '50%', flexShrink: 0,
            background: running ? '#3b82f6' : connected ? '#22c55e' : '#9ca3af',
            ...(running ? { animation: 'agentPulse 1s ease-in-out infinite' } : {}),
            display: 'inline-block',
          }}
        />
        <style>{`@keyframes agentPulse { 0%,100% { opacity: 1; transform: scale(1);} 50% { opacity: 0.45; transform: scale(1.35);} } .agent-panel-scroll::-webkit-scrollbar { width: 8px; height: 8px; } .agent-panel-scroll::-webkit-scrollbar-thumb { background: var(--text3); border-radius: 4px; } .agent-panel-scroll::-webkit-scrollbar-track { background: transparent; }`}</style>
        <strong style={{ fontSize: 13, flexShrink: 0, whiteSpace: 'nowrap' }}>AI Agent</strong>
        <span
          title={statusText}
          style={{
            fontSize: 11, color: 'var(--text3)', flex: '1 1 auto', minWidth: 0,
            whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
          }}
        >
          {statusText}
        </span>
        <button
          data-tour-id="agent-close"
          onClick={() => { stopChat(); onClose?.(); }}
          aria-label="Close AI Agent panel"
          title="Close"
          style={{ ...btnStyle, marginLeft: 'auto', flexShrink: 0, width: 28, height: 28, padding: 0, minHeight: 28 }}
        >
          ✕
        </button>
      </div>

      {/* Tabs */}
      <div role="tablist" aria-label="AI Agent sections" style={{ display: 'flex', gap: 4, padding: '8px 10px 0', minWidth: 0 }}>
        {tabs.map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={tab === t.id}
            aria-label={t.ariaLabel}
            title={t.ariaLabel || t.label}
            data-testid={`agent-tab-${t.id}`}
            data-tour-id={`agent-tab-${t.id}`}
            onClick={() => setTab(t.id)}
            style={{
              ...btnStyle,
              // Equal-share segmented tabs: fits any panel width (down to the
              // ~260px a narrow canvas allows) with no clipped tab, instead
              // of intrinsic-width buttons overflowing the panel.
              flex: '1 1 0', minWidth: 0, padding: '6px 2px', minHeight: 30,
              overflow: 'hidden', textOverflow: 'ellipsis',
              background: tab === t.id ? 'var(--accent)' : 'transparent',
              color: tab === t.id ? '#fff' : 'var(--text)',
              borderColor: tab === t.id ? 'var(--accent)' : 'var(--border)',
            }}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div className="agent-panel-scroll" style={{ flex: 1, minHeight: 0, minWidth: 0, overflowY: 'auto', overflowX: 'hidden', scrollbarWidth: 'thin', scrollbarColor: 'var(--text3) transparent', overscrollBehavior: 'contain', touchAction: 'pan-y', padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 10 }}>
        {tab === 'chat' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, flex: 1, minHeight: 0 }}>
            <div style={{ fontSize: 11, color: 'var(--text3)' }}>
              {settings.mode === 'byok'
                ? <>BYOK chat — the model calls simulator tools directly. Permission: <strong>{PERMISSION_MODES.find((p) => p.id === settings.permission)?.label}</strong> (Settings).</>
                : <>MCP mode — an external agent drives this tab via the relay.</>}
            </div>
            <div data-tour-id="agent-chat-messages" style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: 1, minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain' }}>
              {messages.length === 0 && (
                <div style={emptyBoxStyle} data-testid="agent-chat-empty">
                  <strong style={{ fontSize: 12 }}>No messages yet</strong>
                  {settings.mode === 'byok' ? (
                    <>
                      <div style={{ fontSize: 11, color: 'var(--text3)' }}>
                        Ask the agent to inspect or change the circuit — it will use tools and show its work. Try one of these:
                      </div>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                        {[
                          'inspect the circuit and tell me what is connected',
                          'validate the circuit and explain any errors',
                          'check the code for pin 13',
                        ].map((ex) => (
                          <button
                            key={ex}
                            onClick={() => setChatInput(ex)}
                            style={{ ...btnStyle, borderRadius: 99, padding: '4px 9px', minHeight: 26, fontSize: 11, fontWeight: 600, whiteSpace: 'normal', maxWidth: '100%', justifyContent: 'flex-start', textAlign: 'left', wordBreak: 'break-word' }}
                          >
                            {ex}
                          </button>
                        ))}
                      </div>
                    </>
                  ) : (
                    <>
                      <div style={{ fontSize: 11, color: 'var(--text3)' }}>
                        Chat runs in BYOK mode with your own provider key. Switch mode, add a key + model, then send a message here.
                      </div>
                      <button
                        onClick={() => setTab('settings')}
                        style={{ ...btnStyle, background: 'var(--accent)', color: '#fff', borderColor: 'var(--accent)' }}
                      >
                        Open Settings → BYOK
                      </button>
                    </>
                  )}
                </div>
              )}
              {messages.map((m) => {
                if (m.kind === 'user') {
                  return (
                    <div key={m.id} style={{ alignSelf: 'flex-end', maxWidth: '88%', background: 'var(--accent)', color: '#fff', borderRadius: 10, padding: '6px 10px', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                      {m.text}
                    </div>
                  );
                }
                if (m.kind === 'assistant') {
                  return (
                    <div key={m.id} style={{ alignSelf: 'flex-start', maxWidth: '92%', background: 'var(--bg3, rgba(127,127,127,0.12))', borderRadius: 10, padding: '6px 10px', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                      {m.text}
                    </div>
                  );
                }
                if (m.kind === 'error') {
                  return (
                    <div key={m.id} style={{ alignSelf: 'stretch', background: 'rgba(239,68,68,0.12)', border: '1px solid rgba(239,68,68,0.4)', borderRadius: 8, padding: '6px 10px', color: 'var(--red)' }}>
                      {m.text}
                    </div>
                  );
                }
                if (m.kind === 'tool') {
                  const chipColor = m.status === 'ok' ? '#22c55e' : m.status === 'running' || m.status === 'awaiting-approval' ? '#3b82f6' : '#ef4444';
                  return (
                    <div
                      key={m.id}
                      data-testid="agent-tool-card"
                      data-tool={m.tool}
                      style={{ alignSelf: 'stretch', border: '1px solid var(--border)', borderRadius: 8, padding: '6px 10px', background: 'var(--bg3, rgba(127,127,127,0.08))' }}
                    >
                      <div style={{ display: 'flex', gap: 6, alignItems: 'baseline', flexWrap: 'wrap' }}>
                        <code style={{ fontWeight: 700 }}>{m.tool}</code>
                        <span style={{ padding: '1px 7px', borderRadius: 99, fontWeight: 700, fontSize: 10, background: `${chipColor}2e`, color: chipColor }}>
                          {m.status === 'awaiting-approval' ? 'awaiting approval' : m.status}
                        </span>
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 2, wordBreak: 'break-word' }}>
                        args: {JSON.stringify(m.args || {}).slice(0, 220)}
                      </div>
                      {m.summary && <div style={{ fontSize: 11, marginTop: 2, wordBreak: 'break-word' }}>{m.summary}</div>}
                      {m.result != null && (
                        <details style={{ marginTop: 2 }}>
                          <summary style={{ fontSize: 11, color: 'var(--text3)', cursor: 'pointer' }}>result</summary>
                          <pre style={{ ...preStyle, marginTop: 4 }}>{JSON.stringify(m.result, null, 1)?.slice(0, 2000)}</pre>
                        </details>
                      )}
                    </div>
                  );
                }
                return null;
              })}

              {pendingApproval && (
                <div
                  data-tour-id="agent-approval-card"
                  data-testid="agent-approval-card"
                  style={{ alignSelf: 'stretch', border: '1px solid var(--amber, #f59e0b)', borderRadius: 8, padding: '8px 10px', background: 'rgba(245,158,11,0.10)' }}
                >
                  <strong>Approve tool calls?</strong>
                  <div style={{ marginTop: 4, display: 'flex', flexDirection: 'column', gap: 2 }}>
                    {pendingApproval.calls.map((c) => (
                      <div key={c.id} style={{ fontSize: 11 }}>
                        <code>{c.tool}</code> {JSON.stringify(c.args || {}).slice(0, 180)}
                        <span style={{ color: 'var(--text3)' }}> — {c.reason}</span>
                      </div>
                    ))}
                  </div>
                  <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
                    <button data-tour-id="agent-approval-approve" data-testid="agent-approval-approve" onClick={() => resolveApproval(true)} style={{ ...btnStyle, background: '#22c55e', color: '#fff', borderColor: '#22c55e' }}>
                      Approve
                    </button>
                    <button data-tour-id="agent-approval-reject" data-testid="agent-approval-reject" onClick={() => resolveApproval(false)} style={{ ...btnStyle, background: 'transparent', color: 'var(--red)', borderColor: 'var(--red)' }}>
                      Reject
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div style={{ display: 'flex', gap: 6, alignItems: 'flex-end' }}>
              <textarea
                data-tour-id="agent-chat-input"
                data-testid="agent-chat-input"
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendChat(); } }}
                rows={2}
                placeholder={settings.mode === 'byok' ? 'Message the AI agent… (Enter to send)' : 'Switch to BYOK in Settings to chat'}
                style={{ ...inputStyle, flex: 1, minWidth: 0, resize: 'vertical', fontFamily: 'inherit' }}
              />
              {running ? (
                <button data-tour-id="agent-chat-stop" data-testid="agent-chat-stop" onClick={stopChat} style={{ ...btnStyle, color: 'var(--red)', borderColor: 'var(--red)', flexShrink: 0 }}>
                  Stop
                </button>
              ) : (
                <button
                  data-tour-id="agent-chat-send" data-testid="agent-chat-send" onClick={sendChat}
                  disabled={!chatInput.trim()}
                  style={{
                    ...btnStyle, background: 'var(--accent)', color: '#fff', borderColor: 'var(--accent)',
                    flexShrink: 0, ...(chatInput.trim() ? {} : { opacity: 0.45, cursor: 'not-allowed' }),
                  }}
                >
                  Send
                </button>
              )}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
              <button data-tour-id="agent-undo-last" data-testid="agent-undo-last" onClick={undoLast} style={btnStyle}>
                Undo Last
              </button>
              <span style={{ fontSize: 11, color: 'var(--text3)', whiteSpace: 'nowrap' }}>undo depth {undoDepth}</span>
              <span title="Enter to send · Shift+Enter for a new line" style={{ fontSize: 11, color: 'var(--text3)', marginLeft: 'auto', minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>Enter to send · Shift+Enter for a new line</span>
            </div>
          </div>
        )}

        {tab === 'tools' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <div style={sectionTitle}>Connection</div>
                <button data-tour-id="agent-demo" data-testid="agent-demo" onClick={runDemo} style={{ ...btnStyle, flexShrink: 0 }}>
                  Demo loop
                </button>
              </div>
              <div style={{ fontSize: 11, color: 'var(--text3)' }}>
                mode {settings.mode === 'byok' ? `BYOK (${PROVIDER_PRESETS[settings.byokProvider]?.label || settings.byokProvider} · ${settings.byokModel || 'no model'})` : 'MCP (relay)'}
                {' · '}tools v{AGENT_TOOLS_VERSION} ({BROWSER_TOOLS.length}) · room {bs.room || settings.mcpRoom} · undo depth {undoDepth}
              </div>
              <div style={{ fontSize: 11, color: 'var(--text3)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={bs.url || ''}>
                relay: {redactUrl(bs.url || settings.mcpUrl)}
              </div>
            </div>

            <div>
              <div style={sectionTitle}>Manual tool runner</div>
              <div style={{ fontSize: 11, color: 'var(--text3)', marginBottom: 4 }}>
                Run any tool with JSON args. In Read-only mode mutating tools are blocked here too.
              </div>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <select
                  data-tour-id="agent-tool-select"
                  data-testid="agent-tool-select"
                  value={tool}
                  onChange={(e) => pickTool(e.target.value)}
                  style={{ ...inputStyle, flex: 1, minWidth: 0, width: 'auto' }}
                >
                  {BROWSER_TOOLS.map((t) => (
                    <option key={t} value={t}>{t}{MUTATING_TOOL_SET.has(t) ? ' (mutating)' : ''}</option>
                  ))}
                </select>
                <button data-tour-id="agent-tool-run" data-testid="agent-tool-run" onClick={runSelected} style={{ ...btnStyle, flexShrink: 0 }}>Run</button>
              </div>
              <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 4 }}>{TOOL_DESCRIPTIONS[tool] || ''}</div>
              <textarea
                data-tour-id="agent-tool-args"
                data-testid="agent-tool-args"
                value={argsText}
                onChange={(e) => setArgsText(e.target.value)}
                rows={3}
                spellCheck={false}
                style={{ ...inputStyle, fontFamily: 'monospace', resize: 'vertical', marginTop: 4 }}
              />
              {lastOut && (
                <pre data-tour-id="agent-tool-result" data-testid="agent-tool-result" style={{ ...preStyle, marginTop: 4 }}>
                  {lastOut.tool} → {lastOut.out?.ok === false ? 'FAIL' : 'ok'}
                  {'\n'}{JSON.stringify(lastOut.out, null, 1)?.slice(0, 2500)}
                </pre>
              )}
            </div>

            <div>
              <div style={sectionTitle}>Activity (relay + panel + BYOK calls)</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 2, maxHeight: 160, overflow: 'auto' }}>
                {activity.length === 0 && <div style={{ fontSize: 11, color: 'var(--text3)' }}>no tool calls yet</div>}
                {activity.map((e, i) => (
                  <div key={i} style={{ fontSize: 11, color: e.ok ? 'var(--text2)' : 'var(--red)' }}>
                    {new Date(e.t).toISOString().slice(11, 19)} {e.tool} → {e.ok ? 'ok' : 'FAIL'}
                    <span style={{ color: 'var(--text3)' }}> ({e.ms}ms)</span>
                  </div>
                ))}
              </div>
            </div>

            <details>
              <summary style={{ fontSize: 11, color: 'var(--text3)', cursor: 'pointer' }}>
                All tools ({BROWSER_TOOLS.length})
              </summary>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 2, marginTop: 4 }}>
                {BROWSER_TOOLS.map((t) => (
                  <div key={t} style={{ fontSize: 11 }}>
                    <code>{t}</code>{MUTATING_TOOL_SET.has(t) ? <span style={{ color: 'var(--amber, #f59e0b)' }}> (mutating)</span> : null}
                    <span style={{ color: 'var(--text3)' }}> — {TOOL_DESCRIPTIONS[t] || ''}</span>
                  </div>
                ))}
              </div>
            </details>
          </div>
        )}

        {tab === 'trace' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <button onClick={loadTrace} style={btnStyle}>Refresh trace</button>
              <button data-testid="agent-load-telemetry" onClick={loadTelemetry} style={btnStyle}>Load telemetry summary</button>
            </div>

            {telemetry && (
              <div data-testid="agent-telemetry">
                <div style={sectionTitle}>
                  Telemetry{telemetry.running ? ' (running)' : ''}{telemetry.truncated ? ' — truncated' : ''}
                </div>
                {(telemetry.components || []).slice(0, 20).map((c) => (
                  <div key={c.id} style={{ fontSize: 11, marginBottom: 2 }}>
                    <code>{c.id}</code> <span style={{ color: 'var(--text3)' }}>{c.type} · {c.status}</span> {c.summary}
                  </div>
                ))}
                {(telemetry.components || []).length === 0 && <div style={{ fontSize: 11, color: 'var(--text3)' }}>no component telemetry (run the sim or select components)</div>}
                {telemetry.serialTail && <pre style={{ ...preStyle, marginTop: 4 }}>{String(telemetry.serialTail).slice(0, 1200)}</pre>}
                <details style={{ marginTop: 4 }}>
                  <summary style={{ fontSize: 11, color: 'var(--text3)', cursor: 'pointer' }}>raw JSON</summary>
                  <pre style={{ ...preStyle, marginTop: 4 }}>{JSON.stringify(telemetry, null, 1)?.slice(0, 2500)}</pre>
                </details>
              </div>
            )}

            {trace ? (
              <div data-tour-id="agent-trace" data-testid="agent-trace">
                <div style={{ fontSize: 11, color: 'var(--text3)', marginBottom: 4 }}>
                  trace: {events.length} events ({Object.entries(kindCounts).map(([k, n]) => `${k}×${n}`).join(', ') || 'none'})
                  {trace.source ? ` · ${trace.source}` : ''}
                </div>
                {pinEvents.length > 0 && (
                  <table style={{ borderCollapse: 'collapse', fontSize: 11, width: '100%', marginBottom: 4 }}>
                    <thead>
                      <tr>
                        {['#', 't(ms)', 'board', 'pin', 'state'].map((h) => (
                          <th key={h} style={{ textAlign: 'left', padding: '2px 6px', color: 'var(--text3)', borderBottom: '1px solid var(--border)' }}>{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {pinEvents.slice(0, 30).map((e) => (
                        <tr key={e.seq}>
                          <td style={{ padding: '2px 6px' }}>{e.seq}</td>
                          <td style={{ padding: '2px 6px' }}>{e.simTimeMs}</td>
                          <td style={{ padding: '2px 6px' }}>{e.boardId}</td>
                          <td style={{ padding: '2px 6px' }}>{e.pin}</td>
                          <td style={{ padding: '2px 6px', color: e.state ? '#22c55e' : 'var(--text3)' }}>{String(!!e.state)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                {serialEvents.length > 0 && (
                  <pre style={preStyle}>{serialEvents.map((e) => String(e.data || '')).join('').slice(0, 1200)}</pre>
                )}
                {events.length === 0 && (
                  <pre style={preStyle}>{JSON.stringify(trace, null, 1).slice(0, 1200)}</pre>
                )}
              </div>
            ) : (
              <div style={emptyBoxStyle}>
                <strong style={{ fontSize: 12 }}>No trace loaded yet</strong>
                <div style={{ fontSize: 11, color: 'var(--text3)' }}>
                  Run the simulation (or the Demo loop in Tools), then press Refresh trace above to see pin and serial events here.
                </div>
              </div>
            )}

            <div>
              <div style={sectionTitle}>Assertions</div>
              <textarea
                data-tour-id="agent-assert-input"
                data-testid="agent-assert-input"
                value={assertText}
                onChange={(e) => setAssertText(e.target.value)}
                rows={4}
                spellCheck={false}
                style={{ ...inputStyle, fontFamily: 'monospace', resize: 'vertical' }}
              />
              <button onClick={runAsserts} style={{ ...btnStyle, marginTop: 4 }}>Run asserts</button>
              {verdicts && (
                <div data-tour-id="agent-verdicts" data-testid="agent-verdicts" style={{ display: 'flex', flexDirection: 'column', gap: 3, marginTop: 4 }}>
                  {verdicts.map((v, i) => (
                    <div key={i} style={{ fontSize: 11, display: 'flex', gap: 6, alignItems: 'baseline' }}>
                      <span style={{
                        padding: '1px 7px', borderRadius: 99, fontWeight: 700, fontSize: 10,
                        background: v.pass ? 'rgba(34,197,94,0.18)' : 'rgba(239,68,68,0.18)',
                        color: v.pass ? '#22c55e' : 'var(--red)',
                      }}>{v.pass ? 'PASS' : 'FAIL'}</span>
                      <span>{v.id}: {v.detail}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {tab === 'settings' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div>
              <div style={sectionTitle}>Mode</div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <button
                  data-testid="agent-mode-mcp"
                  aria-pressed={settings.mode === 'mcp'}
                  onClick={() => patchSettings({ mode: 'mcp' })}
                  style={{ ...btnStyle, background: settings.mode === 'mcp' ? 'var(--accent)' : 'transparent', color: settings.mode === 'mcp' ? '#fff' : 'var(--text)' }}
                >
                  MCP (relay)
                </button>
                <button
                  data-testid="agent-mode-byok"
                  aria-pressed={settings.mode === 'byok'}
                  onClick={() => patchSettings({ mode: 'byok' })}
                  style={{ ...btnStyle, background: settings.mode === 'byok' ? 'var(--accent)' : 'transparent', color: settings.mode === 'byok' ? '#fff' : 'var(--text)' }}
                >
                  BYOK (direct provider)
                </button>
              </div>
              <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 4 }}>
                {settings.mode === 'byok'
                  ? 'Chat calls your provider directly from this tab with the tools below.'
                  : 'An external agent (e.g. opencode + relay) drives tools; this panel observes and offers manual control.'}
              </div>
            </div>

            <div style={settingsSectionStyle}>
              <div style={sectionTitle}>MCP relay</div>
              <label style={labelStyle}>Server URL</label>
              <input
                data-tour-id="agent-mcp-url"
                data-testid="agent-mcp-url"
                value={settings.mcpUrl}
                onChange={(e) => patchSettings({ mcpUrl: e.target.value })}
                style={inputStyle}
                spellCheck={false}
              />
              <label style={{ ...labelStyle, marginTop: 6 }}>Room</label>
              <input
                data-tour-id="agent-room"
                data-testid="agent-room"
                value={settings.mcpRoom}
                onChange={(e) => patchSettings({ mcpRoom: e.target.value })}
                style={inputStyle}
                spellCheck={false}
              />
              <label style={{ ...labelStyle, marginTop: 6 }}>Token (optional)</label>
              <input
                data-tour-id="agent-mcp-token"
                data-testid="agent-mcp-token"
                type="password"
                value={settings.mcpToken}
                onChange={(e) => patchSettings({ mcpToken: e.target.value })}
                placeholder="sent as ?token= on the relay URL"
                autoComplete="off"
                style={inputStyle}
              />
              <div style={{ display: 'flex', gap: 6, marginTop: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <button data-tour-id="agent-mcp-connect" data-testid="agent-mcp-connect" onClick={doConnectMcp} style={{ ...btnStyle, background: 'var(--accent)', color: '#fff', borderColor: 'var(--accent)' }}>
                  Connect
                </button>
                <button data-tour-id="agent-mcp-disconnect" data-testid="agent-mcp-disconnect" onClick={doDisconnectMcp} style={btnStyle}>
                  Disconnect
                </button>
                <span data-testid="agent-mcp-status" style={{ fontSize: 11, color: connected ? '#22c55e' : 'var(--text3)' }}>
                  {connected ? `connected · room ${bs.room || settings.mcpRoom}` : 'not connected'}
                  {mcpStatusMsg ? ` · ${mcpStatusMsg}` : ''}
                </span>
              </div>
              <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 4 }}>
                URL/room/token persist in this browser (localStorage). Opening this panel never auto-connects — use Connect (or ?agent=1).
              </div>
            </div>

            <div style={settingsSectionStyle}>
              <div style={sectionTitle}>BYOK provider</div>
              <label style={labelStyle}>Provider preset</label>
              <select
                data-tour-id="agent-byok-provider"
                data-testid="agent-byok-provider"
                value={settings.byokProvider}
                onChange={(e) => pickProvider(e.target.value)}
                style={inputStyle}
              >
                {Object.entries(PROVIDER_PRESETS).map(([id, p]) => (
                  <option key={id} value={id}>{p.label}</option>
                ))}
              </select>
              <label style={{ ...labelStyle, marginTop: 6 }}>Base URL</label>
              <input
                data-testid="agent-byok-baseurl"
                value={settings.byokBaseUrl}
                onChange={(e) => patchSettings({ byokBaseUrl: e.target.value })}
                placeholder={PROVIDER_PRESETS[settings.byokProvider]?.baseUrl || 'https://…/v1'}
                style={inputStyle}
                spellCheck={false}
              />
              <label style={{ ...labelStyle, marginTop: 6 }}>Model</label>
              <input
                data-testid="agent-byok-model"
                value={settings.byokModel}
                onChange={(e) => patchSettings({ byokModel: e.target.value })}
                placeholder={PROVIDER_PRESETS[settings.byokProvider]?.defaultModel || 'model name'}
                style={inputStyle}
                spellCheck={false}
              />
              <label style={{ ...labelStyle, marginTop: 6 }}>API key</label>
              <input
                data-tour-id="agent-byok-key"
                data-testid="agent-byok-key"
                type="password"
                value={settings.byokKey}
                onChange={(e) => patchKey(e.target.value, settings.byokRemember)}
                onBlur={(e) => patchKey(e.target.value, settings.byokRemember)}
                placeholder={settings.byokKey ? '•••••••• (saved)' : 'sk-…'}
                autoComplete="off"
                style={inputStyle}
              />
              <label style={{ display: 'flex', gap: 6, alignItems: 'flex-start', marginTop: 6, fontSize: 11, color: 'var(--text2)' }}>
                <input
                  type="checkbox"
                  data-testid="agent-byok-remember"
                  checked={settings.byokRemember}
                  onChange={(e) => patchKey(settings.byokKey, e.target.checked)}
                  style={{ marginTop: 2, flexShrink: 0 }}
                />
                Remember on this device (localStorage). Otherwise the key lives only in this tab’s sessionStorage.
              </label>
              <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 4 }}>
                Stored: {byokKeyStorage() === 'session' ? 'this tab only (sessionStorage)' : byokKeyStorage() === 'local' ? 'this device (localStorage)' : 'no key saved'}
                {' · '}never written to project files, memory, telemetry, or exports. Masked above.
              </div>
              <label style={{ ...labelStyle, marginTop: 6 }}>Temperature (optional)</label>
              <input
                data-testid="agent-byok-temperature"
                type="number"
                step="0.1"
                min="0"
                max="2"
                value={settings.byokTemperature ?? ''}
                onChange={(e) => patchSettings({ byokTemperature: e.target.value === '' ? null : Number(e.target.value) })}
                placeholder="provider default"
                style={inputStyle}
              />
              <div style={{ display: 'flex', gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
                <button data-testid="agent-byok-test" onClick={doTestConnection} disabled={testing} style={{ ...btnStyle, ...(testing ? { opacity: 0.45, cursor: 'wait' } : {}) }}>
                  {testing ? 'Testing…' : 'Test Connection'}
                </button>
                <button
                  data-testid="agent-byok-remove-key"
                  onClick={() => { clearByokKey(); setSettings((p) => ({ ...p, byokKey: '' })); setTestMsg('Key removed from this browser.'); }}
                  style={{ ...btnStyle, color: 'var(--red)', borderColor: 'var(--red)' }}
                >
                  Remove Key
                </button>
              </div>
              {testMsg && <div data-testid="agent-byok-test-result" style={{ fontSize: 11, marginTop: 4, wordBreak: 'break-word' }}>{testMsg}</div>}
              <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 4 }}>
                Direct browser calls (no server proxy in v1) — some providers block these via CORS; errors are shown honestly.
              </div>
            </div>

            <div style={settingsSectionStyle}>
              <div style={sectionTitle}>Permissions</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                {PERMISSION_MODES.map((p) => (
                  <label key={p.id} style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12 }}>
                    <input
                      type="radio"
                      name="agent-permission"
                      data-testid={`agent-permission-${p.id}`}
                      checked={settings.permission === p.id}
                      onChange={() => patchSettings({ permission: p.id })}
                    />
                    {p.label}
                  </label>
                ))}
              </div>
              <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 6, lineHeight: 1.5 }}>
                Read-only blocks mutating tools; inspect/run/assert tools still run.
                Destructive ops ({DESTRUCTIVE_TOOLS.join(', ')}) always confirm, even in Auto.
                External MCP relay calls are not gated here — they appear in the Tools activity log.
              </div>
              <details style={{ marginTop: 4 }}>
                <summary style={{ fontSize: 11, color: 'var(--text3)', cursor: 'pointer' }}>Which tools are blocked in Read-only?</summary>
                <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 4, lineHeight: 1.5, wordBreak: 'break-word' }}>
                  Blocked: {MUTATING_TOOLS.join(', ')}.
                  {' '}Still run: getProject, readFile, validateCircuit, run, stop, interact, serialInput, getTrace, assert, snapshot, telemetrySummary, compile…
                </div>
              </details>
            </div>

            <div style={settingsSectionStyle}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div style={sectionTitle}>Project memory</div>
                <span style={{ fontSize: 11, color: 'var(--text3)' }}>{memory.length}/32768 bytes</span>
              </div>
              <div style={{ fontSize: 11, color: 'var(--text3)' }}>
                project/.agent/memory.md — agent-maintained facts/decisions/TODOs (32KB cap).
              </div>
              <textarea
                data-tour-id="agent-memory"
                data-testid="agent-memory"
                value={memory}
                onChange={(e) => setMemory(e.target.value)}
                rows={5}
                spellCheck={false}
                placeholder="Load memory, edit, then Save (replace)."
                style={{ ...inputStyle, fontFamily: 'monospace', resize: 'vertical', marginTop: 4 }}
              />
              <div style={{ display: 'flex', gap: 6, marginTop: 4, alignItems: 'center' }}>
                <button onClick={loadMemory} style={btnStyle}>Load</button>
                <button data-testid="agent-memory-save" onClick={saveMemory} style={btnStyle}>Save</button>
                {memoryMsg && <span style={{ fontSize: 11, color: 'var(--text3)' }}>{memoryMsg}</span>}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// Back-compat: the old RightPanel mount imported { AgentPanel }.
export function AgentPanel(props) {
  return <AgentDrawer {...props} />;
}
