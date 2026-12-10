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
  sortCatalog,
} from './componentRegistry';
import { COMPONENTS_ROOT, parseComponentFolderPath } from './componentCreatorStarter';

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

  const newCatItem = { ...manifest };
  delete newCatItem.pins;
  delete newCatItem.group;

  const groupName = GROUP_MAPPING[manifest.group] || manifest.group || 'Misc';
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
  };
  if (manifest.pins) {
    LOCAL_PIN_DEFS[manifest.type] = manifest.pins;
  }
  return { registered: true, manifest, uiComponent };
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
