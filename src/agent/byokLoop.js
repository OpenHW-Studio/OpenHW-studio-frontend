/**
 * BYOK chat loop: provider turn -> validate -> permission gate -> execute
 * via the same backend.call surface as the MCP bridge -> feed results back
 * -> repeat until the model answers without tool calls (max rounds).
 *
 * Permission enforcement (see permissions.js):
 *  - Read-only: mutating tools are blocked with a clear error result the
 *    model (and user) can see; inspect/run/assert tools pass.
 *  - Ask: mutating calls in a batch wait on one approval card; Reject
 *    blocks only the gated calls, non-mutating calls in the batch run.
 *  - Auto: mutating calls run directly; destructive calls (delete…) still
 *    require approval.
 *
 * Results are never invented: every tool card result comes from backend.
 */
import { validateToolCall } from './tools.schema.ts';
import { permissionDecision } from './permissions.js';
import { callProvider, formatProviderError } from './providers.js';

export const SYSTEM_PROMPT = [
  'You are the OpenHW Studio Simulator agent. You help build and debug circuits in this live simulator.',
  'Tools (call them; never invent results): agent.getProject, agent.place, agent.move, agent.delete, agent.setAttr, agent.wire, agent.unwire, agent.validateCircuit, agent.readComponent, agent.reloadComponents, agent.setFirmware, agent.run, agent.stop, agent.interact, agent.serialInput, agent.startCapture, agent.getTrace, agent.assert, agent.snapshot, agent.bridgeStatus, agent.getFiles, agent.readFile, agent.writeFile, agent.patchFile, agent.deleteFile, agent.compile, agent.createComponent, agent.applyComponent, agent.telemetrySummary, agent.memoryRead, agent.memoryWrite, agent.undoLast.',
  'Debugging loop: inspect agent.getProject / agent.telemetrySummary / agent.snapshot, run agent.run (capture pins + serial), then verify with agent.getTrace and agent.assert. Use agent.compile to check firmware builds and report its errors honestly.',
  'Rules: never fabricate tool results, pin states, serial output, or compile outcomes — only report what tools returned. Prefer reading (getProject/readFile/validateCircuit) before editing. The user permission mode may block or ask before mutations; if a call is blocked or rejected, explain and adapt instead of retrying blindly. Keep answers concise and cite the tool evidence (values, errors, verdicts) behind each claim.',
].join('\n');

const CAPS = {
  project: 6000,
  activeFile: 4000,
  mentionedFile: 3000,
  validation: 1500,
  telemetry: 4000,
  trace: 1500,
  compile: 1500,
  toolResult: 8000,
};

function clip(s, cap, label) {
  const t = String(s ?? '');
  if (t.length <= cap) return t;
  return `${t.slice(0, cap)}\n[${label} truncated at ${cap} chars]`;
}
function safeJson(v) {
  try { return JSON.stringify(v); } catch { return String(v); }
}

/**
 * Bounded context block for the model. deps:
 * { callTool, userText, getActiveFile, getLastCompile, getTraceState }
 * getActiveFile() -> {path, content} | null
 * getTraceState() -> {events:[...]} | null (latest loaded trace, summarized)
 */
