// Perf (bundle-split): single lazy entry point for the @openhw/emulator
// package (17MB src: ~100 component logic+UI modules + circuit-validation +
// protocol-handlers). It used to ride the SimulatorPage chunk statically via
// `import *`, costing ~843KB of blocking JS before the simulator could paint.
//
// Design:
// - getEmulator() dynamically imports the package ONCE (cached promise) and
//   returns the namespace. Vite splits it into its own chunk loaded on demand.
// - The simulator route starts loading it immediately on mount (idle-time
//   preload in SimulatorPage) so it is warm before the user hits Run — but it
//   never blocks first paint.
// - Mutable registry slots (COMPONENT_REGISTRY etc.) are filled by
//   ensureEmulatorRegistry() and then RE-EXPORTED BY REFERENCE so existing
//   importers (hooks, utils, SimulatorPage) keep working with zero changes:
//   the objects are empty at module-eval time and populated before first use.
// - Validation entry points (FullCircuitValidator, runUnifiedValidation, …)
//   resolve through the same loader with a clear error if called too early
//   (UI gates Run behind registry-ready state).

let emulatorPromise = null;

export const getEmulator = () => {
  if (!emulatorPromise) {
    emulatorPromise = import('@openhw/emulator');
  }
  return emulatorPromise;
};

// Prefetch without awaiting — call on simulator route mount / hover of Run.
export const preloadEmulator = () => {
  try {
    getEmulator().catch(() => {});
  } catch (_) {}
};

import React from 'react';
import {
  CREATE_COMPONENT_TYPE,
  CREATE_COMPONENT_LABEL,
  CREATE_WASM_COMPONENT_TYPE,
  CREATE_WASM_COMPONENT_LABEL,
  STARTER_W,
  STARTER_H,
} from './componentCreatorStarter';

// ---- Mutable registry slots (populated by ensureEmulatorRegistry) ---------
// These are the SAME object identities importers hold; we mutate in place so
// no importer needs to re-import after load.
export const COMPONENT_REGISTRY = {};
export const LOCAL_PIN_DEFS = {};
export const BUILTIN_COMPONENT_TYPES = new Set();
export const LOCAL_CATALOG = [];
export const COMPONENT_RAW_SOURCES = {};

let registryPromise = null;

export const ensureEmulatorRegistry = () => {
  if (!registryPromise) {
    registryPromise = (async () => {
      const [{ GROUP_MAPPING }, emulator, rawSources] = await Promise.all([
        import('../constants/simulatorConstants.js'),
        getEmulator(),
        collectRawComponentSources(),
      ]);
      Object.assign(COMPONENT_RAW_SOURCES, rawSources);
      buildRegistryInto(emulator, COMPONENT_RAW_SOURCES, {
        COMPONENT_REGISTRY,
        LOCAL_PIN_DEFS,
        BUILTIN_COMPONENT_TYPES,
        LOCAL_CATALOG,
      }, GROUP_MAPPING);
      return emulator;
    })();
  }
  return registryPromise;
};

export const isEmulatorRegistryReady = () =>
  BUILTIN_COMPONENT_TYPES.size > 0;

// ---- Lazy raw-source collection (was: eager import.meta.glob at module top)
// import.meta.glob itself is compile-time, but marking it inside a function
// keeps the raw text blobs out of the initial module graph evaluation path
// and next to the registry build that consumes them.
export function collectRawComponentSources() {
  const rawFiles = {
    ...import.meta.glob('../../../../../openhw-studio-emulator/src/components/*/ui.tsx?raw', { eager: true, import: 'default' }),
    ...import.meta.glob('../../../../../openhw-studio-emulator/src/components/*/logic.ts?raw', { eager: true, import: 'default' }),
    ...import.meta.glob('../../../../../openhw-studio-emulator/src/components/*/validation.ts?raw', { eager: true, import: 'default' }),
    ...import.meta.glob('../../../../../openhw-studio-emulator/src/components/*/index.ts?raw', { eager: true, import: 'default' }),
    ...import.meta.glob('../../../../../openhw-studio-emulator/src/components/*/doc/index.html?raw', { eager: true, import: 'default' }),
  };

  const out = {};
  Object.entries(rawFiles).forEach(([filePath, raw]) => {
    const normalized = String(filePath || '').replace(/\\/g, '/').replace(/\?raw$/, '');
    const match = normalized.match(/\/components\/([^/]+)\/(.+)$/);
    if (!match) return;

    const [, componentType, leaf] = match;
    if (!out[componentType]) out[componentType] = {};
    const text = String(raw || '');

    if (leaf === 'ui.tsx') out[componentType].uiRaw = text;
    if (leaf === 'logic.ts') out[componentType].logicRaw = text;
    if (leaf === 'validation.ts') out[componentType].validationRaw = text;
    if (leaf === 'index.ts') out[componentType].indexRaw = text;
    if (leaf === 'doc/index.html') out[componentType].docRaw = text;
  });

  return out;
}

