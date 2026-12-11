// Shared transpile+register / submit / ZIP-export path for user components.
//
// Single loader: useComponentZipUpload (ZIP upload) and the in-simulator
// Component Creator designer (Apply/Test, Publish, Export ZIP) both funnel
// through registerComponentFromFiles() here — there is intentionally no
// second injection implementation. Submit/payload/ZIP shapes mirror the
// ZIP-upload flow exactly (submitCustomComponent + offline enqueue, and the
// file set the upload harvests: manifest.json / ui.tsx / logic.ts /
// validation.ts / index.ts / doc/index.html).
import React from 'react';
import { submitCustomComponent } from '../../../services/simulatorService.js';
import { enqueueComponent } from '../../../services/offlineCache.js';
import { getBabel, getJSZip } from './exportUtils';
import { resolveUiExport } from './simulatorUtils';
import { assertSafeDynamicModule } from './dynamicModuleGuard';
import { GROUP_MAPPING } from '../constants/simulatorConstants';
import {
  COMPONENT_REGISTRY,
  LOCAL_CATALOG,
  LOCAL_PIN_DEFS,
  BUILTIN_COMPONENT_TYPES,
  sortCatalog,
  removeComponentFromRegistry,
} from './componentRegistry';
import {
  COMPONENTS_ROOT,
  CREATE_COMPONENT_TYPE,
  CREATE_WASM_COMPONENT_TYPE,
  STARTER_W,
  STARTER_H,
  parseComponentFolderPath,
  sanitizeFolderBase,
} from './componentCreatorStarter';

// Harvest one component folder out of projectFiles.
// Returns { folderType, manifestStr, uiStr, logicStr, validationStr,
//           indexStr, schematicStr, docHtml } (missing entries stay null).
export function collectComponentFolderFiles(projectFiles, folderType) {
  const prefix = `${COMPONENTS_ROOT}/${folderType}/`;
  const out = {
    folderType,
    manifestStr: null,
    uiStr: null,
    logicStr: null,
    validationStr: null,
    indexStr: null,
    schematicStr: null,
    docHtml: null,
  };
  for (const file of projectFiles || []) {
    const p = String(file?.path || file?.id || '');
    if (!p.startsWith(prefix)) continue;
    const leaf = p.slice(prefix.length);
    const content = file.content || '';
    if (leaf === 'manifest.json') out.manifestStr = content;
    else if (leaf === 'ui.tsx' || leaf === 'ui.jsx') out.uiStr = content;
    else if (leaf === 'logic.ts' || leaf === 'logic.js') out.logicStr = content;
    else if (leaf === 'validation.ts' || leaf === 'validation.js') out.validationStr = content;
    else if (leaf === 'index.ts' || leaf === 'index.js') out.indexStr = content;
    else if (leaf === 'schematic.ts' || leaf === 'schematic.js') out.schematicStr = content;
    else if (/^(?:doc|docs)\/.*\.html$/i.test(leaf)) out.docHtml = content;
  }
  return out;
}

export function missingComponentFiles(collected) {
  const missing = [];
  if (!collected?.manifestStr) missing.push('manifest.json');
  if (!collected?.uiStr) missing.push('ui.tsx');
  if (!collected?.logicStr) missing.push('logic.ts');
  if (!collected?.validationStr) missing.push('validation.ts');
  if (!collected?.indexStr) missing.push('index.ts');
  return missing;
}

export function parseCollectedManifest(collected) {
  return JSON.parse(collected.manifestStr);
}

export function buildSubmitPayload(collected) {
  const manifest = parseCollectedManifest(collected);
  return {
    id: manifest.type,
    manifest,
    ui: collected.uiStr,
    logic: collected.logicStr,
    validation: collected.validationStr,
    index: collected.indexStr,
    ...(collected.docHtml ? { doc: collected.docHtml } : {}),
  };
}

// Same submit contract as ZIP upload: try admin submit, else offline-enqueue.
export async function submitCollectedComponent(collected) {
  const payload = buildSubmitPayload(collected);
  try {
    await submitCustomComponent(payload);
    return { submitted: true, offlineQueued: false, payload };
  } catch (submitErr) {
    await enqueueComponent(payload);
    return { submitted: false, offlineQueued: true, payload };
  }
}