export async function buildChatContext(deps) {
  const { callTool, userText = '', getActiveFile, getLastCompile, getTraceState } = deps || {};
  const sections = [];
  const call = async (tool, args) => {
    try { return await callTool(tool, args || {}); }
    catch (e) { return { ok: false, error: String(e?.message || e) }; }
  };

  const project = await call('agent.getProject', {});
  sections.push(`## Project (agent.getProject)\n${clip(safeJson(project?.result ?? project), CAPS.project, 'project')}`);

  try {
    const active = typeof getActiveFile === 'function' ? getActiveFile() : null;
    if (active?.path) {
      sections.push(`## Active file: ${active.path}\n${clip(active.content || '', CAPS.activeFile, 'active file')}`);
    }
  } catch { /* active file is best-effort context */ }

  // Files the user mentions by path (max 2, bounded).
  try {
    const candidates = [...String(userText).matchAll(/[\w./-]+\.(?:ino|py|js|ts|jsx|tsx|md|json|txt|cpp|h|c|css|html)\b/g)]
      .map((m) => m[0].replace(/^\.\//, ''));
    if (candidates.length) {
      const list = await call('agent.getFiles', {});
      const paths = new Set(((list?.files || []).map((f) => f.path || f.id)));
      let read = 0;
      for (const p of candidates) {
        if (read >= 2) break;
        if (!paths.has(p)) continue;
        const f = await call('agent.readFile', { path: p });
        if (f?.ok) {
          sections.push(`## Mentioned file: ${p}\n${clip(f.content || '', CAPS.mentionedFile, 'mentioned file')}`);
          read += 1;
        }
      }
    }
  } catch { /* mentioned files are best-effort */ }

  const validation = await call('agent.validateCircuit', {});
  sections.push(`## Validation (agent.validateCircuit)\n${clip(safeJson(validation?.result ?? validation), CAPS.validation, 'validation')}`);

  const lastCompile = typeof getLastCompile === 'function' ? getLastCompile() : null;
  if (lastCompile) {
    sections.push(`## Last compile result\n${clip(safeJson(lastCompile), CAPS.compile, 'compile')}`);
  }

  const telemetry = await call('agent.telemetrySummary', {});
  sections.push(`## Telemetry summary (agent.telemetrySummary, bounded)\n${clip(safeJson(telemetry?.result ?? telemetry), CAPS.telemetry, 'telemetry')}`);

  try {
    const trace = typeof getTraceState === 'function' ? getTraceState() : null;
    const events = Array.isArray(trace) ? trace : (trace?.events || []);
    if (events.length) {
      const counts = {};
      for (const e of events) counts[e.kind] = (counts[e.kind] || 0) + 1;
      const serialTail = events.filter((e) => e.kind === 'SerialOutput').map((e) => String(e.data || '')).join('').slice(-1500);
      const pins = events.filter((e) => e.kind === 'PinChange').slice(-10)
        .map((e) => `${e.boardId}:${e.pin}=${e.state}`).join(', ');
      sections.push(`## Latest trace summary (${events.length} events: ${Object.entries(counts).map(([k, n]) => `${k}x${n}`).join(', ')})\nrecent pins: ${pins || 'none'}\nserial tail:\n${clip(serialTail, CAPS.trace, 'serial tail')}`);
    } else {
      sections.push('## Latest trace\nNo trace loaded yet. Use agent.run then agent.getTrace.');
    }
  } catch { /* trace summary best-effort */ }

  return sections.join('\n\n');
}

/**
 * Run the multi-round tool loop.
 * opts: { provider:{preset,baseUrl,apiKey,model,temperature}, messages,
 *         contextText, callTool, requestApproval, onToolEvent,
 *         onTextDelta, signal, fetchFn, maxRounds }
 * messages: canonical provider history (see providers.js) WITHOUT the new
 * user turn — the caller appends {role:'user'} before calling, or pass
 * newUserText. Returns {ok, cancelled, text, messages, rounds, error}.
 */
export async function runChatLoop(opts) {
  const {
    provider, contextText = '', callTool, requestApproval, onToolEvent,
    onTextDelta, signal, fetchFn, newUserText, maxRounds = 12,
  } = opts;
  const messages = [...(opts.messages || [])];
  if (typeof newUserText === 'string' && newUserText) messages.push({ role: 'user', content: newUserText });
  const roundsCap = Math.max(1, Math.min(24, Number(maxRounds) || 12));
  const emit = (e) => { try { onToolEvent?.(e); } catch { /* UI cosmetic */ } };
  const aborted = () => !!signal?.aborted;

  let finalText = '';
  for (let round = 1; round <= roundsCap; round += 1) {
    if (aborted()) return { ok: false, cancelled: true, text: finalText, messages, rounds: round - 1, error: 'Stopped.' };
    let turn;
    try {
      const turnMessages = [
        { role: 'system', content: SYSTEM_PROMPT },
        ...(contextText ? [{ role: 'system', content: `## Simulator context (bounded snapshot for this conversation turn)\n${contextText}` }] : []),
        ...messages,
      ];
      turn = await callProvider({
        preset: provider.preset, baseUrl: provider.baseUrl, apiKey: provider.apiKey,
        model: provider.model, temperature: provider.temperature,
        messages: turnMessages, includeTools: true, signal, fetchFn, onTextDelta,
      });
    } catch (err) {
      if (aborted() || err?.name === 'AbortError') {
        return { ok: false, cancelled: true, text: finalText, messages, rounds: round - 1, error: 'Stopped.' };
      }
      return { ok: false, cancelled: false, text: finalText, messages, rounds: round - 1, error: formatProviderError(err) };
    }

    const assistant = { role: 'assistant', content: turn.text || '', toolCalls: turn.toolCalls || [] };
    messages.push(assistant);
    finalText = turn.text || finalText;

    if (!assistant.toolCalls.length) {
      return { ok: true, cancelled: false, text: finalText, messages, rounds: round };
    }
    if (round === roundsCap) {
      return {
        ok: false, cancelled: false, text: finalText, messages, rounds: round,
        error: `Stopped after ${roundsCap} tool rounds (loop cap) before the model finished. Read the tool cards for what ran.`,
      };
    }

    // Partition the batch: validate -> permission -> (approve gate) -> execute.
    const gated = [];
    const immediate = [];
    for (const tc of assistant.toolCalls) {
      if (tc.argsError) {
        emit({ type: 'done', id: tc.id, tool: tc.name, args: tc.args, ok: false, result: { ok: false, error: tc.argsError } });
        messages.push({ role: 'tool', toolCallId: tc.id, toolName: tc.name, content: safeJson({ ok: false, error: tc.argsError }) });
        continue;
      }
      const v = validateToolCall(tc.name, tc.args || {});
      if (!v.ok) {
        emit({ type: 'done', id: tc.id, tool: tc.name, args: tc.args, ok: false, result: { ok: false, error: v.error } });
        messages.push({ role: 'tool', toolCallId: tc.id, toolName: tc.name, content: safeJson({ ok: false, error: v.error }) });
        continue;
      }
      const decision = permissionDecision(tc.name, provider.permission);
      if (decision.action === 'block') {
        emit({ type: 'blocked', id: tc.id, tool: tc.name, args: tc.args, ok: false, reason: decision.reason, result: { ok: false, error: decision.reason } });
        messages.push({ role: 'tool', toolCallId: tc.id, toolName: tc.name, content: safeJson({ ok: false, error: decision.reason }) });
      } else if (decision.action === 'approve') {
        gated.push({ tc, reason: decision.reason });
      } else {
        immediate.push(tc);
      }
    }

    const execute = async (tc) => {
      if (aborted()) return { result: { ok: false, error: 'Stopped before execution.' } };
      emit({ type: 'start', id: tc.id, tool: tc.name, args: tc.args });
      let result;
      try { result = await callTool(tc.name, tc.args || {}); }
      catch (e) { result = { ok: false, error: String(e?.message || e) }; }
      if (!result || typeof result !== 'object') result = { ok: result !== false, result };
      emit({ type: 'done', id: tc.id, tool: tc.name, args: tc.args, ok: !!result.ok, result });
      return { result };
    };

    // Execute non-gated calls first, then the approval gate for the rest.
    const resultsById = new Map();
    for (const tc of immediate) {
      const { result } = await execute(tc);
      resultsById.set(tc.id, result);
    }
    if (gated.length) {
      if (aborted()) return { ok: false, cancelled: true, text: finalText, messages, rounds: round, error: 'Stopped.' };
      emit({
        type: 'approval-needed',
        calls: gated.map(({ tc, reason }) => ({ id: tc.id, tool: tc.name, args: tc.args, reason })),
      });
      let approved = false;
      try { approved = !!(await requestApproval?.(gated.map(({ tc, reason }) => ({ id: tc.id, tool: tc.name, args: tc.args, reason })))); }
      catch { approved = false; }
      if (aborted()) return { ok: false, cancelled: true, text: finalText, messages, rounds: round, error: 'Stopped.' };
      if (!approved) {
        for (const { tc } of gated) {
          const rejected = { ok: false, error: `Rejected by user in ${provider.permission === 'auto' ? 'destructive-confirm' : 'Ask'} approval: ${tc.name} was not executed.` };
          emit({ type: 'done', id: tc.id, tool: tc.name, args: tc.args, ok: false, rejected: true, result: rejected });
          resultsById.set(tc.id, rejected);
        }
      } else {
        for (const { tc } of gated) {
          const { result } = await execute(tc);
          resultsById.set(tc.id, result);
        }
      }
    }

    for (const tc of assistant.toolCalls) {
      const result = resultsById.get(tc.id);
      if (!result) continue; // already appended (validation/blocked/argsError) above
      messages.push({
        role: 'tool', toolCallId: tc.id, toolName: tc.name,
        content: clip(safeJson(result), CAPS.toolResult, 'tool result'),
      });
    }
  }
  return { ok: false, cancelled: false, text: finalText, messages, rounds: roundsCap, error: `Stopped after ${roundsCap} tool rounds (loop cap).` };
}
