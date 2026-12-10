import React, { useEffect, useState } from 'react';
import { BROWSER_TOOLS, TOOL_DESCRIPTIONS } from './tools.schema.ts';

/**
 * Agent panel (MCP-first v1): connection status (bridge/relay/room), tool
 * palette (run any BROWSER_TOOLS entry manually with JSON args), external
 * activity log (what the relay-driven agent did — fed by the backend call
 * log, same data the bridge executes), trace tables + assert runner with
 * PASS/FAIL chips, and the project memory editor (project/.agent/memory.md).
 * NOT an LLM chat: in v1 the external agent drives via the relay; this
 * panel observes and offers manual control.
 *
 * Mounted by SimulatorPage only when the agent bridge is enabled
 * (?agent=1 or localStorage openhw.agentBridge=1). Calls window.OpenHWAgent
 * directly (no WS hop) — the relay path serves the external opencode agent.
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
  padding: '3px 10px', borderRadius: 6, border: '1px solid var(--border)',
  background: 'transparent', color: 'var(--text)', fontSize: 12, fontWeight: 700, cursor: 'pointer',
};
const inputStyle = {
  padding: '3px 8px', borderRadius: 6, border: '1px solid var(--border)',
  background: 'transparent', color: 'var(--text)', fontSize: 12,
};
const preStyle = {
  fontSize: 11, maxHeight: 160, overflow: 'auto', background: 'rgba(0,0,0,0.3)',
  borderRadius: 6, padding: 8, margin: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-word',
};

export function AgentPanel() {
  const [room, setRoom] = useState('dev1');
  const [tool, setTool] = useState('agent.getProject');
  const [argsText, setArgsText] = useState('{}');
  const [lastOut, setLastOut] = useState(null);
  const [trace, setTrace] = useState(null);
  const [assertText, setAssertText] = useState(JSON.stringify(EXAMPLE_ARGS['agent.assert'], null, 1));
  const [verdicts, setVerdicts] = useState(null);
  const [activity, setActivity] = useState([]);
  const [memory, setMemory] = useState('');
  const [tick, setTick] = useState(0);

  const agent = typeof window !== 'undefined' ? window.OpenHWAgent : null;

  // Poll bridge state + backend call log so external (relay) activity and
  // connection changes show up without a re-render trigger.
  useEffect(() => {
    const id = setInterval(() => {
      setTick((t) => t + 1);
      try {
        const log = agent?.getCallLog?.() || [];
        setActivity(log.slice(-30).reverse());
      } catch { /* ignore */ }
    }, 1000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const call = async (t, args) => {
    if (!agent) return null;
    const out = await agent.call(t, args || {});
    setLastOut({ tool: t, out });
    return out;
  };

  const pickTool = (next) => {
    setTool(next);
    setArgsText(JSON.stringify(EXAMPLE_ARGS[next] || {}, null, 1));
  };

  const runSelected = async () => {
    let args = {};
    try { args = JSON.parse(argsText || '{}'); }
    catch (err) { setLastOut({ tool, out: { ok: false, error: `args JSON: ${err.message}` } }); return; }
    await call(tool, args);
  };

  const runDemo = async () => {
    await call('agent.getProject', {});
    await call('agent.validateCircuit', {});
    await call('agent.startCapture', { watch: { pins: [], serial: true, components: [] } });
    const t = await call('agent.getTrace', { sinceSeq: 0, limit: 50 });
    setTrace(t);
    const a = await call('agent.assert', { assertions: [] });
    setVerdicts(a?.verdicts || null);
  };

  const loadTrace = async () => {
    const t = await call('agent.getTrace', { sinceSeq: 0, limit: 200 });
    setTrace(t);
  };

  const runAsserts = async () => {
    let parsed;
    try { parsed = JSON.parse(assertText || '{}'); }
    catch (err) { setVerdicts([{ id: 'input', pass: false, detail: `JSON: ${err.message}` }]); return; }
    const a = await call('agent.assert', parsed.assertions ? parsed : { assertions: parsed });
    setVerdicts(a?.verdicts || null);
  };

  const loadMemory = async () => {
    const r = await call('agent.memoryRead', {});
    if (r?.ok) setMemory(r.content || '');
  };

  const saveMemory = async () => {
    await call('agent.memoryWrite', { content: memory, mode: 'replace' });
  };

  if (!agent) return null;

  const bs = agent.bridgeState || {};
  const connected = !!(bs.connected && bs.helloAcked);
  void tick; // re-render driver for the 1s poll
  const events = Array.isArray(trace?.result?.events)
    ? trace.result.events
    : (trace?.events || []);
  const pinEvents = events.filter((e) => e.kind === 'PinChange');
  const serialEvents = events.filter((e) => e.kind === 'SerialOutput');
  const kindCounts = events.reduce((m, e) => ({ ...m, [e.kind]: (m[e.kind] || 0) + 1 }), {});

  return (
    <div data-tour-id="agent-panel" style={{ padding: '10px 2px', display: 'flex', flexDirection: 'column', gap: '8px', fontSize: 12, color: 'var(--text)' }}>
      {/* Connection status */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
        <span
          data-tour-id="agent-conn-dot"
          title={connected ? 'bridge connected to relay' : 'bridge offline (open ?agent=1 with relay running)'}
          style={{
            width: 10, height: 10, borderRadius: '50%',
            background: connected ? '#22c55e' : '#ef4444',
            display: 'inline-block',
          }}
        />
        <span style={{ fontSize: 11, color: connected ? '#22c55e' : 'var(--red)', fontWeight: 700 }}>
          {connected ? 'relay connected' : 'relay offline'}
        </span>
        <input
          data-tour-id="agent-room"
          value={room}
          onChange={(e) => setRoom(e.target.value)}
          placeholder="room"
          style={{ ...inputStyle, width: 80 }}
        />
        <span style={{ fontSize: 11, color: 'var(--text3)' }} title={bs.url || ''}>
          room {bs.room || room} · tools v{agent.toolsVersion} ({BROWSER_TOOLS.length})
        </span>
        <button data-tour-id="agent-demo" onClick={runDemo} style={btnStyle}>
          Demo loop
        </button>
      </div>
      <div style={{ fontSize: 11, color: 'var(--text3)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        relay: {bs.url || 'ws://127.0.0.1:8765/agent'} · undo depth {agent.getUndoDepth?.() ?? 0}
      </div>

      {/* Tool palette */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <select
            data-tour-id="agent-tool-select"
            value={tool}
            onChange={(e) => pickTool(e.target.value)}
            style={{ ...inputStyle, flex: 1, minWidth: 0 }}
          >
            {BROWSER_TOOLS.map((t) => (
              <option key={t} value={t}>{t}</option>
            ))}
          </select>
          <button data-tour-id="agent-tool-run" onClick={runSelected} style={btnStyle}>Run</button>
        </div>
        <div style={{ fontSize: 11, color: 'var(--text3)' }}>{TOOL_DESCRIPTIONS[tool] || ''}</div>
        <textarea
          data-tour-id="agent-tool-args"
          value={argsText}
          onChange={(e) => setArgsText(e.target.value)}
          rows={3}
          spellCheck={false}
          style={{ ...inputStyle, fontFamily: 'monospace', resize: 'vertical' }}
        />
        {lastOut && (
          <pre data-tour-id="agent-tool-result" style={preStyle}>
            {lastOut.tool} → {lastOut.out?.ok === false ? 'FAIL' : 'ok'}
            {'\n'}{JSON.stringify(lastOut.out, null, 1)?.slice(0, 2500)}
          </pre>
        )}
      </div>

      {/* External activity (relay-driven calls land in the backend call log) */}
      <div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong style={{ fontSize: 12 }}>Activity</strong>
          <button onClick={loadTrace} style={btnStyle}>Refresh trace</button>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, maxHeight: 140, overflow: 'auto', marginTop: 4 }}>
          {activity.length === 0 && <div style={{ fontSize: 11, color: 'var(--text3)' }}>no tool calls yet</div>}
          {activity.map((e, i) => (
            <div key={i} style={{ fontSize: 11, color: e.ok ? 'var(--text2)' : 'var(--red)' }}>
              {new Date(e.t).toISOString().slice(11, 19)} {e.tool} → {e.ok ? 'ok' : 'FAIL'}
              <span style={{ color: 'var(--text3)' }}> ({e.ms}ms)</span>
            </div>
          ))}
        </div>
      </div>

      {/* Trace viewer */}
      {trace && (
        <div data-tour-id="agent-trace">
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
      )}

      {/* Assert runner */}
      <div>
        <strong style={{ fontSize: 12 }}>Assertions</strong>
        <textarea
          data-tour-id="agent-assert-input"
          value={assertText}
          onChange={(e) => setAssertText(e.target.value)}
          rows={3}
          spellCheck={false}
          style={{ ...inputStyle, fontFamily: 'monospace', resize: 'vertical', marginTop: 4 }}
        />
        <button onClick={runAsserts} style={{ ...btnStyle, marginTop: 4 }}>Run asserts</button>
        {verdicts && (
          <div data-tour-id="agent-verdicts" style={{ display: 'flex', flexDirection: 'column', gap: 3, marginTop: 4 }}>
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

      {/* Project memory */}
      <div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong style={{ fontSize: 12 }}>Project memory</strong>
          <span style={{ fontSize: 11, color: 'var(--text3)' }}>{memory.length}/32768 bytes</span>
        </div>
        <div style={{ fontSize: 11, color: 'var(--text3)' }}>project/.agent/memory.md — agent-maintained facts/decisions/TODOs</div>
        <textarea
          data-tour-id="agent-memory"
          value={memory}
          onChange={(e) => setMemory(e.target.value)}
          rows={4}
          spellCheck={false}
          placeholder="Load memory, edit, then Save (replace)."
          style={{ ...inputStyle, fontFamily: 'monospace', resize: 'vertical', marginTop: 4 }}
        />
        <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
          <button onClick={loadMemory} style={btnStyle}>Load</button>
          <button onClick={saveMemory} style={btnStyle}>Save</button>
        </div>
      </div>

      {/* Tool reference */}
      <details>
        <summary style={{ fontSize: 11, color: 'var(--text3)', cursor: 'pointer' }}>
          All tools ({BROWSER_TOOLS.length})
        </summary>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, marginTop: 4 }}>
          {BROWSER_TOOLS.map((t) => (
            <div key={t} style={{ fontSize: 11 }}>
              <code>{t}</code> <span style={{ color: 'var(--text3)' }}>— {TOOL_DESCRIPTIONS[t] || ''}</span>
            </div>
          ))}
        </div>
      </details>
    </div>
  );
}