// Manifest-driven auto-discovery: any component folder dropped into
// openhw-studio-emulator/src/components/<name>/ with index.ts + manifest.json
// is picked up automatically without manual edits to central registry files.
export function collectAutoDiscoveredComponents() {
  try {
    const modules = import.meta.glob('../../../../../openhw-studio-emulator/src/components/*/index.ts', { eager: true });
    const discovered = {};
    Object.entries(modules).forEach(([filePath, mod]) => {
      const candidate = mod && (mod.default || mod);
      if (candidate && candidate.manifest && candidate.manifest.type) {
        discovered[candidate.manifest.type] = candidate;
      } else if (mod && typeof mod === 'object') {
        for (const [k, v] of Object.entries(mod)) {
          if (v && typeof v === 'object' && v.manifest && v.manifest.type) {
            discovered[v.manifest.type || k] = v;
          }
        }
      }
    });
    return discovered;
  } catch {
    return {};
  }
}

// Registry builder parameterized by the emulator namespace (was inline in
// componentRegistry.js closing over the static `import *`). Logic identical.
export function buildRegistryInto(EmulatorComponents, rawSources, slots, groupMapping) {
  const { COMPONENT_REGISTRY, LOCAL_PIN_DEFS, BUILTIN_COMPONENT_TYPES, LOCAL_CATALOG } = slots;
  const registry = COMPONENT_REGISTRY;
  const pinDefs = LOCAL_PIN_DEFS;
  // Schematic View symbols are exported by the emulator catalog and live with
  // the component code (src/components/<id>/schematic.ts). Attach them to the
  // live registry so the schematic generator reads the same source of truth.
  const schematics = EmulatorComponents.SCHEMATICS || {};

  const mergedComponents = {
    ...collectAutoDiscoveredComponents(),
    ...EmulatorComponents,
  };

  Object.entries(mergedComponents).forEach(([key, module]) => {
    if (key === 'BaseComponent') return;

    if (module && module.manifest) {
      const compId = module.manifest.type || module.manifest.id || key;
      const raw = rawSources[compId] || rawSources[key] || rawSources[compId.replace('openhw-', 'wokwi-')];
      const schematic = schematics[compId] || module.schematic || null;
      registry[compId] = raw
        ? {
          ...module,
          ...raw,
          ...(raw.docRaw ? { doc: raw.docRaw } : {}),
          ...(schematic ? { schematic } : {}),
        }
        : (schematic ? { ...module, schematic } : module);

      if (module.manifest.pins) {
        pinDefs[compId] = module.manifest.pins;
      }

      if (compId.startsWith('openhw-')) {
        const legacyId = compId.replace('openhw-', 'wokwi-');
        if (!registry[legacyId]) {
          registry[legacyId] = raw
            ? {
              ...module,
              ...raw,
              manifest: { ...module.manifest, type: legacyId, hiddenAlias: true },
              ...(raw.docRaw ? { doc: raw.docRaw } : {}),
              ...(schematic ? { schematic } : {}),
            }
            : { ...module, manifest: { ...module.manifest, type: legacyId, hiddenAlias: true }, ...(schematic ? { schematic } : {}) };
          if (module.manifest.pins) {
            pinDefs[legacyId] = module.manifest.pins;
          }
        }
      } else if (compId.startsWith('wokwi-')) {
        const modernId = compId.replace('wokwi-', 'openhw-');
        if (!registry[modernId]) {
          registry[modernId] = raw
            ? {
              ...module,
              ...raw,
              manifest: { ...module.manifest, type: modernId, hiddenAlias: true },
              ...(raw.docRaw ? { doc: raw.docRaw } : {}),
              ...(schematic ? { schematic } : {}),
            }
            : { ...module, manifest: { ...module.manifest, type: modernId, hiddenAlias: true }, ...(schematic ? { schematic } : {}) };
          if (module.manifest.pins) {
            pinDefs[modernId] = module.manifest.pins;
          }
        }
      }
    }
  });

  // Compatibility aliases
  const neopixelBaseModule = registry['wokwi-neopixel-matrix'];
  if (neopixelBaseModule?.manifest) {
    ['wokwi-ws2812b', 'wokwi-ws2821b'].forEach((aliasType) => {
      if (registry[aliasType]) return;
      registry[aliasType] = {
        ...neopixelBaseModule,
        manifest: {
          ...neopixelBaseModule.manifest,
          type: aliasType,
          hiddenAlias: true,
        },
      };
    });
  }

  Object.values(mergedComponents)
    .filter((m) => m && m.manifest)
    .map((m) => m.manifest.type || m.manifest.id)
    .filter(Boolean)
    .forEach((t) => BUILTIN_COMPONENT_TYPES.add(t));

  const catalog = buildCatalog(registry, groupMapping);
  LOCAL_CATALOG.length = 0;
  catalog.forEach((g) => LOCAL_CATALOG.push(g));
  registerCreateComponentStarter(slots);
}

