/**
 * Agent tool contract — single source of truth (§11 R0).
 *
 * Tool names + JSON schemas + trace/assert event schemas shared by:
 *  - frontend bridge (src/agent/bridge.ts) — executes on the live tab
 *  - relay copy (openhw-studio-agent-relay/src/schema.ts) — version-checked
 *  - in-browser panel (src/agent/panel.jsx) — same getTrace/assert JSON
 *
 * Wire envelopes:
 *  bridge→relay: { v:1, id, type:'bridge/hello', room, toolsVersion }
 *  relay→bridge: { v:1, id, type:'tools/call', tool, args }
 *  bridge→relay: { v:1, id, type:'tools/result', ok, result?, error? }
 *  bridge→relay: { v:1, type:'tools/progress', id, pct, note }
 *  either:       { v:1, type:'ping' } / { v:1, type:'pong' }
 */
export const AGENT_TOOLS_VERSION = 1;

export const BROWSER_TOOLS = [
  'agent.getProject',
  'agent.place',
  'agent.move',
  'agent.delete',
  'agent.setAttr',
  'agent.wire',
  'agent.unwire',
  'agent.validateCircuit',
  'agent.readComponent',
  'agent.reloadComponents',
  'agent.setFirmware',
  'agent.run',
  'agent.stop',
  'agent.interact',
  'agent.serialInput',
  'agent.startCapture',
  'agent.getTrace',
  'agent.assert',
  'agent.snapshot',
  'agent.bridgeStatus',
  // v1 additive (MCP-first, AI-agent worktree): files, compile, component
  // authoring, telemetry summary, project memory, undo. Additive tools are
  // wire-compatible — AGENT_TOOLS_VERSION stays 1.
  'agent.getFiles',
  'agent.readFile',
  'agent.writeFile',
  'agent.patchFile',
  'agent.deleteFile',
  'agent.compile',
  'agent.createComponent',
  'agent.applyComponent',
  'agent.telemetrySummary',
  'agent.memoryRead',
  'agent.memoryWrite',
  'agent.undoLast',
];

// Human-readable one-liners (panel tool palette + MCP discovery aid).
export const TOOL_DESCRIPTIONS: Record<string, string> = {
  'agent.getProject': 'Canvas model: components, wires, boards',
  'agent.place': 'Place a component by type at x,y',
  'agent.move': 'Move a component to x,y',
  'agent.delete': 'Delete a component (+ its wires)',
  'agent.setAttr': 'Set one component attribute',
  'agent.wire': 'Wire compId:pin -> compId:pin',
  'agent.unwire': 'Remove a wire by endpoints',
  'agent.validateCircuit': 'Run unified circuit validation',
  'agent.readComponent': 'Inspect a registry component type (manifest/pins)',
  'agent.reloadComponents': 'Validate registry entries for types',
  'agent.setFirmware': 'Record firmware intent for a board',
  'agent.run': 'Run the real simulator with watched capture + telemetry',
  'agent.stop': 'Stop the running simulation',
  'agent.interact': 'Send a UI event to a running component',
  'agent.serialInput': 'Send bytes to a board UART',
  'agent.startCapture': 'Arm worker trace capture (watch-scoped)',
  'agent.getTrace': 'Fetch worker trace events (PinChange/Serial/…)',
  'agent.assert': 'Evaluate assertions against the worker trace',
  'agent.snapshot': 'Full snapshot: project + pins + serial + telemetry + trace head',
  'agent.bridgeStatus': 'Bridge liveness + tools version',
  'agent.getFiles': 'List project files (id/path/name/kind/bytes), optional prefix filter',
  'agent.readFile': 'Read one project file by path (capped)',
  'agent.writeFile': 'Create/update a project file via editor store setters (creates dirs implicitly)',
  'agent.patchFile': 'Exact-string replace in a file (count-guarded)',
  'agent.deleteFile': 'Delete a project file via the store delete path',
  'agent.compile': 'Compile the board sketch via compileCode; returns ok/compileSource/diagnostics',
  'agent.createComponent': 'Create project/components/<type>/ starter files',
  'agent.applyComponent': 'Register a component folder in-memory (transpile+inject)',
  'agent.telemetrySummary': 'Compact per-component telemetry + pins + serial tail (bounded)',
  'agent.memoryRead': 'Read project/.agent/memory.md (agent-maintained notes)',
  'agent.memoryWrite': 'Write/append project/.agent/memory.md (32KB cap)',
  'agent.undoLast': 'Restore the pre-mutation snapshot (components/wires/files + component-registry injections)',
};