// Transpile (Babel), assert safety, evaluate UI and inject into the live
// registry + catalog + pin defs — the exact zero-touch sandbox injection
// useComponentZipUpload performs for uploaded ZIPs.
// Returns { registered: false } when the UI module exports no component
// (callers decide how to report it); throws on transpile/safety errors.
// Callers bump their catalog-version state after a successful register.
export async function registerComponentFromFiles(collected) {
  const manifest = parseCollectedManifest(collected);
  const { uiStr, logicStr, validationStr, indexStr, docHtml } = collected;

  // Type-collision guard: never overwrite a built-in (or the starter tile),
  // and never hijack another creator folder's registered type. Without this,
  // renaming manifest.type to e.g. "openhw-led" silently replaces the
  // built-in registry entry for the session. Checked before transpile so
  // the failure is a readable message, not a downstream surprise.
  if (
    BUILTIN_COMPONENT_TYPES.has(manifest.type) ||
    manifest.type === CREATE_COMPONENT_TYPE ||
    manifest.type === CREATE_WASM_COMPONENT_TYPE
  ) {
    throw new Error(
      `Component type "${manifest.type}" collides with a built-in component. ` +
      `Rename the type in manifest.json (e.g. "${manifest.type}-custom") and Apply again.`,
    );
  }
  const ownerFolder = manifest.type ? COMPONENT_REGISTRY[manifest.type]?.creatorFolder : null;
  if (ownerFolder && collected.folderType && ownerFolder !== collected.folderType) {
    throw new Error(
      `Component type "${manifest.type}" is already registered by creator folder ` +
      `"${ownerFolder}". Rename the type in manifest.json or delete that component first.`,
    );
  }

  const Babel = await getBabel();
  const transpileUI = Babel.transform(uiStr, {
    filename: 'ui.tsx',
    presets: ['react', 'typescript', 'env'],
  }).code;
  const transpileLogic = Babel.transform(logicStr, {
    filename: 'logic.ts',
    presets: ['typescript', 'env'],
  }).code;

  assertSafeDynamicModule(transpileUI, 'ui.tsx');
  assertSafeDynamicModule(transpileLogic, 'logic.ts');

  const exportsUI = {};
  const evalUI = new Function('exports', 'require', 'React', transpileUI);
  evalUI(
    exportsUI,
    (mod) => {
      if (mod === 'react') return React;
      if (mod.endsWith('manifest.json')) return manifest;
      return null;
    },
    React,
  );

  const uiComponent = resolveUiExport(exportsUI);
  if (!uiComponent) {
    return { registered: false, manifest };
  }
  const contextMenu =
    exportsUI[Object.keys(exportsUI).find((k) => k.toLowerCase().includes('contextmenu'))];

  const folderType = collected.folderType || null;

  const newCatItem = { ...manifest };
  delete newCatItem.pins;
  delete newCatItem.group;
  if (folderType) {
    // Creator-folder components (in-simulator designer) carry their folder
    // so palette placement, Apply-swap and delete-everywhere can find them.
    newCatItem.creatorFolder = folderType;
    newCatItem.isCreatorComponent = true;
  }

  const groupName = GROUP_MAPPING[manifest.group] || manifest.group || 'Misc';

  if (folderType) {
    // Manifest type was renamed since the last Apply (or since the
    // placeholder entry was created): drop stale same-folder registrations
    // under the old type so the palette/registry keep exactly one entry
    // per folder. Builtins are never unregistered.
    for (const staleType of Object.keys(COMPONENT_REGISTRY)) {
      if (
        staleType !== manifest.type &&
        COMPONENT_REGISTRY[staleType]?.creatorFolder === folderType &&
        !BUILTIN_COMPONENT_TYPES.has(staleType)
      ) {
        removeComponentFromRegistry(staleType);
      }
    }
    for (const g of LOCAL_CATALOG) {
      g.items = g.items.filter(
        (i) =>
          !(
            i?.creatorFolder === folderType &&
            (i.type !== manifest.type || g.group !== groupName)
          ),
      );
    }
  }

  let group = LOCAL_CATALOG.find((g) => g.group === groupName);
  if (!group) {
    group = { group: groupName, items: [] };
    LOCAL_CATALOG.push(group);
  }
  group.items = group.items.filter((i) => i.type !== manifest.type);
  group.items.push(newCatItem);
  sortCatalog(LOCAL_CATALOG);

  COMPONENT_REGISTRY[manifest.type] = {
    manifest,
    UI: uiComponent,
    BOUNDS: exportsUI.BOUNDS,
    ContextMenu: contextMenu,
    contextMenuDuringRun: !!(
      exportsUI.contextMenuDuringRun || manifest.contextMenuDuringRun
    ),
    contextMenuOnlyDuringRun: !!(
      exportsUI.contextMenuOnlyDuringRun || manifest.contextMenuOnlyDuringRun
    ),
    logicCode: transpileLogic,
    uiRaw: uiStr,
    logicRaw: logicStr,
    validationRaw: validationStr,
    indexRaw: indexStr,
    ...(docHtml ? { doc: docHtml } : {}),
    isDynamic: true,
    isCreatorPlaceholder: false,
    ...(folderType ? { creatorFolder: folderType } : {}),
  };
  if (manifest.pins) {
    LOCAL_PIN_DEFS[manifest.type] = manifest.pins;
  }
  return { registered: true, manifest, uiComponent };
}