// Built-in palette starters: placing one creates a project/components/<type>/
// folder (see useComponentPlacement). Their UI is a dashed placeholder box;
// Apply/Test in the designer swaps the placed instance to the real type.
function makeCreateStarterUI(label) {
  return function CreateStarterUI() {
  return React.createElement(
    'div',
    {
      style: {
        width: '100%',
        height: '100%',
        boxSizing: 'border-box',
        border: '2px dashed var(--accent, #00d4ff)',
        borderRadius: 8,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 4,
        background: 'rgba(0,212,255,0.06)',
        color: 'var(--text, #e2e8f0)',
        pointerEvents: 'none',
        userSelect: 'none',
      },
      'data-create-component-starter': 'true',
    },
    React.createElement(
      'span',
      { style: { fontSize: 22, lineHeight: 1, fontWeight: 700, color: 'var(--accent, #00d4ff)' } },
      '+',
    ),
    React.createElement(
      'span',
      { style: { fontSize: 11, fontWeight: 700, letterSpacing: 0.3 } },
      label,
    ),
  );
  };
}

function registerCreateStarterTile(slots, { type, label, description, w, h }) {
  const { COMPONENT_REGISTRY: registry, LOCAL_PIN_DEFS: pinDefs, LOCAL_CATALOG: catalog } = slots;
  if (registry[type]) return;
  const manifest = {
    type,
    label,
    description,
    group: 'Custom',
    w,
    h,
    pins: [],
  };
  registry[type] = {
    manifest,
    UI: makeCreateStarterUI(label),
    BOUNDS: { x: 4, y: 4, w: Math.max(10, w - 8), h: Math.max(10, h - 8) },
    isStarter: true,
  };
  pinDefs[type] = [];
  let group = catalog.find((g) => g.group === 'Custom');
  if (!group) {
    group = { group: 'Custom', items: [] };
    catalog.push(group);
  }
  if (!group.items.some((i) => i.type === type)) {
    const { pins: _pins, group: _g, ...catalogItem } = manifest;
    group.items.push(catalogItem);
  }
}

export function registerCreateComponentStarter(slots) {
  registerCreateStarterTile(slots, {
    type: CREATE_COMPONENT_TYPE,
    label: CREATE_COMPONENT_LABEL,
    description: 'Place to start a new custom component in project/components/.',
    w: STARTER_W,
    h: STARTER_H,
  });
  registerCreateStarterTile(slots, {
    type: CREATE_WASM_COMPONENT_TYPE,
    label: CREATE_WASM_COMPONENT_LABEL,
    description: 'Place to start a new WebAssembly-logic custom component in project/components/.',
    w: 144,
    h: 96,
  });
  sortCatalog(slots.LOCAL_CATALOG);
}

// Local catalog builder (groupMapping passed in from simulatorConstants so
// the loader itself stays free of extra static imports).
export function buildCatalog(registry, groupMapping) {
  const catalog = [];
  Object.values(registry).forEach((module) => {
    const manifest = module.manifest;
    if (!manifest || manifest.hiddenAlias) return;

    const groupName = groupMapping ? groupMapping[manifest.group || 'Misc'] || (manifest.group || 'Misc') : (manifest.group || 'Misc');
    let group = catalog.find((g) => g.group === groupName);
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

export function sortCatalog(catalog) {
  const GROUP_ORDER = ['Boards', 'Board Variants', 'Basic', 'Display', 'Input', 'Sensor', 'Output', 'Actuators', 'Misc', 'Logic'];
  catalog.sort((a, b) => {
    const groupA = String(a?.group || 'Misc');
    const groupB = String(b?.group || 'Misc');
    const idxA = GROUP_ORDER.indexOf(groupA);
    const idxB = GROUP_ORDER.indexOf(groupB);
    if (idxA === -1 && idxB === -1) return groupA.localeCompare(groupB);
    if (idxA === -1) return 1;
    if (idxB === -1) return -1;
    return idxA - idxB;
  });
}
