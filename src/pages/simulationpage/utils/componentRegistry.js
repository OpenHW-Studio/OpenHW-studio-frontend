// Perf (bundle-split): thin re-export shim over ./emulatorLoader.js.
//
// History: this module statically imported the 17MB @openhw/emulator package
// (`import *`) AND eagerly inlined ~1.5MB of raw component sources via
// import.meta.glob — both landed in the initial SimulatorPage chunk. Now the
// emulator loads on demand; these bindings are live references to the loader's
// mutable slots (populated by ensureEmulatorRegistry() before first use), so
// ALL existing importers (hooks, utils, SimulatorPage) work unchanged.
//
// Pure helper functions (sortCatalog, buildCatalog, inject*, build*Source)
// are defined here and take explicit args — same behavior, no hidden imports.
import React from 'react';
import { assertSafeDynamicModule } from './dynamicModuleGuard';
import { toPascalCase, extractFunctionSource, resolveUiExport } from './simulatorUtils';
import { GROUP_MAPPING } from '../constants/simulatorConstants';
import {
  COMPONENT_REGISTRY,
  LOCAL_PIN_DEFS,
  BUILTIN_COMPONENT_TYPES,
  LOCAL_CATALOG,
  COMPONENT_RAW_SOURCES,
  collectRawComponentSources,
  ensureEmulatorRegistry,
  isEmulatorRegistryReady,
  getEmulator,
  preloadEmulator,
  sortCatalog as sortCatalogImpl,
} from './emulatorLoader';

export {
  COMPONENT_REGISTRY,
  LOCAL_PIN_DEFS,
  BUILTIN_COMPONENT_TYPES,
  LOCAL_CATALOG,
  COMPONENT_RAW_SOURCES,
  collectRawComponentSources,
  ensureEmulatorRegistry,
  isEmulatorRegistryReady,
  getEmulator,
  preloadEmulator,
};

export function sortCatalog(catalog) {
  return sortCatalogImpl(catalog);
}

export function normalizeGroupName(name, groupMapping = GROUP_MAPPING) {
  return groupMapping[name] || name;
}

export function buildCatalog(registry, groupMapping) {
  const catalog = [];
  Object.values(registry).forEach(module => {
    const manifest = module.manifest;
    if (!manifest || manifest.hiddenAlias) return;

    const groupName = normalizeGroupName(manifest.group || 'Misc', groupMapping);
    let group = catalog.find(g => g.group === groupName);
    if (!group) {
      group = { group: groupName, items: [] };
      catalog.push(group);
    }

    const { pins: _pins, group: _, ...catalogItem } = manifest;
    group.items.push(catalogItem);
  });
  sortCatalog(catalog);
  return catalog;
}

