/**
 * BYOK provider adapters: OpenAI-compatible (OpenAI / OpenRouter / Custom)
 * and Anthropic Messages — behind one `callProvider` shape.
 *
 * Canonical internal messages:
 *   { role:'system'|'user'|'assistant', content:string,
 *     toolCalls?: [{id,name,args}] }            (assistant, browser tool names)
 *   { role:'tool', toolCallId, toolName, content:string }  (tool result)
 *
 * Returns { text, toolCalls:[{id,name,args}] } with browser tool names
 * (agent.xxx). Provider function names cannot contain dots, so names are
 * encoded agent.getProject -> agent__getProject on the wire and decoded
 * on receipt (raw dotted names are also accepted, e.g. from mocks).
 *
 * OpenAI-compatible calls stream (SSE) when `stream` is left default;
 * a plain-JSON response (mock/proxy) is parsed as a fallback. Anthropic
 * calls are non-streaming (its SSE event grammar differs; v1 keeps the
 * Anthropic path simple and honest).
 *
 * No server proxy in v1: calls go direct from the browser, so CORS may
 * block some providers — errors are surfaced, never faked.
 */
import { BROWSER_TOOLS, TOOL_DESCRIPTIONS, TOOL_SCHEMAS } from './tools.schema.ts';

export const PROVIDER_PRESETS = {
  openai: { label: 'OpenAI', kind: 'openai', baseUrl: 'https://api.openai.com/v1', defaultModel: 'gpt-4o-mini' },
  anthropic: { label: 'Anthropic', kind: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', defaultModel: 'claude-3-5-sonnet-latest' },
  openrouter: { label: 'OpenRouter', kind: 'openai', baseUrl: 'https://openrouter.ai/api/v1', defaultModel: 'openai/gpt-4o-mini' },
  custom: { label: 'Custom (OpenAI-compatible)', kind: 'openai', baseUrl: '', defaultModel: '' },
};

export function encodeToolName(name) {
  return String(name || '').replace(/\./g, '__');
}

export function decodeToolName(name) {
  const n = String(name || '');
  if (BROWSER_TOOLS.includes(n)) return n;
  const decoded = n.split('__').join('.');
  return decoded;
}

export function buildOpenAITools() {
  return BROWSER_TOOLS.map((t) => ({
    type: 'function',
    function: {
      name: encodeToolName(t),
      description: TOOL_DESCRIPTIONS[t] || t,
      parameters: TOOL_SCHEMAS[t] || { type: 'object', properties: {} },
    },
  }));
}

export function buildAnthropicTools() {
  return BROWSER_TOOLS.map((t) => ({
    name: encodeToolName(t),
    description: TOOL_DESCRIPTIONS[t] || t,
    input_schema: TOOL_SCHEMAS[t] || { type: 'object', properties: {} },
  }));
}

function normalizeBase(u) {
  return String(u || '').trim().replace(/\/+$/, '');
}

export class ProviderError extends Error {
  constructor(message, status, body) {
    super(message);
    this.name = 'ProviderError';
    this.status = status;
    this.body = body;
  }
}

export function formatProviderError(err) {
  if (!err) return 'Unknown provider error.';
  if (err.name === 'AbortError') return 'Request stopped.';
  const status = err.status;
  const body = err.body ? String(err.body).slice(0, 600) : '';
  if (status === 401 || status === 403) {
    return `Authentication failed (HTTP ${status}) — check your API key.${body ? ` Provider said: ${body}` : ''}`;
  }
  if (status === 404) {
    return `Not found (HTTP 404) — the model or endpoint URL may be wrong. Check the model name and base URL.${body ? ` Provider said: ${body}` : ''}`;
  }
  if (status === 429) {
    return `Rate limited (HTTP 429) — wait a moment or check provider quota.${body ? ` Provider said: ${body}` : ''}`;
  }
  if (status) {
    return `Provider returned HTTP ${status}.${body ? ` ${body}` : ''}`;
  }
  const msg = String(err.message || err);
  if (/failed to fetch|networkerror|load failed/i.test(msg)) {
    return 'Network/CORS error calling the provider from the browser (no server proxy in v1). The provider may block direct browser calls — check the base URL, your connection, and provider CORS policy.';
  }
  return msg;
}

async function readErrorBody(res) {
  try { return (await res.text()).slice(0, 2000); } catch { return ''; }
}

/** Parse an OpenAI SSE payload (full text) into {text, toolCallsByIndex}. */
export function parseOpenAISSE(text) {
  let content = '';
  const fragments = new Map(); // index -> {id,name,argsText}
  for (const line of String(text || '').split(/\r?\n/)) {
    const t = line.trim();
    if (!t.startsWith('data:')) continue;
    const payload = t.slice(5).trim();
    if (payload === '[DONE]') continue;
    let chunk;
    try { chunk = JSON.parse(payload); } catch { continue; }
    const delta = chunk?.choices?.[0]?.delta || chunk?.choices?.[0]?.message || {};
    if (typeof delta.content === 'string') content += delta.content;
    for (const tc of delta.tool_calls || []) {
      const idx = tc.index ?? 0;
      const cur = fragments.get(idx) || { id: '', name: '', argsText: '' };
      if (tc.id) cur.id = tc.id;
      if (tc.function?.name) cur.name += tc.function.name;
      if (typeof tc.function?.arguments === 'string') cur.argsText += tc.function.arguments;
      fragments.set(idx, cur);
    }
  }
  const toolCalls = [...fragments.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, f]) => finishToolCall(f.id, f.name, f.argsText));
  return { text: content, toolCalls };
}