// ── Creator palette lifecycle (Option A) ────────────────────────────────────
// Placing "Create Component" creates project/components/<folder>/ files and
// — via syncCreatorCatalogFromProjectFiles() below, driven by a SimulatorPage
// effect on projectFiles — IMMEDIATELY registers a Custom palette entry for
// the folder (named from its manifest, type from its manifest), before any
// Apply. Pre-Apply the registry holds a lightweight placeholder entry under
// that type (isCreatorPlaceholder); placement (useComponentPlacement) turns
// Custom-entry placements into the bound starter placeholder instance
// (type openhw-create-component + attrs.creatorFolder) until Apply/Test
// registers the real type, after which the same entry places real instances.
// Deleting a canvas instance never touches the entry or the folder (the sync
// keys off projectFiles folders, not canvas instances), so the component can
// be dragged/clicked back ("resurrected") at any time. The only deletion path
// that removes entry + folder + instances + registration is
// deleteCreatorComponentEverywhere (SimulatorPage), shared by the palette
// context menu and the Explorer "Delete folder" menu.

function makeCreatorPlaceholderUI(label) {
  return function CreatorPlaceholderUI() {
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
          gap: 2,
          background: 'rgba(0,212,255,0.06)',
          color: 'var(--text, #e2e8f0)',
          pointerEvents: 'none',
          userSelect: 'none',
          padding: 4,
        },
      },
      React.createElement(
        'span',
        { style: { fontSize: 16, lineHeight: 1, fontWeight: 700, color: 'var(--accent, #00d4ff)' } },
        '+',
      ),
      React.createElement(
        'span',
        { style: { fontSize: 10, fontWeight: 700, letterSpacing: 0.2, textAlign: 'center' } },
        label || 'My Component',
      ),
    );
  };
}

function ensureCreatorPlaceholderEntry(manifest, folderType) {
  const type = manifest.type || folderType;
  const existing = COMPONENT_REGISTRY[type];
  if (existing && !existing.isCreatorPlaceholder) return false; // real entry wins
  const stale =
    !existing ||
    existing.creatorFolder !== folderType ||
    existing.manifest?.label !== manifest.label ||
    existing.manifest?.type !== type;
  if (!stale) return false;
  COMPONENT_REGISTRY[type] = {
    manifest: { ...manifest },
    UI: makeCreatorPlaceholderUI(manifest.label || type),
    BOUNDS: {
      x: 4,
      y: 4,
      w: Math.max(10, (Number(manifest.w) || STARTER_W) - 8),
      h: Math.max(10, (Number(manifest.h) || STARTER_H) - 8),
    },
    isDynamic: false,
    isCreatorPlaceholder: true,
    creatorFolder: folderType,
  };
  return true;
}