export function injectComponentsIntoRegistry(comps) {
  const registry = COMPONENT_REGISTRY;
  const pinDefs = LOCAL_PIN_DEFS;
  const builtinTypes = BUILTIN_COMPONENT_TYPES;
  const catalog = LOCAL_CATALOG;
  const groupMapping = GROUP_MAPPING;

  for (const comp of comps) {
    const { id, manifest, transpiledUI, transpiledLogic, uiRaw, logicRaw, validationRaw, indexRaw } = comp;
    if (!manifest || !transpiledUI) continue;

    if (builtinTypes.has(manifest.type)) continue;
    try {
      // SECURITY: every other dynamic-component eval path runs the guard;
      // the IDB-cache path reaches this function directly, so enforce it
      // here at the single eval choke point (covers all callers).
      assertSafeDynamicModule(transpiledUI, 'ui.tsx');
      if (transpiledLogic) assertSafeDynamicModule(transpiledLogic, 'logic.ts');
      const exportsUI = {};
      const evalUI = new Function('exports', 'require', 'React', transpiledUI);
      evalUI(exportsUI, (mod) => {
        if (mod === 'react') return React;
        if (mod.endsWith('manifest.json')) return manifest;
        return null;
      }, React);

      const uiComponent = resolveUiExport(exportsUI);
      if (!uiComponent) continue;

      // ── Static validation (no component invocation) ──
      // Never CALL the UI here: calling a function component directly runs
      // hooks outside React's renderer ("Invalid hook call") and crashes on
      // context-dependent code (display UIs read useDisplayRenderWorker
      // → null context → TypeError). Just verify the export + BOUNDS shape.
      if (typeof uiComponent !== 'function') {
        console.warn(`[ComponentCache] Skipping stale cached component "${id}" (UI export is not a function). Will re-fetch on next load.`);
        continue;
      }
      const boundsOk = exportsUI.BOUNDS == null || (
        typeof exportsUI.BOUNDS === 'object' &&
        Number.isFinite(Number(exportsUI.BOUNDS.w)) &&
        Number.isFinite(Number(exportsUI.BOUNDS.h))
      );
      if (!boundsOk) {
        console.warn(`[ComponentCache] Skipping stale cached component "${id}" (BOUNDS missing/malformed). Will re-fetch on next load.`);
        continue;
      }

      registry[manifest.type] = {
        manifest,
        UI: uiComponent,
        BOUNDS: exportsUI.BOUNDS,
        ContextMenu: exportsUI[Object.keys(exportsUI).find(k => k.toLowerCase().includes('contextmenu'))] || null,
        contextMenuDuringRun: !!(exportsUI.contextMenuDuringRun || manifest.contextMenuDuringRun),
        contextMenuOnlyDuringRun: !!(exportsUI.contextMenuOnlyDuringRun || manifest.contextMenuOnlyDuringRun),
        logicCode: transpiledLogic,
        uiRaw: uiRaw || '',
        logicRaw: logicRaw || '',
        validationRaw: validationRaw || '',
        indexRaw: indexRaw || '',
        isDynamic: true,
      };

      if (manifest.pins) pinDefs[manifest.type] = manifest.pins;

      const groupName = normalizeGroupName(manifest.group || 'Misc', groupMapping);
      let group = catalog.find(g => g.group === groupName);
      if (!group) { group = { group: groupName, items: [] }; catalog.push(group); }
      group.items = group.items.filter(i => i.type !== manifest.type);
      const { pins: _p, group: _g, ...catalogItem } = manifest;
      group.items.push(catalogItem);
    } catch (err) {
      console.warn(`[ComponentCache] Failed to inject component ${id}:`, err);
    }
  }
  sortCatalog(catalog);
}



// Remove a dynamically-injected component type from every registry surface
// injectComponentsIntoRegistry populates: COMPONENT_REGISTRY, LOCAL_PIN_DEFS,
// COMPONENT_RAW_SOURCES, and LOCAL_CATALOG (palette groups/items; groups left
// empty are dropped, counts derive from catalog items so palette updates
// follow). Builtin types are NEVER removable here — injection already skips
// them, and agent undo must not be able to unregister a shipped component.
// Returns { removed, type, reason? } — removed=false when absent/builtin.
export function removeComponentFromRegistry(type) {
  const t = String(type || '');
  if (!t) return { removed: false, type: t, reason: 'empty type' };
  if (BUILTIN_COMPONENT_TYPES.has(t)) {
    return { removed: false, type: t, reason: 'builtin component types cannot be unregistered' };
  }
  // Builtin legacy aliases (wokwi-* <-> openhw-*) are NOT in
  // BUILTIN_COMPONENT_TYPES (only canonical manifest types are), but their
  // entries are marked hiddenAlias — never unregister those either.
  if (COMPONENT_REGISTRY[t]?.manifest?.hiddenAlias) {
    return { removed: false, type: t, reason: 'builtin alias cannot be unregistered' };
  }
  let removed = false;
  if (Object.prototype.hasOwnProperty.call(COMPONENT_REGISTRY, t)) {
    delete COMPONENT_REGISTRY[t];
    removed = true;
  }
  if (Object.prototype.hasOwnProperty.call(LOCAL_PIN_DEFS, t)) {
    delete LOCAL_PIN_DEFS[t];
    removed = true;
  }
  if (Object.prototype.hasOwnProperty.call(COMPONENT_RAW_SOURCES, t)) {
    delete COMPONENT_RAW_SOURCES[t];
    removed = true;
  }
  // LOCAL_CATALOG is a live array hundreds of importers hold by reference —
  // mutate in place, never replace it.
  for (let gi = LOCAL_CATALOG.length - 1; gi >= 0; gi -= 1) {
    const group = LOCAL_CATALOG[gi];
    if (!group || !Array.isArray(group.items)) continue;
    const before = group.items.length;
    group.items = group.items.filter((i) => i?.type !== t);
    if (group.items.length !== before) removed = true;
    if (group.items.length === 0) LOCAL_CATALOG.splice(gi, 1);
  }
  if (removed) sortCatalog(LOCAL_CATALOG);
  return { removed, type: t };
}

