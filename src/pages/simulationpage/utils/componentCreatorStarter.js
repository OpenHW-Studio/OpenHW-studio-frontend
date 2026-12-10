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
      { id: 'IN', x: 0, y: 48, type: 'digital', description: 'Input' },
      { id: 'OUT', x: STARTER_W, y: 48, type: 'digital', description: 'Output' },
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
        `        <tr><td><code>${p.id}</code></td><td>${p.type || 'digital'}</td><td>${p.description || ''}</td><td>${p.x}, ${p.y}</td></tr>`,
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
