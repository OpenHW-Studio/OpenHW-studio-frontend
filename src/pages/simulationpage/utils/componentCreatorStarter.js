// In-Simulator Component Creator — pure starter-file + parsing helpers.
// No React, no store: placement (useComponentPlacement), the designer panel
// (ComponentCreatorPanel) and the palette starter registration
// (emulatorLoader) all converge on the constants/helpers here.

export const CREATE_COMPONENT_TYPE = 'openhw-create-component';
export const CREATE_COMPONENT_LABEL = 'Create Component';
export const STARTER_W = 140;
export const STARTER_H = 96;
export const COMPONENTS_ROOT = 'project/components';
export const GRID = 24;

export function toPascalCase(s) {
  const out = String(s || '')
    .replace(/[^a-zA-Z0-9]+(.)/g, (_, c) => c.toUpperCase())
    .replace(/^[a-z]/, (c) => c.toUpperCase())
    .replace(/[^a-zA-Z0-9]/g, '');
  return out || 'MyComponent';
}

// project/components/<folder>/... → <folder>, else null.
export function parseComponentFolderPath(filePath) {
  const m = String(filePath || '').match(/^project\/components\/([^/]+)\//);
  return m ? m[1] : null;
}

// my-component, my-component-2, ... first name not present in existing paths.
export function nextComponentFolder(existingPaths) {
  const taken = new Set();
  for (const p of existingPaths || []) {
    const folder = parseComponentFolderPath(p?.path || p?.id || p);
    if (folder) taken.add(folder);
  }
  let candidate = 'my-component';
  let i = 2;
  while (taken.has(candidate)) {
    candidate = `my-component-${i}`;
    i += 1;
  }
  return candidate;
}

function escapeTemplateLiteral(value) {
  return String(value || '')
    .replace(/\\/g, '\\\\')
    .replace(/`/g, '\\`')
    .replace(/\$\{/g, '\\${');
}

function unescapeTemplateLiteral(value) {
  return String(value || '')
    .replace(/\\\$\{/g, '${')
    .replace(/\\`/g, '`')
    .replace(/\\\\/g, '\\');
}

export function clampBoundsToCanvas(bounds, compW, compH) {
  const cw = Math.max(GRID, Number(compW) || GRID);
  const ch = Math.max(GRID, Number(compH) || GRID);
  const safe = bounds || { x: 0, y: 0, w: cw, h: ch };
  const bw = Math.max(1, Math.min(Number(safe.w) || GRID, cw));
  const bh = Math.max(1, Math.min(Number(safe.h) || GRID, ch));
  const bx = Math.max(0, Math.min(Number(safe.x) || 0, cw - bw));
  const by = Math.max(0, Math.min(Number(safe.y) || 0, ch - bh));
  return { x: Math.round(bx), y: Math.round(by), w: Math.round(bw), h: Math.round(bh) };
}

export function parseBoundsFromUiSource(source, fallback) {
  const m = String(source || '').match(
    /BOUNDS\s*=\s*\{\s*x:\s*([\d.-]+)\s*,\s*y:\s*([\d.-]+)\s*,\s*w:\s*([\d.-]+)\s*,\s*h:\s*([\d.-]+)/,
  );
  if (!m) return fallback || { x: 0, y: 0, w: STARTER_W, h: STARTER_H };
  return {
    x: Number(m[1]) || 0,
    y: Number(m[2]) || 0,
    w: Number(m[3]) || 0,
    h: Number(m[4]) || 0,
  };
}

export function writeBoundsToUiSource(source, bounds) {
  const line = `export const BOUNDS = { x: ${Math.round(bounds.x) || 0}, y: ${Math.round(bounds.y) || 0}, w: ${Math.round(bounds.w) || 0}, h: ${Math.round(bounds.h) || 0} };`;
  const text = String(source || '');
  const re = /export\s+const\s+BOUNDS\s*=\s*\{[^}]*\};?/;
  if (re.test(text)) return text.replace(re, line);
  const importMatch = text.match(/^import[^\n]*\n/);
  if (importMatch) {
    const at = importMatch.index + importMatch[0].length;
    return `${text.slice(0, at)}\n${line}\n${text.slice(at)}`;
  }
  return `${line}\n${text}`;
}

// Extract the source SVG from an old-editor SVG-mode ui.tsx
// (String.raw markers __openhwSvgSource / __openhwSvgMarkup).
const SVG_SOURCE_VAR = '__openhwSvgSource';
const SVG_MARKUP_VAR = '__openhwSvgMarkup';

export function extractSvgFromUiSource(source) {
  const normalized = String(source || '').replace(/\r\n/g, '\n');
  const sourceMatch = normalized.match(
    new RegExp('const\\s+' + SVG_SOURCE_VAR + '\\s*=\\s*String\\.raw`([\\s\\S]*?)`'),
  );
  if (sourceMatch?.[1]) return unescapeTemplateLiteral(sourceMatch[1]);
  const markupMatch = normalized.match(
    new RegExp('const\\s+' + SVG_MARKUP_VAR + '\\s*=\\s*String\\.raw`([\\s\\S]*?)`'),
  );
  if (markupMatch?.[1]) {
    const decoded = unescapeTemplateLiteral(markupMatch[1]);
    const nested = decoded.match(/<svg[\s\S]*?<\/svg>/i);
    if (nested) return nested[0];
  }
  return '';
}

// Same fluid-SVG transform the old Component Editor uses for previews.
export function svgToFluid(svg) {
  if (!svg) return svg;
  const vbMatch = svg.match(/\bviewBox="([^"]+)"/);
  let viewBox = vbMatch ? vbMatch[1] : null;
  if (!viewBox) {
    const wm = svg.match(/<svg\b[^>]*?\bwidth="([\d.]+)"/);
    const hm = svg.match(/<svg\b[^>]*?\bheight="([\d.]+)"/);
    const vw = wm ? parseFloat(wm[1]) : 100;
    const vh = hm ? parseFloat(hm[1]) : 80;
    viewBox = `0 0 ${vw} ${vh}`;
  }
  return svg.replace(/<svg(\b[^>]*?)>/, (_, attrs) => {
    const cleaned = attrs
      .replace(/\s+viewBox="[^"]*"/gi, '')
      .replace(/\s+width="[^"]*"/gi, '')
      .replace(/\s+height="[^"]*"/gi, '');
    return `<svg${cleaned} viewBox="${viewBox}" width="100%" height="100%">`;
  });
}

export function starterManifest(folderType) {
  return {
    type: folderType,
    label: 'My Component',
    description: 'A custom component created in the Simulator. Edit manifest.json to rename it.',
    group: 'Custom',
    w: STARTER_W,
    h: STARTER_H,
    pins: [
      { id: 'IN', x: 0, y: 48, type: 'digital', direction: 'input', description: 'Input' },
      { id: 'OUT', x: STARTER_W, y: 48, type: 'digital', direction: 'output', description: 'Output' },
    ],
  };
}

export function starterUiCode(folderType) {
  const name = toPascalCase(folderType);
  const bounds = { x: 6, y: 6, w: STARTER_W - 12, h: STARTER_H - 12 };
  const sourceSvg = `<svg width="${STARTER_W}" height="${STARTER_H}" viewBox="0 0 ${STARTER_W} ${STARTER_H}" xmlns="http://www.w3.org/2000/svg">
  <rect x="2" y="2" width="${STARTER_W - 4}" height="${STARTER_H - 4}" rx="6" fill="#1e1e2e" stroke="#4ade80" stroke-width="2"/>
  <text x="${STARTER_W / 2}" y="${STARTER_H / 2 - 2}" text-anchor="middle" fill="#4ade80" font-size="12" font-family="monospace">My Component</text>
  <text x="${STARTER_W / 2}" y="${STARTER_H / 2 + 14}" text-anchor="middle" fill="#94a3b8" font-size="8" font-family="monospace">IN → OUT</text>
</svg>`;
  const fluidSvg = svgToFluid(sourceSvg);
  return `import React from 'react';

export const BOUNDS = { x: ${bounds.x}, y: ${bounds.y}, w: ${bounds.w}, h: ${bounds.h} };

// ── Component UI (SVG mode) ───────────────────────────────────────
const ${SVG_SOURCE_VAR} = String.raw\`${escapeTemplateLiteral(sourceSvg)}\`;
const ${SVG_MARKUP_VAR} = String.raw\`${escapeTemplateLiteral(fluidSvg)}\`;

export const ${name}UI = ({ state, attrs, isRunning }: { state:any; attrs:any; isRunning:boolean }) => (
    <div style={{ pointerEvents:'none', position:'absolute', inset:0 }} dangerouslySetInnerHTML={{ __html: ${SVG_MARKUP_VAR} }} />
);
`;
}

export function starterLogicCode(folderType) {
  const name = toPascalCase(folderType);
  return `import { BaseComponent } from '../BaseComponent';

export class ${name}Logic extends BaseComponent {
    private state: any = { outputHigh: false };

    reset() { this.state = { outputHigh: false }; }

    getSyncState() { return this.state; }

    update(cpuCycles: number, wires: any[], allInstances: any[]) {
        const inputHigh = this.getPinVoltage('IN') >= 2.5;
        this.state = { outputHigh: inputHigh };
        this.setPinVoltage('OUT', inputHigh ? 5 : 0);
    }

    onPinStateChange(pinId: string, isHigh: boolean, cpuCycles: number) {}
}
`;
}

// ── Designer templates (examples gallery, like Wokwi/Velxio custom-chip
// starters). Applying one rewrites logic.ts + ui.tsx and merges the
// template manifest (pins/attrs/controls/logicKind) into manifest.json.
// 'wasm' demonstrates the WebAssembly logic path: a minimal hand-built
// module exporting and2(i32,i32)->i32, instantiated by the logic class
// with a pure-JS fallback until/if instantiation succeeds.
const WASM_AND2_B64 = 'AGFzbQEAAAABBwFgAn9/AX8DAgEABwgBBGFuZDIAAAoJAQcAIAAgAXEL';

function ledLogicCode(folderType) {
  const name = toPascalCase(folderType);
  return `import { BaseComponent } from '../BaseComponent';

export class ${name}Logic extends BaseComponent {
    private state: any = { illuminated: false, brightness: 0 };

    reset() { this.state = { illuminated: false, brightness: 0 }; }

    getSyncState() { return this.state; }

    update(cpuCycles: number, wires: any[], allInstances: any[]) {
        const v = Math.max(0, (this.getPinVoltage('A') || 0) - (this.getPinVoltage('K') || 0));
        const on = v >= 2.0;
        this.state = { illuminated: on, brightness: on ? Math.min(255, Math.round((v / 5) * 255)) : 0 };
    }

    onPinStateChange(pinId: string, isHigh: boolean, cpuCycles: number) {}
}
`;
}

function ledUiCode(folderType) {
  const name = toPascalCase(folderType);
  return `import React from 'react';

export const BOUNDS = { x: 6, y: 6, w: 108, h: 84 };

export const ${name}UI = ({ state, attrs, isRunning }: { state:any; attrs:any; isRunning:boolean }) => (
    <div style={{ pointerEvents: 'none', position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <div style={{ textAlign: 'center' }}>
            <svg width="48" height="48" viewBox="0 0 48 48">
                <circle cx="24" cy="24" r="18" fill={state?.illuminated ? (attrs?.color || '#ef4444') : '#374151'} stroke="#111827" strokeWidth="2" />
                <circle cx="17" cy="17" r="5" fill="#ffffff" opacity={state?.illuminated ? 0.5 : 0.15} />
            </svg>
            <div style={{ color: '#e5e7eb', fontSize: 11, fontFamily: 'monospace' }}>{state?.illuminated ? 'ON' : 'OFF'}</div>
        </div>
    </div>
);
`;
}

function pushbuttonLogicCode(folderType) {
  const name = toPascalCase(folderType);
  return `import { BaseComponent } from '../BaseComponent';

export class ${name}Logic extends BaseComponent {
    private state: any = { pressed: false };

    reset() { this.state = { pressed: false }; }

    getSyncState() { return this.state; }

    onEvent(event: any) {
        if (event && event.type === 'press') this.state = { pressed: !!event.value };
    }

    update(cpuCycles: number, wires: any[], allInstances: any[]) {
        this.setPinVoltage('OUT', this.state.pressed ? (this.getPinVoltage('IN') || 0) : 0);
    }

    onPinStateChange(pinId: string, isHigh: boolean, cpuCycles: number) {}
}
`;
}

function pushbuttonUiCode(folderType) {
  const name = toPascalCase(folderType);
  return `import React from 'react';

export const BOUNDS = { x: 6, y: 6, w: 108, h: 84 };

export const ${name}UI = ({ state, attrs, isRunning }: { state:any; attrs:any; isRunning:boolean }) => (
    <div style={{ pointerEvents: isRunning ? 'auto' : 'none', position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <div
            onPointerDown={(e: any) => { e.stopPropagation(); attrs?.onInteract?.({ type: 'press', value: true }); }}
            onPointerUp={(e: any) => { e.stopPropagation(); attrs?.onInteract?.({ type: 'press', value: false }); }}
            onPointerLeave={() => attrs?.onInteract?.({ type: 'press', value: false })}
            style={{ width: 64, height: 40, borderRadius: 8, background: state?.pressed ? '#f59e0b' : '#334155', color: '#f8fafc', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 12, fontWeight: 700, fontFamily: 'monospace', cursor: isRunning ? 'pointer' : 'default', userSelect: 'none', border: '2px solid #0f172a' }}
        >
            {state?.pressed ? 'PRESSED' : 'PUSH'}
        </div>
    </div>
);
`;
}

function potentiometerLogicCode(folderType) {
  const name = toPascalCase(folderType);
  return `import { BaseComponent } from '../BaseComponent';

export class ${name}Logic extends BaseComponent {
    private state: any = { value: 50 };

    reset() { this.state = { value: Number(this.attrs?.value ?? 50) }; }

    getSyncState() { return this.state; }

    onEvent(event: any) {
        if (event && event.type === 'input') {
            const v = Math.max(0, Math.min(100, Number(event.value) || 0));
            this.state = { value: v };
        }
    }

    update(cpuCycles: number, wires: any[], allInstances: any[]) {
        const frac = (Number(this.state.value) || 0) / 100;
        const gnd = this.getPinVoltage('GND') || 0;
        const vccRaw = this.getPinVoltage('VCC');
        const vcc = vccRaw === null || vccRaw === undefined ? 5 : vccRaw;
        this.setPinVoltage('SIG', gnd + (vcc - gnd) * frac);
    }

    onPinStateChange(pinId: string, isHigh: boolean, cpuCycles: number) {}
}
`;
}

function potentiometerUiCode(folderType) {
  const name = toPascalCase(folderType);
  return `import React from 'react';

export const BOUNDS = { x: 6, y: 6, w: 108, h: 108 };

export const ${name}UI = ({ state, attrs, isRunning }: { state:any; attrs:any; isRunning:boolean }) => {
    const value = Math.max(0, Math.min(100, Number(state?.value ?? attrs?.value ?? 50) || 0));
    return (
        <div style={{ pointerEvents: isRunning ? 'auto' : 'none', position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 4 }}>
            <div style={{ width: 44, height: 44, borderRadius: '50%', background: '#1f2937', border: '2px solid #4b5563', position: 'relative' }}>
                <div style={{ position: 'absolute', left: '50%', top: '50%', width: 3, height: 16, background: '#f59e0b', transformOrigin: '50% 0', transform: 'translateX(-50%) rotate(' + (-135 + value * 2.7) + 'deg)' }} />
            </div>
            <input
                type="range" min={0} max={100} step={1} value={value}
                onChange={(e: any) => attrs?.onInteract?.({ type: 'input', value: Number(e.target.value) })}
                style={{ width: 96, pointerEvents: isRunning ? 'auto' : 'none' }}
            />
            <div style={{ color: '#e5e7eb', fontSize: 11, fontFamily: 'monospace' }}>{Math.round(value)}%</div>
        </div>
    );
};
`;
}

function andGateLogicCode(folderType, useWasm) {
  const name = toPascalCase(folderType);
  const wasmPrelude = useWasm
    ? `
const WASM_B64 = '${WASM_AND2_B64}';
let wasmExports: any = null;
try {
    const bytes = Uint8Array.from(atob(WASM_B64), (c: string) => c.charCodeAt(0));
    WebAssembly.instantiate(bytes).then((r: any) => { wasmExports = r.instance.exports; }).catch(() => { wasmExports = null; });
} catch (e) { wasmExports = null; }
`
    : '';
  const compute = useWasm
    ? 'const out = wasmExports?.and2 ? !!wasmExports.and2(a ? 1 : 0, b ? 1 : 0) : (a && b);'
    : 'const out = a && b;';
  return `import { BaseComponent } from '../BaseComponent';
${wasmPrelude}
export class ${name}Logic extends BaseComponent {
    private state: any = { a: false, b: false, y: false };

    reset() { this.state = { a: false, b: false, y: false }; }

    getSyncState() { return this.state; }

    update(cpuCycles: number, wires: any[], allInstances: any[]) {
        const a = (this.getPinVoltage('A') || 0) >= 2.5;
        const b = (this.getPinVoltage('B') || 0) >= 2.5;
        ${compute}
        this.state = { a, b, y: out };
        this.setPinVoltage('Y', out ? 5 : 0);
    }

    onPinStateChange(pinId: string, isHigh: boolean, cpuCycles: number) {}
}
`;
}

function andGateUiCode(folderType, useWasm) {
  const name = toPascalCase(folderType);
  const badge = useWasm
    ? `<div style={{ color: '#7dd3fc', fontSize: 9, fontFamily: 'monospace', fontWeight: 700 }}>WASM</div>`
    : '';
  return `import React from 'react';

export const BOUNDS = { x: 6, y: 6, w: 132, h: 84 };

export const ${name}UI = ({ state, attrs, isRunning }: { state:any; attrs:any; isRunning:boolean }) => {
    const dot = (on: any) => ({ width: 10, height: 10, borderRadius: '50%', background: on ? '#4ade80' : '#374151', border: '1px solid #0f172a' });
    return (
        <div style={{ pointerEvents: 'none', position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10 }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={dot(state?.a)} />
                <div style={dot(state?.b)} />
            </div>
            <div style={{ width: 44, height: 52, borderRadius: '0 22px 22px 0', background: '#1e293b', border: '2px solid #38bdf8', color: '#e2e8f0', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 18, fontWeight: 800, fontFamily: 'monospace' }}>&amp;</div>
            <div style={dot(state?.y)} />
            ${badge}
        </div>
    );
};
`;
}

export const COMPONENT_TEMPLATES = [
  {
    id: 'blank',
    label: 'Blank',
    blurb: 'IN → OUT passthrough starter',
    manifest: (folderType) => starterManifest(folderType),
    logicCode: starterLogicCode,
    uiCode: starterUiCode,
  },
  {
    id: 'led',
    label: 'LED',
    blurb: 'Lights when A−K ≥ 2V (color attr)',
    manifest: (folderType) => ({
      type: folderType, label: 'LED', description: 'LED template: anode A, cathode K.', group: 'Custom',
      w: 120, h: 96, attrs: { color: 'red' },
      pins: [
        { id: 'A', x: 0, y: 48, type: 'analog', direction: 'input', description: 'Anode' },
        { id: 'K', x: 120, y: 48, type: 'power', direction: 'input', description: 'Cathode (GND)' },
      ],
    }),
    logicCode: ledLogicCode,
    uiCode: ledUiCode,
  },
  {
    id: 'pushbutton',
    label: 'Pushbutton',
    blurb: 'Momentary switch — press it live in the canvas UI',
    manifest: (folderType) => ({
      type: folderType, label: 'Pushbutton', description: 'Pushbutton template: hold to pass IN to OUT.', group: 'Custom',
      w: 120, h: 96,
      pins: [
        { id: 'IN', x: 0, y: 48, type: 'digital', direction: 'input', description: 'Input' },
        { id: 'OUT', x: 120, y: 48, type: 'digital', direction: 'output', description: 'Output (to load)' },
      ],
    }),
    logicCode: pushbuttonLogicCode,
    uiCode: pushbuttonUiCode,
  },
  {
    id: 'potentiometer',
    label: 'Potentiometer',
    blurb: 'Live slider control drives SIG between GND and VCC',
    manifest: (folderType) => ({
      type: folderType, label: 'Potentiometer', description: 'Potentiometer template with a live range control.', group: 'Custom',
      w: 120, h: 120, attrs: { value: 50 },
      controls: [{ id: 'value', label: 'Position %', type: 'range', min: 0, max: 100, step: 1, default: 50 }],
      pins: [
        { id: 'VCC', x: 0, y: 24, type: 'power', direction: 'input', description: 'Positive supply' },
        { id: 'GND', x: 0, y: 96, type: 'power', direction: 'input', description: 'Ground' },
        { id: 'SIG', x: 120, y: 60, type: 'analog', direction: 'output', description: 'Wiper output' },
      ],
    }),
    logicCode: potentiometerLogicCode,
    uiCode: potentiometerUiCode,
  },
  {
    id: 'and-gate',
    label: 'AND Gate',
    blurb: 'Digital logic: Y = A AND B',
    manifest: (folderType) => ({
      type: folderType, label: 'AND Gate', description: 'AND gate template: Y = A AND B.', group: 'Custom',
      w: 144, h: 96,
      pins: [
        { id: 'A', x: 0, y: 24, type: 'digital', direction: 'input', description: 'Input A' },
        { id: 'B', x: 0, y: 72, type: 'digital', direction: 'input', description: 'Input B' },
        { id: 'Y', x: 144, y: 48, type: 'digital', direction: 'output', description: 'Output Y' },
      ],
    }),
    logicCode: (f) => andGateLogicCode(f, false),
    uiCode: (f) => andGateUiCode(f, false),
  },
  {
    id: 'wasm-and',
    label: 'WASM AND',
    blurb: 'Same AND gate, computed by an embedded WebAssembly module',
    manifest: (folderType) => ({
      type: folderType, label: 'WASM AND Gate', description: 'AND gate whose logic runs in WebAssembly (embedded and2 module, JS fallback).', group: 'Custom',
      logicKind: 'wasm',
      w: 144, h: 96,
      pins: [
        { id: 'A', x: 0, y: 24, type: 'digital', direction: 'input', description: 'Input A' },
        { id: 'B', x: 0, y: 72, type: 'digital', direction: 'input', description: 'Input B' },
        { id: 'Y', x: 144, y: 48, type: 'digital', direction: 'output', description: 'Output Y' },
      ],
    }),
    logicCode: (f) => andGateLogicCode(f, true),
    uiCode: (f) => andGateUiCode(f, true),
  },
];

export function starterValidationCode() {
  return `// Return { pass: true } for OK, { pass: false, message: '...' } for an error.
// Example rule:
// export const validation = [
//   {
//     id: 'my-component-vcc',
//     description: 'VCC must be connected',
//     check: (component, wires) => ({ pass: true }),
//   },
// ];
export const validation = [];
`;
}

export function starterIndexCode(folderType) {
  const name = toPascalCase(folderType);
  return `import manifest from './manifest.json';
import { ${name}UI, BOUNDS } from './ui';
import { ${name}Logic } from './logic';
import { validation } from './validation';

export default {
    manifest,
    UI: ${name}UI,
    LogicClass: ${name}Logic,
    BOUNDS,
    validation,
};
`;
}

// Mirrors real emulator components (e.g. logic-and-gate/schematic.ts).
// The schematic exporter falls back to a manifest-derived symbol for custom
// components, so this file is a starting point for hand-drawn symbols.
export function starterSchematicCode() {
  return `// Schematic symbol for Schematic View export. Custom components without a
// schematic.ts get a manifest-derived rectangle + labelled pins instead.
import type { SchematicSymbol } from "../schematic-types";
import { makeBaseSymbol } from "../schematic-helpers";
import manifest from "./manifest.json";

const symbol: SchematicSymbol = makeBaseSymbol(manifest);
export default symbol;
`;
}

export function starterDocCode(folderType, manifest) {
  const label = manifest?.label || 'My Component';
  const pins = manifest?.pins || [];
  const rows = pins
    .map(
      (p) =>
        `        <tr><td><code>${p.id}</code></td><td>${p.type || 'digital'}${p.direction ? ' / ' + p.direction : ''}</td><td>${p.description || ''}</td><td>${p.x}, ${p.y}</td></tr>`,
    )
    .join('\n');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1.0"/>
<title>${label} | OpenHW Studio</title>
<style>
  body { font-family: system-ui, sans-serif; margin: 24px; color: #1f2937; }
  table { border-collapse: collapse; margin: 12px 0; }
  th, td { border: 1px solid #d1d5db; padding: 6px 12px; text-align: left; }
  code { background: #f3f4f6; padding: 1px 5px; border-radius: 4px; }
</style>
</head>
<body>
<h1>${label}</h1>
<p>${manifest?.description || 'Custom component documentation.'}</p>
<p>Type: <code>${folderType}</code> · Size: ${manifest?.w || STARTER_W} × ${manifest?.h || STARTER_H}</p>
<h2>Pins</h2>
<table>
  <tr><th>Pin</th><th>Type</th><th>Description</th><th>X, Y</th></tr>
${rows}
</table>
<p>Edit this page in <code>doc/index.html</code> — it is shown in the designer Docs tab.</p>
</body>
</html>
`;
}

// [{ relativePath, content }] for a fresh component folder.
export function buildStarterFiles(folderType) {
  const manifest = starterManifest(folderType);
  return [
    { relativePath: 'manifest.json', content: `${JSON.stringify(manifest, null, 2)}\n` },
    { relativePath: 'ui.tsx', content: starterUiCode(folderType) },
    { relativePath: 'logic.ts', content: starterLogicCode(folderType) },
    { relativePath: 'validation.ts', content: starterValidationCode() },
    { relativePath: 'index.ts', content: starterIndexCode(folderType) },
    { relativePath: 'schematic.ts', content: starterSchematicCode() },
    { relativePath: 'doc/index.html', content: starterDocCode(folderType, manifest) },
  ];
}

// projectFiles-shaped records for a fresh folder (id === path, like board files).
export function buildStarterProjectFiles(folderType) {
  return buildStarterFiles(folderType).map(({ relativePath, content }) => {
    const path = `${COMPONENTS_ROOT}/${folderType}/${relativePath}`;
    return {
      id: path,
      path,
      name: relativePath.split('/').pop(),
      kind: 'code',
      componentFolder: folderType,
      content,
      dirty: true,
    };
  });
}