export function buildUiSourceFromRegistry(registryInfo, fallbackType) {
  if (registryInfo?.uiRaw) return registryInfo.uiRaw;

  const manifest = registryInfo?.manifest || {};
  const name = toPascalCase(manifest.type || fallbackType || 'component');
  const uiFn = extractFunctionSource(registryInfo?.UI);
  if (!uiFn) return '';

  const b = registryInfo?.BOUNDS;
  const bounds = (b && typeof b === 'object')
    ? b
    : { x: 5, y: 5, w: Math.max((manifest.w || 100) - 10, 10), h: Math.max((manifest.h || 80) - 10, 10) };

  const lines = [
    "import React from 'react';",
    '',
    `export const BOUNDS = { x: ${Number(bounds.x) || 0}, y: ${Number(bounds.y) || 0}, w: ${Number(bounds.w) || 10}, h: ${Number(bounds.h) || 10} };`,
  ];

  if (registryInfo?.contextMenuDuringRun || manifest.contextMenuDuringRun) {
    lines.push('export const contextMenuDuringRun = true;');
  }
  if (registryInfo?.contextMenuOnlyDuringRun || manifest.contextMenuOnlyDuringRun) {
    lines.push('export const contextMenuOnlyDuringRun = true;');
  }

  lines.push('', `export const ${name}UI = ${uiFn};`);

  const ctxFn = extractFunctionSource(registryInfo?.ContextMenu);
  if (ctxFn) {
    lines.push('', `export const ContextMenu = ${ctxFn};`);
  }

  return lines.join('\n');
}

export function buildLogicSourceFromRegistry(registryInfo, fallbackType) {
  if (registryInfo?.logicRaw) return registryInfo.logicRaw;

  const logicClassSrc = extractFunctionSource(registryInfo?.LogicClass);
  if (logicClassSrc.startsWith('class ')) {
    return `import { BaseComponent } from '../BaseComponent';\n\nexport ${logicClassSrc}\n`;
  }

  const name = toPascalCase(registryInfo?.manifest?.type || fallbackType || 'component');
  return `import { BaseComponent } from '../BaseComponent';\n\nexport class ${name}Logic extends BaseComponent {\n  reset() {}\n  update() {}\n}\n`;
}

export function buildValidationSourceFromRegistry(registryInfo) {
  if (registryInfo?.validationRaw) return registryInfo.validationRaw;
  const validation = registryInfo?.validation;
  if (Array.isArray(validation)) {
    const rows = validation.map((rule) => {
      const id = JSON.stringify(rule?.id || 'rule');
      const description = JSON.stringify(rule?.description || '');
      const check = typeof rule?.check === 'function'
        ? String(rule.check)
        : '() => ({ pass: true })';
      return `  {\n    id: ${id},\n    description: ${description},\n    check: ${check},\n  }`;
    });
    return `export const validation = [\n${rows.join(',\n')}\n];\n`;
  }
  if (typeof validation === 'function') {
    return `export const validation = ${String(validation)};\n`;
  }
  return 'export const validation = [];\n';
}

export function buildIndexSourceFromRegistry(registryInfo, fallbackType) {
  if (registryInfo?.indexRaw) return registryInfo.indexRaw;
  const manifest = registryInfo?.manifest || {};
  const name = toPascalCase(manifest.type || fallbackType || 'component');
  const hasCtxMenu = typeof registryInfo?.ContextMenu === 'function';
  const hasDuringRun = !!(registryInfo?.contextMenuDuringRun || manifest.contextMenuDuringRun);
  const hasOnlyDuringRun = !!(registryInfo?.contextMenuOnlyDuringRun || manifest.contextMenuOnlyDuringRun);

  return `import manifest from './manifest.json';\nimport { ${name}UI, BOUNDS${hasDuringRun ? ', contextMenuDuringRun' : ''}${hasOnlyDuringRun ? ', contextMenuOnlyDuringRun' : ''}${hasCtxMenu ? ', ContextMenu' : ''} } from './ui';\nimport { ${name}Logic } from './logic';\nimport { validation } from './validation';\n\nexport default {\n  manifest,\n  UI: ${name}UI,\n  LogicClass: ${name}Logic,\n  BOUNDS,\n  validation,${hasCtxMenu ? '\n  ContextMenu,' : ''}${hasDuringRun ? '\n  contextMenuDuringRun,' : ''}${hasOnlyDuringRun ? '\n  contextMenuOnlyDuringRun,' : ''}\n};\n`;
}