function finishToolCall(id, rawName, argsText) {
  let args = {};
  let argsError = null;
  if (typeof argsText === 'string' && argsText.trim()) {
    try { args = JSON.parse(argsText); }
    catch (e) { argsError = `tool arguments are not valid JSON: ${e.message}`; args = {}; }
  }
  const call = {
    id: id || `call-${Math.random().toString(36).slice(2, 10)}`,
    name: decodeToolName(rawName),
    args: (args && typeof args === 'object' && !Array.isArray(args)) ? args : {},
  };
  if (argsError) call.argsError = argsError;
  return call;
}

function openAIMessages(messages) {
  const out = [];
  for (const m of messages || []) {
    if (m.role === 'system') out.push({ role: 'system', content: m.content || '' });
    else if (m.role === 'user') out.push({ role: 'user', content: m.content || '' });
    else if (m.role === 'assistant') {
      const msg = { role: 'assistant', content: m.content || '' };
      if (Array.isArray(m.toolCalls) && m.toolCalls.length) {
        msg.tool_calls = m.toolCalls.map((c) => ({
          id: c.id,
          type: 'function',
          function: { name: encodeToolName(c.name), arguments: JSON.stringify(c.args || {}) },
        }));
      }
      out.push(msg);
    } else if (m.role === 'tool') {
      out.push({ role: 'tool', tool_call_id: m.toolCallId, content: m.content || '' });
    }
  }
  return out;
}

function anthropicMessages(messages) {
  const out = [];
  let pendingResults = [];
  const flush = () => {
    if (pendingResults.length) { out.push({ role: 'user', content: pendingResults }); pendingResults = []; }
  };
  for (const m of messages || []) {
    if (m.role === 'system') continue; // lifted into the system param by caller
    if (m.role === 'tool') {
      pendingResults.push({ type: 'tool_result', tool_use_id: m.toolCallId, content: String(m.content || '') });
      continue;
    }
    flush();
    if (m.role === 'user') {
      out.push({ role: 'user', content: [{ type: 'text', text: m.content || '' }] });
    } else if (m.role === 'assistant') {
      const blocks = [];
      if (m.content) blocks.push({ type: 'text', text: m.content });
      for (const c of m.toolCalls || []) {
        blocks.push({ type: 'tool_use', id: c.id, name: encodeToolName(c.name), input: c.args || {} });
      }
      out.push({ role: 'assistant', content: blocks.length ? blocks : [{ type: 'text', text: '' }] });
    }
  }
  flush();
  return out;
}

