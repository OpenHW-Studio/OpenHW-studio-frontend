import { describe, it, expect, vi } from 'vitest';
import { encodeToolName, decodeToolName, parseOpenAISSE } from '../../src/agent/providers.js';
import { permissionDecision, MUTATING_TOOLS } from '../../src/agent/permissions.js';
import { runChatLoop } from '../../src/agent/byokLoop.js';

function jsonResponse(obj) {
  return {
    ok: true,
    status: 200,
    headers: { get: () => 'application/json' },
    text: async () => JSON.stringify(obj),
    body: null,
  };
}

function openAiTurn({ text = '', toolCalls = [] }) {
  return jsonResponse({
    choices: [{
      message: {
        content: text,
        tool_calls: toolCalls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: { name: tc.name, arguments: JSON.stringify(tc.args || {}) },
        })),
      },
    }],
  });
}

// Fake fetch: turns are consumed in order; each entry is a response factory
// receiving the parsed request body (so tests can assert wire shapes).
function scriptedFetch(turns) {
  const calls = [];
  const fetchFn = async (url, opts) => {
    const body = JSON.parse(opts.body);
    calls.push({ url, headers: opts.headers, body });
    const turn = turns[Math.min(calls.length - 1, turns.length - 1)];
    return typeof turn === 'function' ? turn(body) : turn;
  };
  return { fetchFn, calls };
}

const baseProvider = {
  preset: 'openai', baseUrl: 'https://example.test/v1', apiKey: 'test-key',
  model: 'test-model', temperature: null, permission: 'ask',
};

describe('tool name encoding', () => {
  it('round-trips dotted names and passes raw names through', () => {
    expect(encodeToolName('agent.getProject')).toBe('agent__getProject');
    expect(decodeToolName('agent__getProject')).toBe('agent.getProject');
    expect(decodeToolName('agent.getProject')).toBe('agent.getProject');
  });

  it('parses OpenAI SSE deltas into text + tool calls', () => {
    const sse = [
      'data: {"choices":[{"delta":{"content":"hel"}}]}',
      'data: {"choices":[{"delta":{"content":"lo","tool_calls":[{"index":0,"id":"c1","function":{"name":"agent__place","arguments":"{\\"type\\":"}}]}}]}',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"openhw-led\\",\\"x\\":1,\\"y\\":2}"}}]}}]}',
      'data: [DONE]',
    ].join('\n');
    const out = parseOpenAISSE(sse);
    expect(out.text).toBe('hello');
    expect(out.toolCalls).toEqual([{
      id: 'c1', name: 'agent.place', args: { type: 'openhw-led', x: 1, y: 2 },
    }]);
  });
});

describe('permissionDecision', () => {
  it('readonly blocks mutating tools but allows inspect/run/assert', () => {
    expect(permissionDecision('agent.place', 'readonly').action).toBe('block');
    expect(permissionDecision('agent.writeFile', 'readonly').action).toBe('block');
    expect(permissionDecision('agent.getProject', 'readonly').action).toBe('allow');
    expect(permissionDecision('agent.run', 'readonly').action).toBe('allow');
    expect(permissionDecision('agent.assert', 'readonly').action).toBe('allow');
  });

  it('ask approves mutating, auto allows except destructive', () => {
    expect(permissionDecision('agent.wire', 'ask').action).toBe('approve');
    expect(permissionDecision('agent.wire', 'auto').action).toBe('allow');
    expect(permissionDecision('agent.delete', 'auto').action).toBe('approve');
    expect(permissionDecision('agent.deleteFile', 'auto').action).toBe('approve');
    expect(MUTATING_TOOLS).toContain('agent.setFirmware');
    expect(MUTATING_TOOLS).toContain('agent.memoryWrite');
  });
});