// Palette Edit→Duplicate naming: the duplicate folder (== its manifest
// type) is `<base>-duplicate`, then `<base>-duplicate-2`, `-3`, … and its
// label is `<Original Label> Duplicate` (numbered likewise when needed).
// Collision guards mirror registerComponentFromFiles/syncCreatorCatalog:
// the candidate must not clash with a builtin type, a starter tile type, a
// registered type, a catalog type, or an existing creator folder.
export function nextDuplicateComponentName({ projectFiles, baseType, baseLabel } = {}) {
  const taken = new Set([CREATE_COMPONENT_TYPE, CREATE_WASM_COMPONENT_TYPE]);
  for (const t of BUILTIN_COMPONENT_TYPES) taken.add(t);
  for (const t of Object.keys(COMPONENT_REGISTRY)) taken.add(t);
  for (const g of LOCAL_CATALOG) {
    for (const i of g.items || []) if (i?.type) taken.add(i.type);
  }
  for (const f of projectFiles || []) {
    const folder = parseComponentFolderPath(f?.path || f?.id);
    if (folder) taken.add(folder);
  }
  const base = sanitizeFolderBase(baseType);
  const labelBase = String(baseLabel || baseType || 'Component').trim() || 'Component';
  for (let n = 1; ; n += 1) {
    const folderType = n === 1 ? `${base}-duplicate` : `${base}-duplicate-${n}`;
    if (!taken.has(folderType)) {
      return {
        folderType,
        type: folderType,
        label: n === 1 ? `${labelBase} Duplicate` : `${labelBase} Duplicate ${n}`,
      };
    }
  }
}