// JSON-schema params per tool (subset of full JSON Schema: type/properties/
// required/enum/default — relay validates args against these).
export const TOOL_SCHEMAS: Record<string, any> = {
  'agent.getProject': {
    type: 'object', properties: {}, additionalProperties: false,
  },
  'agent.place': {
    type: 'object',
    properties: {
      type: { type: 'string', description: 'Component type, e.g. openhw-led' },
      x: { type: 'number' }, y: { type: 'number' },
      attrs: { type: 'object' },
    },
    required: ['type', 'x', 'y'],
  },
  'agent.move': {
    type: 'object',
    properties: { id: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' } },
    required: ['id', 'x', 'y'],
  },
  'agent.delete': {
    type: 'object', properties: { id: { type: 'string' } }, required: ['id'],
  },
  'agent.setAttr': {
    type: 'object',
    properties: { id: { type: 'string' }, key: { type: 'string' }, value: {} },
    required: ['id', 'key', 'value'],
  },
  'agent.wire': {
    type: 'object',
    properties: {
      from: { type: 'string', description: "'compId:pin'" },
      to: { type: 'string', description: "'compId:pin'" },
    },
    required: ['from', 'to'],
  },
  'agent.unwire': {
    type: 'object',
    properties: { from: { type: 'string' }, to: { type: 'string' } },
    required: ['from', 'to'],
  },
  'agent.validateCircuit': {
    type: 'object', properties: {}, additionalProperties: false,
  },
  'agent.readComponent': {
    type: 'object', properties: { type: { type: 'string' } }, required: ['type'],
  },
  'agent.reloadComponents': {
    type: 'object',
    properties: { types: { type: 'array', items: { type: 'string' } } },
    required: ['types'],
  },
  'agent.setFirmware': {
    type: 'object',
    properties: {
      boardId: { type: 'string' },
      hex: { type: 'string' },
      pythonFiles: { type: 'object' },
      baud: { type: 'number' },
    },
    required: ['boardId'],
  },
  'agent.run': {
    type: 'object',
    properties: {
      capture: {
        type: 'object',
        properties: {
          budgetMs: { type: 'number', default: 3000 },
          watch: {
            type: 'object',
            properties: {
              pins: { type: 'array', items: { type: 'string' } },
              serial: { type: 'boolean' },
              components: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: { id: { type: 'string' }, keys: { type: 'array', items: { type: 'string' } } },
                  required: ['id'],
                },
              },
            },
          },
        },
      },
    },
  },
  'agent.stop': {
    type: 'object', properties: { runId: { type: 'string' } },
  },
  'agent.interact': {
    type: 'object',
    properties: {
      runId: { type: 'string' }, compId: { type: 'string' }, event: { type: 'string' },
    },
    required: ['compId', 'event'],
  },
  'agent.serialInput': {
    type: 'object',
    properties: {
      runId: { type: 'string' }, boardId: { type: 'string' }, bytes: { type: 'string' },
    },
    required: ['boardId', 'bytes'],
  },
  'agent.startCapture': {
    type: 'object',
    properties: {
      runId: { type: 'string' },
      watch: {
        type: 'object',
        properties: {
          pins: { type: 'array', items: { type: 'string' } },
          serial: { type: 'boolean' },
          components: {
            type: 'array',
            items: {
              type: 'object',
              properties: { id: { type: 'string' }, keys: { type: 'array', items: { type: 'string' } } },
              required: ['id'],
            },
          },
        },
      },
    },
    required: ['watch'],
  },
  'agent.getTrace': {
    type: 'object',
    properties: {
      runId: { type: 'string' },
      sinceSeq: { type: 'number', default: 0 },
      limit: { type: 'number', default: 500 },
    },
  },
  'agent.assert': {
    type: 'object',
    properties: {
      runId: { type: 'string' },
      assertions: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            when: { type: 'object' },
            expect: { type: 'object' },
            withinMs: { type: 'number' },
          },
          required: ['id', 'expect'],
        },
      },
    },
    required: ['assertions'],
  },
  'agent.snapshot': {
    type: 'object',
    properties: { runId: { type: 'string' }, kind: { type: 'string', enum: ['full'] } },
  },
  'agent.bridgeStatus': {
    type: 'object', properties: {}, additionalProperties: false,
  },
  'agent.getFiles': {
    type: 'object',
    properties: { prefix: { type: 'string', description: 'Path prefix filter, e.g. project/uno1/' } },
  },
  'agent.readFile': {
    type: 'object',
    properties: { path: { type: 'string', description: 'e.g. project/<boardId>/sketch.ino' } },
    required: ['path'],
  },
  'agent.writeFile': {
    type: 'object',
    properties: {
      path: { type: 'string' },
      content: { type: 'string' },
    },
    required: ['path', 'content'],
  },
  'agent.patchFile': {
    type: 'object',
    properties: {
      path: { type: 'string' },
      find: { type: 'string' },
      replace: { type: 'string' },
      expectedCount: { type: 'number', default: 1 },
    },
    required: ['path', 'find', 'replace'],
  },
  'agent.deleteFile': {
    type: 'object', properties: { path: { type: 'string' } }, required: ['path'],
  },
  'agent.compile': {
    type: 'object',
    properties: { boardId: { type: 'string', description: 'Defaults to first board on canvas' } },
  },
  'agent.createComponent': {
    type: 'object',
    properties: {
      type: { type: 'string', description: 'Folder/type, e.g. openhw-my-widget' },
      label: { type: 'string' },
      description: { type: 'string' },
      pins: { type: 'array', items: {} },
      overwrite: { type: 'boolean', default: false },
    },
    required: ['type'],
  },
  'agent.applyComponent': {
    type: 'object',
    properties: { type: { type: 'string', description: 'Component folder under project/components/' } },
    required: ['type'],
  },
  'agent.telemetrySummary': {
    type: 'object',
    properties: {
      componentIds: { type: 'array', items: { type: 'string' } },
      maxComponents: { type: 'number', default: 50 },
      maxBytes: { type: 'number', default: 32768 },
    },
  },
  'agent.memoryRead': {
    type: 'object', properties: {}, additionalProperties: false,
  },
  'agent.memoryWrite': {
    type: 'object',
    properties: {
      content: { type: 'string' },
      mode: { type: 'string', enum: ['replace', 'append'], default: 'replace' },
    },
    required: ['content'],
  },
  'agent.undoLast': {
    type: 'object', properties: {}, additionalProperties: false,
  },
};