describe('runChatLoop (mocked provider)', () => {
  it('executes a read tool and returns the final answer (OpenAI shape)', async () => {
    const { fetchFn, calls } = scriptedFetch([
      () => openAiTurn({ toolCalls: [{ id: 'c1', name: 'agent__getProject', args: {} }] }),
      () => openAiTurn({ text: 'You have 1 component.' }),
    ]);
    const callTool = vi.fn(async (tool) => ({ ok: true, result: { tool, components: [1] } }));
    const events = [];
    const res = await runChatLoop({
      provider: { ...baseProvider, permission: 'ask' },
      messages: [], newUserText: 'what is on the canvas?',
      callTool, fetchFn,
      requestApproval: async () => true,
      onToolEvent: (e) => events.push(e),
    });
    expect(res.ok).toBe(true);
    expect(res.text).toBe('You have 1 component.');
    expect(callTool).toHaveBeenCalledWith('agent.getProject', {});
    // Wire shape: encoded function name + auth header, tool result fed back.
    expect(calls[0].headers.Authorization).toBe('Bearer test-key');
    expect(calls[0].body.tools.some((t) => t.function.name === 'agent__getProject')).toBe(true);
    expect(calls[1].body.messages.some((m) => m.role === 'tool')).toBe(true);
    expect(events.map((e) => e.type)).toEqual(['start', 'done']);
  });

  it('Ask mode: rejecting a mutating call blocks execution', async () => {
    const { fetchFn } = scriptedFetch([
      () => openAiTurn({ toolCalls: [{ id: 'c1', name: 'agent__place', args: { type: 'openhw-led', x: 10, y: 20 } }] }),
      () => openAiTurn({ text: 'Understood, I will not place it.' }),
    ]);
    const callTool = vi.fn(async () => ({ ok: true }));
    const requestApproval = vi.fn(async () => false);
    const res = await runChatLoop({
      provider: { ...baseProvider, permission: 'ask' },
      messages: [], newUserText: 'place an led',
      callTool, fetchFn, requestApproval,
    });
    expect(requestApproval).toHaveBeenCalledOnce();
    expect(callTool.mock.calls.some(([t]) => t === 'agent.place')).toBe(false);
    const toolMsg = res.messages.find((m) => m.role === 'tool');
    expect(toolMsg.content).toContain('Rejected by user');
    expect(res.text).toBe('Understood, I will not place it.');
  });

  it('Ask mode: approving a mutating call executes it', async () => {
    const { fetchFn } = scriptedFetch([
      () => openAiTurn({ toolCalls: [{ id: 'c1', name: 'agent__place', args: { type: 'openhw-led', x: 10, y: 20 } }] }),
      () => openAiTurn({ text: 'Placed.' }),
    ]);
    const callTool = vi.fn(async (tool, args) => ({ ok: true, id: `${tool}-1`, args }));
    const res = await runChatLoop({
      provider: { ...baseProvider, permission: 'ask' },
      messages: [], newUserText: 'place an led',
      callTool, fetchFn,
      requestApproval: async () => true,
    });
    expect(res.ok).toBe(true);
    expect(callTool).toHaveBeenCalledWith('agent.place', { type: 'openhw-led', x: 10, y: 20 });
  });

  it('Read-only mode blocks a write tool with a clear blocked event', async () => {
    const { fetchFn } = scriptedFetch([
      () => openAiTurn({ toolCalls: [{ id: 'c1', name: 'agent__writeFile', args: { path: 'project/x.ino', content: 'x' } }] }),
      () => openAiTurn({ text: 'Read-only prevents writes.' }),
    ]);
    const callTool = vi.fn(async () => ({ ok: true }));
    const events = [];
    const res = await runChatLoop({
      provider: { ...baseProvider, permission: 'readonly' },
      messages: [], newUserText: 'write a file',
      callTool, fetchFn,
      requestApproval: async () => true,
      onToolEvent: (e) => events.push(e),
    });
    expect(callTool.mock.calls.some(([t]) => t === 'agent.writeFile')).toBe(false);
    expect(events.some((e) => e.type === 'blocked' && e.tool === 'agent.writeFile')).toBe(true);
    expect(res.messages.find((m) => m.role === 'tool').content).toContain('Read-only');
  });

  it('Anthropic shape: tool_use blocks decode and results return as tool_result', async () => {
    const anthropicText = (content) => jsonResponse({ content, stop_reason: 'end_turn' });
    const { fetchFn, calls } = scriptedFetch([
      () => anthropicText([{ type: 'tool_use', id: 'toolu_1', name: 'agent__validateCircuit', input: {} }]),
      () => anthropicText([{ type: 'text', text: 'Circuit is valid.' }]),
    ]);
    const callTool = vi.fn(async () => ({ ok: true, safe: true, errors: [] }));
    const res = await runChatLoop({
      provider: { ...baseProvider, preset: 'anthropic', baseUrl: 'https://example.test/v1' },
      messages: [], newUserText: 'validate it',
      callTool, fetchFn,
      requestApproval: async () => true,
    });
    expect(res.text).toBe('Circuit is valid.');
    expect(callTool).toHaveBeenCalledWith('agent.validateCircuit', {});
    expect(calls[0].url).toContain('/messages');
    expect(calls[0].headers['x-api-key']).toBe('test-key');
    expect(calls[0].headers['anthropic-version']).toBeDefined();
    expect(calls[0].body.tools.some((t) => t.name === 'agent__validateCircuit')).toBe(true);
    const secondBody = JSON.stringify(calls[1].body);
    expect(secondBody).toContain('tool_result');
    expect(secondBody).toContain('toolu_1');
  });

  it('surfaces provider HTTP errors instead of faking a result', async () => {
    const fetchFn = async () => ({
      ok: false, status: 401, headers: { get: () => 'application/json' },
      text: async () => '{"error":"bad key"}', body: null,
    });
    const res = await runChatLoop({
      provider: baseProvider, messages: [], newUserText: 'hi',
      callTool: vi.fn(async () => ({ ok: true })), fetchFn,
      requestApproval: async () => true,
    });
    expect(res.ok).toBe(false);
    expect(res.error).toContain('Authentication failed (HTTP 401)');
  });
});