// Reconcile Custom catalog entries with the creator folders present in
// projectFiles. One entry per folder, named/typed from its manifest.json
// (live: editing type/label in manifest.json updates the entry on save).
// Entries whose folder has no files left are pruned (this is also the
// safety net under deleteCreatorComponentEverywhere, which removes the
// files + entry itself). A folder whose files remain but whose manifest is
// missing/unparseable keeps its existing entry untouched.
// Returns true when anything changed (callers bump catalog-version state).
export function syncCreatorCatalogFromProjectFiles(projectFiles) {
  const files = projectFiles || [];
  const folderFileCounts = new Map();
  const folderManifests = new Map();
  for (const file of files) {
    const p = String(file?.path || file?.id || '');
    const folder = parseComponentFolderPath(p);
    if (!folder) continue;
    folderFileCounts.set(folder, (folderFileCounts.get(folder) || 0) + 1);
    if (p === `${COMPONENTS_ROOT}/${folder}/manifest.json`) {
      try {
        const parsed = JSON.parse(file.content || '');
        if (parsed && typeof parsed === 'object') folderManifests.set(folder, parsed);
      } catch {
        /* invalid manifest: keep any existing entry as-is */
      }
    }
  }

  let changed = false;
  const isCreatorItem = (i) =>
    !!(i?.creatorFolder || i?.isCreatorComponent || i?.isCreatorPlaceholder);

  // Prune placeholder registrations + catalog entries for vanished folders.
  for (const [type, entry] of Object.entries(COMPONENT_REGISTRY)) {
    if (
      entry?.isCreatorPlaceholder &&
      entry.creatorFolder &&
      !folderFileCounts.has(entry.creatorFolder)
    ) {
      removeComponentFromRegistry(type);
      changed = true;
    }
  }
  for (const group of LOCAL_CATALOG) {
    const before = group.items.length;
    group.items = group.items.filter(
      (i) => !(isCreatorItem(i) && i.creatorFolder && !folderFileCounts.has(i.creatorFolder)),
    );
    if (group.items.length !== before) changed = true;
  }

  const findCreatorEntry = (folder) => {
    for (const group of LOCAL_CATALOG) {
      const item = group.items.find((i) => isCreatorItem(i) && i.creatorFolder === folder);
      if (item) return { group, item };
    }
    return null;
  };
  const ensureGroup = (groupName) => {
    let group = LOCAL_CATALOG.find((g) => g.group === groupName);
    if (!group) {
      group = { group: groupName, items: [] };
      LOCAL_CATALOG.push(group);
    }
    return group;
  };

  for (const [folder, manifest] of folderManifests) {
    const type = manifest.type || folder;
    if (
      !type ||
      type === CREATE_COMPONENT_TYPE ||
      type === CREATE_WASM_COMPONENT_TYPE ||
      BUILTIN_COMPONENT_TYPES.has(type)
    ) continue;
    const reg = COMPONENT_REGISTRY[type];
    const applied = !!(reg && !reg.isCreatorPlaceholder && reg.creatorFolder === folder);
    const groupName = GROUP_MAPPING[manifest.group] || manifest.group || 'Custom';

    const desired = { ...manifest };
    delete desired.pins;
    delete desired.group;
    desired.creatorFolder = folder;
    desired.isCreatorComponent = true;
    desired.isCreatorPlaceholder = !applied;

    let found = findCreatorEntry(folder);
    if (found && found.item.type !== type) {
      // Manifest type renamed: drop the old entry (+ its placeholder
      // registration). A real registration under the old type is left for
      // Apply/delete-everywhere to unregister — canvas instances of it
      // must keep rendering until then.
      const oldType = found.item.type;
      found.group.items = found.group.items.filter((i) => i !== found.item);
      changed = true;
      const oldReg = COMPONENT_REGISTRY[oldType];
      if (oldReg?.isCreatorPlaceholder && oldReg.creatorFolder === folder) {
        delete COMPONENT_REGISTRY[oldType];
        delete LOCAL_PIN_DEFS[oldType];
      }
      found = null;
    }
    if (found) {
      const differs =
        found.group.group !== groupName ||
        Object.keys(desired).some(
          (k) => JSON.stringify(found.item[k]) !== JSON.stringify(desired[k]),
        );
      if (differs) {
        if (found.group.group !== groupName) {
          found.group.items = found.group.items.filter((i) => i !== found.item);
          ensureGroup(groupName).items.push({ ...found.item, ...desired });
        } else {
          Object.assign(found.item, desired);
        }
        changed = true;
      }
    } else {
      const group = ensureGroup(groupName);
      const before = group.items.length;
      group.items = group.items.filter(
        (i) => !(i.type === type && isCreatorItem(i) && i.creatorFolder !== folder),
      );
      if (group.items.length !== before) changed = true;
      if (!group.items.some((i) => i.type === type)) {
        group.items.push(desired);
        changed = true;
      }
      // Same-type non-creator entry (e.g. ZIP upload): leave it alone;
      // placement falls back to the registry entry.
    }

    if (!applied && ensureCreatorPlaceholderEntry(manifest, folder)) changed = true;
    if (
      manifest.pins &&
      JSON.stringify(LOCAL_PIN_DEFS[type]) !== JSON.stringify(manifest.pins)
    ) {
      LOCAL_PIN_DEFS[type] = manifest.pins;
      changed = true;
    }
  }

  if (changed) sortCatalog(LOCAL_CATALOG);
  return changed;
}

// Export ZIP with the file set the ZIP upload accepts (mirrors the old
// Component Editor export: one folder named after the component type,
// doc/ + docs/ copies of the docs page).
export async function exportComponentFolderZip(collected) {
  const manifest = parseCollectedManifest(collected);
  const JSZip = await getJSZip();
  const zip = new JSZip();
  const folder = zip.folder(manifest.type || collected.folderType || 'my-component');
  folder.file('manifest.json', collected.manifestStr || '');
  folder.file('ui.tsx', collected.uiStr || '');
  folder.file('logic.ts', collected.logicStr || '');
  folder.file('validation.ts', collected.validationStr || '');
  folder.file('index.ts', collected.indexStr || '');
  if (collected.schematicStr) folder.file('schematic.ts', collected.schematicStr);
  if (collected.docHtml) {
    folder.folder('doc').file('index.html', collected.docHtml);
    folder.folder('docs').file('index.html', collected.docHtml);
  }
  const blob = await zip.generateAsync({ type: 'blob' });
  const fileName = `${manifest.type || collected.folderType || 'my-component'}.zip`;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  return { blob, fileName, manifest };
}

export { parseComponentFolderPath };