// Trace event schema (§11.4): stable, versioned, sim-time stamped.
// { seq, cycles, simTimeMs, kind, ...payload } where kind ∈
// PinChange { boardId, pin, state } | SerialOutput { boardId, data, source }
// | ComponentState { id, key, value } | RunEvent { code, message? }.
export const TRACE_EVENT_KINDS = ['PinChange', 'SerialOutput', 'ComponentState', 'RunEvent'];

export const TRACE_CAPS = {
  maxEvents: 500,
  maxPayloadBytes: 1024 * 1024,
};

// Arg validation against TOOL_SCHEMAS (subset JSON Schema: type/properties/
// required/enum/items/additionalProperties). The relay enforces this before
// forwarding; the frontend bridge re-checks (defense in depth, and the
// in-browser panel calls validate directly). COPIED verbatim into
// openhw-studio-agent-relay/src/schema.ts — keep both in sync (the relay
// refuses to start on AGENT_TOOLS_VERSION mismatch; schema edits must land
// in the same change on both sides).
function argTypeOf(v: any): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  return typeof v;
}
function matchesArgType(v: any, t: string): boolean {
  switch (t) {
    case 'string': return typeof v === 'string';
    case 'number': return typeof v === 'number' && Number.isFinite(v);
    case 'integer': return Number.isInteger(v);
    case 'boolean': return typeof v === 'boolean';
    case 'array': return Array.isArray(v);
    case 'object': return v !== null && typeof v === 'object' && !Array.isArray(v);
    default: return true;
  }
}
export function validateArgValue(value: any, schema: any, path: string, errors: string[]): void {
  if (!schema || typeof schema !== 'object') return;
  if (Array.isArray(schema.enum)) {
    const hit = schema.enum.some((e: any) => JSON.stringify(e) === JSON.stringify(value));
    if (!hit) errors.push(`${path}: must be one of ${JSON.stringify(schema.enum)} (got ${JSON.stringify(value)})`);
  }
  if (schema.type && !matchesArgType(value, schema.type)) {
    errors.push(`${path}: must be of type ${schema.type} (got ${argTypeOf(value)})`);
    return;
  }
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    if (Array.isArray(schema.required)) {
      for (const key of schema.required) {
        if (value[key] === undefined) errors.push(`missing required arg: ${path}.${key}`);
      }
    }
    if (schema.properties && typeof schema.properties === 'object') {
      for (const [key, propSchema] of Object.entries(schema.properties)) {
        if (value[key] !== undefined) validateArgValue(value[key], propSchema, `${path}.${key}`, errors);
      }
      if (schema.additionalProperties === false) {
        for (const key of Object.keys(value)) {
          if (!(key in schema.properties)) errors.push(`${path}.${key}: unexpected arg`);
        }
      }
    }
  }
  if (Array.isArray(value) && schema.items) {
    value.forEach((item: any, i: number) => validateArgValue(item, schema.items, `${path}[${i}]`, errors));
  }
}
export function validateToolArgs(tool: string, args: any) {
  if (!BROWSER_TOOLS.includes(tool)) {
    return { ok: false, error: `unknown tool: ${tool}`, errors: [`unknown tool: ${tool}`] };
  }
  const effective = args === undefined || args === null ? {} : args;
  if (typeof effective !== 'object' || Array.isArray(effective)) {
    const error = `args for ${tool} must be an object (got ${argTypeOf(effective)})`;
    return { ok: false, error, errors: [error] };
  }
  const errors: string[] = [];
  validateArgValue(effective, TOOL_SCHEMAS[tool] || { type: 'object' }, 'args', errors);
  if (errors.length) return { ok: false, error: errors.join('; '), errors };
  return { ok: true, errors: [] as string[] };
}
export function validateToolCall(tool: string, args: any) {
  const r = validateToolArgs(tool, args);
  return r.ok ? { ok: true } : { ok: false, error: r.error };
}