async function callOpenAICompat({ baseUrl, apiKey, model, temperature, messages, includeTools, signal, fetchFn, onTextDelta, stream, maxTokens }) {
  const base = normalizeBase(baseUrl);
  const url = `${base}/chat/completions`;
  const body = {
    model,
    messages: openAIMessages(messages),
    stream: stream !== false,
  };
  if (includeTools) { body.tools = buildOpenAITools(); body.tool_choice = 'auto'; }
  if (maxTokens) body.max_tokens = maxTokens;
  if (temperature !== null && temperature !== undefined && Number.isFinite(Number(temperature))) body.temperature = Number(temperature);
  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const res = await fetchFn(url, { method: 'POST', headers, body: JSON.stringify(body), signal });
  if (!res.ok) throw new ProviderError(`HTTP ${res.status} from ${url}`, res.status, await readErrorBody(res));

  const contentType = String(res.headers?.get?.('content-type') || '');
  // Streaming path: read incrementally when a reader is available.
  if (stream !== false && res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let raw = '';
    let emitted = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      raw += decoder.decode(value, { stream: true });
      const parsed = parseOpenAISSE(raw);
      if (onTextDelta && parsed.text.length > emitted) {
        onTextDelta(parsed.text.slice(emitted));
        emitted = parsed.text.length;
      }
    }
    raw += decoder.decode();
    if (raw.trim().startsWith('data:') || contentType.includes('text/event-stream')) {
      return parseOpenAISSE(raw);
    }
    // Plain JSON despite stream:true (mock/proxy) — fall through to JSON parse.
    try {
      const j = JSON.parse(raw);
      const msg = j?.choices?.[0]?.message || {};
      return {
        text: typeof msg.content === 'string' ? msg.content : '',
        toolCalls: (msg.tool_calls || []).map((tc) => finishToolCall(tc.id, tc.function?.name, tc.function?.arguments)),
      };
    } catch { /* fall through */ }
    return parseOpenAISSE(raw);
  }
  const rawText = await res.text();
  if (rawText.trim().startsWith('data:') || contentType.includes('text/event-stream')) {
    const parsed = parseOpenAISSE(rawText);
    if (onTextDelta && parsed.text) onTextDelta(parsed.text);
    return parsed;
  }
  let j;
  try { j = JSON.parse(rawText); }
  catch { throw new ProviderError('Provider returned a non-JSON response.', res.status, rawText.slice(0, 1000)); }
  const msg = j?.choices?.[0]?.message || {};
  return {
    text: typeof msg.content === 'string' ? msg.content : '',
    toolCalls: (msg.tool_calls || []).map((tc) => finishToolCall(tc.id, tc.function?.name, tc.function?.arguments)),
  };
}

async function callAnthropic({ baseUrl, apiKey, model, temperature, messages, includeTools, signal, fetchFn, maxTokens }) {
  const base = normalizeBase(baseUrl);
  const url = `${base}/messages`;
  const system = (messages || []).filter((m) => m.role === 'system').map((m) => m.content || '').join('\n\n');
  const body = {
    model,
    max_tokens: maxTokens || 4096,
    messages: anthropicMessages(messages),
  };
  if (system) body.system = system;
  if (includeTools) body.tools = buildAnthropicTools();
  if (temperature !== null && temperature !== undefined && Number.isFinite(Number(temperature))) body.temperature = Number(temperature);
  const headers = {
    'Content-Type': 'application/json',
    'anthropic-version': '2023-06-01',
    // Required for direct browser calls to the Anthropic API.
    'anthropic-dangerous-direct-browser-access': 'true',
  };
  if (apiKey) headers['x-api-key'] = apiKey;
  const res = await fetchFn(url, { method: 'POST', headers, body: JSON.stringify(body), signal });
  if (!res.ok) throw new ProviderError(`HTTP ${res.status} from ${url}`, res.status, await readErrorBody(res));
  let j;
  try { j = JSON.parse(await res.text()); }
  catch { throw new ProviderError('Anthropic returned a non-JSON response.', res.status, ''); }
  const blocks = Array.isArray(j?.content) ? j.content : [];
  const text = blocks.filter((b) => b.type === 'text').map((b) => b.text || '').join('');
  const toolCalls = blocks.filter((b) => b.type === 'tool_use').map((b) => ({
    id: b.id || `toolu-${Math.random().toString(36).slice(2, 10)}`,
    name: decodeToolName(b.name),
    args: (b.input && typeof b.input === 'object') ? b.input : {},
  }));
  return { text, toolCalls };
}

/**
 * One provider turn. opts:
 * {preset, baseUrl, apiKey, model, temperature, messages, includeTools,
 *  signal, fetchFn, onTextDelta, stream, maxTokens}
 */
export async function callProvider(opts) {
  const preset = PROVIDER_PRESETS[opts.preset] || PROVIDER_PRESETS.custom;
  const baseUrl = opts.baseUrl || preset.baseUrl;
  if (!baseUrl) throw new ProviderError('No base URL configured for the provider.');
  if (!opts.model) throw new ProviderError('No model configured.');
  const fetchFn = opts.fetchFn || ((...a) => fetch(...a));
  const common = {
    baseUrl, apiKey: opts.apiKey, model: opts.model, temperature: opts.temperature,
    messages: opts.messages, includeTools: opts.includeTools !== false,
    signal: opts.signal, fetchFn, maxTokens: opts.maxTokens,
  };
  if (preset.kind === 'anthropic') return callAnthropic(common);
  return callOpenAICompat({ ...common, onTextDelta: opts.onTextDelta, stream: opts.stream });
}

/** Minimal ping used by the Settings "Test Connection" button. */
export async function testProviderConnection(opts) {
  const out = await callProvider({
    ...opts,
    messages: [{ role: 'user', content: 'Reply with OK' }],
    includeTools: false,
    stream: false,
    maxTokens: 16,
  });
  return { ok: true, text: out.text || '' };
}
