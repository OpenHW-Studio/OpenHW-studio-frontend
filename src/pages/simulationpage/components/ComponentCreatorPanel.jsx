import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as ReactJsxRuntime from 'react/jsx-runtime';
import * as ReactJsxDevRuntime from 'react/jsx-dev-runtime';
import { createPortal } from 'react-dom';
import { getBabel } from '../utils/exportUtils';
import { assertSafeDynamicModule } from '../utils/dynamicModuleGuard';
import { useEditorStore } from '../store/useEditorStore';
import {
  GRID,
  STARTER_W,
  STARTER_H,
  parseComponentFolderPath,
  parseBoundsFromUiSource,
  writeBoundsToUiSource,
  clampBoundsToCanvas,
  extractSvgFromUiSource,
  svgToFluid,
} from '../utils/componentCreatorStarter';
import {
  collectComponentFolderFiles,
  missingComponentFiles,
  exportComponentFolderZip,
  submitCollectedComponent,
} from '../utils/componentCreatorRegister';

// In-Simulator Component Designer: shown in the code tab whenever the active
// file lives under project/components/<type>/. Visual preview logic mirrors
// the old ComponentEditorPage (SvgPreview / ReactPreview, String.raw SVG
// mode + plain React ui.tsx, Babel transpile + eval); Bounds/Pins editing
// writes back into ui.tsx BOUNDS and manifest.json (w/h/pins) via the editor
// store, so files stay ordinary projectFiles.

const PIN_TYPES = ['digital', 'analog', 'power', 'nc', 'i2c', 'spi', 'uart'];

function useDebouncedValue(value, delay = 300) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(t);
  }, [value, delay]);
  return debounced;
}

// Designer panel width: fixed 380px by default, drag-resizable by its left
// edge (persisted). Height always stretches the full editor area.
const CREATOR_PANEL_WIDTH_KEY = 'openhw.componentCreatorPanelWidth';
const CREATOR_PANEL_DEFAULT_WIDTH = 380;
const CREATOR_PANEL_MIN_WIDTH = 280;
const CREATOR_PANEL_MAX_WIDTH = 760;

function loadCreatorPanelWidth() {
  try {
    const raw = Number(window.localStorage.getItem(CREATOR_PANEL_WIDTH_KEY));
    if (Number.isFinite(raw) && raw > 0) return clampCreatorPanelWidth(raw);
  } catch { /* ignore */ }
  return CREATOR_PANEL_DEFAULT_WIDTH;
}

function clampCreatorPanelWidth(w) {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const max = Math.max(CREATOR_PANEL_MIN_WIDTH, Math.min(CREATOR_PANEL_MAX_WIDTH, vw - 320));
  return Math.min(Math.max(CREATOR_PANEL_MIN_WIDTH, w), max);
}

const inputStyle = {
  background: 'var(--bg)',
  border: '1px solid var(--border)',
  borderRadius: 6,
  color: 'var(--text)',
  padding: '5px 8px',
  fontSize: 12,
  outline: 'none',
  width: '100%',
  boxSizing: 'border-box',
  fontFamily: "'Inter', sans-serif",
};
const labelStyle = {
  fontSize: 10,
  fontWeight: 700,
  color: 'var(--text3)',
  textTransform: 'uppercase',
  letterSpacing: 0.5,
  display: 'block',
  marginBottom: 4,
};
const btnStyle = (primary) => ({
  padding: '6px 10px',
  borderRadius: 7,
  fontSize: 11,
  fontWeight: 700,
  cursor: 'pointer',
  border: `1px solid ${primary ? 'var(--accent)' : 'var(--border)'}`,
  background: primary ? 'var(--accent)' : 'var(--bg)',
  color: primary ? '#000' : 'var(--text)',
});

// ── Transpiled React module eval (adapted from ComponentEditorPage) ─────────
function evalTranspiledReactModule(transformedCode) {
  assertSafeDynamicModule(transformedCode, 'ui.tsx');
  const exportsObj = {};
  const jsxRuntime = {
    jsx: (type, props, key) => (ReactJsxRuntime.jsx || React.createElement)(type, props, key),
    jsxs: (type, props, key) => (ReactJsxRuntime.jsxs || React.createElement)(type, props, key),
    jsxDEV: (type, props, key, ...rest) =>
      (ReactJsxDevRuntime.jsxDEV || React.createElement)(type, props, key, ...rest),
    Fragment: ReactJsxRuntime.Fragment || React.Fragment,
  };
  const reactModule = { __esModule: true, default: React, ...React };
  const refreshSig = () => () => {};
  const refreshReg = () => {};
  const stableS = () => {};
  const evalFn = new Function(
    'exports', 'require', 'React',
    '_s', '$RefreshSig$', '$RefreshReg$',
    'jsx', 'jsxs', 'jsxDEV', 'Fragment',
    'useState', 'useRef', 'useEffect', 'useMemo', 'useCallback',
    'useReducer', 'useLayoutEffect', 'useImperativeHandle', 'useContext',
    'useId', 'useDeferredValue', 'useTransition', 'useSyncExternalStore',
    transformedCode,
  );
  evalFn(
    exportsObj,
    (m) => {
      if (m === 'react') return reactModule;
      if (m === 'react/jsx-runtime') return ReactJsxRuntime;
      if (m === 'react/jsx-dev-runtime') return ReactJsxDevRuntime;
      if (String(m).endsWith('manifest.json')) return {};
      return null;
    },
    React,
    stableS,
    refreshSig,
    refreshReg,
    jsxRuntime.jsx,
    jsxRuntime.jsxs,
    jsxRuntime.jsxDEV,
    jsxRuntime.Fragment,
    React.useState,
    React.useRef,
    React.useEffect,
    React.useMemo,
    React.useCallback,
    React.useReducer,
    React.useLayoutEffect,
    React.useImperativeHandle,
    React.useContext,
    React.useId,
    React.useDeferredValue,
    React.useTransition,
    React.useSyncExternalStore,
  );
  return exportsObj;
}

// ── Drag/resize box (adapted from ComponentEditorPage DragResizeBox) ────────
const HANDLES = [
  { id: 'nw', pos: { top: -5, left: -5, cursor: 'nw-resize' } },
  { id: 'n', pos: { top: -5, left: '50%', transform: 'translateX(-50%)', cursor: 'n-resize' } },
  { id: 'ne', pos: { top: -5, right: -5, cursor: 'ne-resize' } },
  { id: 'e', pos: { top: '50%', right: -5, transform: 'translateY(-50%)', cursor: 'e-resize' } },
  { id: 'se', pos: { bottom: -5, right: -5, cursor: 'se-resize' } },
  { id: 's', pos: { bottom: -5, left: '50%', transform: 'translateX(-50%)', cursor: 's-resize' } },
  { id: 'sw', pos: { bottom: -5, left: -5, cursor: 'sw-resize' } },
  { id: 'w', pos: { top: '50%', left: -5, transform: 'translateY(-50%)', cursor: 'w-resize' } },
];

function DragResizeBox({ bx = 0, by = 0, bw = 100, bh = 100, scale = 1, color = '#4ade80', label, onChange, noMove = false, onlyEdges = false, snap = 0 }) {
  const startDrag = useCallback((e, handle) => {
    e.stopPropagation();
    e.preventDefault();
    const ox = e.clientX;
    const oy = e.clientY;
    const sv = { x: bx, y: by, w: bw, h: bh };
    const move = (me) => {
      const dx = (me.clientX - ox) / scale;
      const dy = (me.clientY - oy) / scale;
      let { x, y, w, h } = sv;
      if (handle === 'move') { x += dx; y += dy; }
      if (handle.includes('w')) { x += dx; w = Math.max(snap || 10, w - dx); }
      if (handle.includes('e')) { w = Math.max(snap || 10, w + dx); }
      if (handle.includes('n')) { y += dy; h = Math.max(snap || 10, h - dy); }
      if (handle.includes('s')) { h = Math.max(snap || 10, h + dy); }
      if (snap > 1) {
        x = Math.round(x / snap) * snap;
        y = Math.round(y / snap) * snap;
        w = Math.max(snap, Math.round(w / snap) * snap);
        h = Math.max(snap, Math.round(h / snap) * snap);
      } else {
        x = Math.round(x); y = Math.round(y); w = Math.round(w); h = Math.round(h);
      }
      onChange({ x, y, w, h });
    };
    const up = () => {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up);
    };
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', up);
  }, [bx, by, bw, bh, scale, onChange, snap]);

  const handles = onlyEdges ? HANDLES.filter((h) => ['se', 's', 'e'].includes(h.id)) : HANDLES;
  return (
    <div style={{ position: 'absolute', left: bx * scale, top: by * scale, width: bw * scale, height: bh * scale, border: `2px solid ${color}`, background: `${color}0d`, zIndex: 15, boxSizing: 'border-box', pointerEvents: 'all' }}>
      {label && <div style={{ position: 'absolute', top: -17, left: 0, fontSize: 9, fontWeight: 700, color, background: 'var(--bg)', padding: '1px 4px', borderRadius: 3, whiteSpace: 'nowrap' }}>{label}</div>}
      {!noMove && <div onPointerDown={(e) => startDrag(e, 'move')} style={{ position: 'absolute', inset: 8, cursor: 'move', zIndex: 16 }} />}
      {handles.map((h) => (
        <div key={h.id} onPointerDown={(e) => startDrag(e, h.id)} style={{ position: 'absolute', width: 10, height: 10, background: color, border: '2px solid rgba(0,0,0,.5)', borderRadius: 2, zIndex: 17, ...h.pos }} />
      ))}
    </div>
  );
}

// A ui.tsx whose component throws at RENDER time (not eval time) must show
// an inline preview error — never white-screen the whole simulator.
class UiPreviewErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }
  static getDerivedStateFromError(error) {
    return { error };
  }
  componentDidCatch(error) {
    this.props.onError?.(error);
  }
  render() {
    if (this.state.error) {
      return (
        <div style={{ position: 'absolute', inset: 0, background: 'rgba(255,68,68,.08)', border: '1px solid rgba(255,68,68,.35)', padding: 8, fontSize: 10, color: '#ff6b6b', overflow: 'auto', fontFamily: 'monospace', borderRadius: 4, lineHeight: 1.5 }}>
          <strong>Preview error:</strong><br />{this.state.error.message}
        </div>
      );
    }
    return this.props.children;
  }
}

// ── Live preview of the current ui.tsx ───────────────────────────────────────
function UiPreview({ uiSource, compW, compH, scale }) {
  const debounced = useDebouncedValue(uiSource, 300);
  const svgSource = useMemo(() => extractSvgFromUiSource(debounced), [debounced]);
  const [reactEl, setReactEl] = useState(null);
  const [err, setErr] = useState(null);

  useEffect(() => {
    if (svgSource || !debounced?.trim()) {
      setReactEl(null);
      setErr(null);
      return undefined;
    }
    let cancelled = false;
    (async () => {
      try {
        const Babel = await getBabel();
        if (cancelled) return;
        const transformed = Babel.transform(debounced, {
          filename: 'ui.tsx',
          presets: ['react', 'typescript', 'env'],
        }).code;
        const exportsUI = evalTranspiledReactModule(transformed);
        const keys = Object.keys(exportsUI);
        const compKey =
          keys.find((k) => typeof exportsUI[k] === 'function' && k.toLowerCase().endsWith('ui')) ||
          keys.find((k) => /ui|component|view|preview/i.test(k) && typeof exportsUI[k] === 'function') ||
          keys.find((k) => typeof exportsUI[k] === 'function');
        const Comp = compKey ? exportsUI[compKey] : null;
        if (typeof Comp !== 'function' && typeof Comp !== 'object') {
          throw new Error('No exported React component found in ui.tsx.');
        }
        if (!cancelled) {
          setReactEl(React.createElement(Comp, { state: {}, attrs: {}, isRunning: false }));
          setErr(null);
        }
      } catch (e) {
        if (!cancelled) {
          setErr(e.message);
          setReactEl(null);
        }
      }
    })();
    return () => { cancelled = true; };
  }, [debounced, svgSource]);

  const fluidSvg = useMemo(() => (svgSource ? svgToFluid(svgSource) : null), [svgSource]);
  const svgDataUrl = useMemo(
    () => (fluidSvg ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(fluidSvg)}` : ''),
    [fluidSvg],
  );

  if (svgSource) {
    return (
      <div style={{ position: 'absolute', top: 0, left: 0, width: compW, height: compH, transform: `scale(${scale})`, transformOrigin: 'top left', pointerEvents: 'none' }}>
        <img src={svgDataUrl} alt="" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'fill' }} />
      </div>
    );
  }
  if (err) {
    return (
      <div style={{ position: 'absolute', inset: 0, background: 'rgba(255,68,68,.08)', border: '1px solid rgba(255,68,68,.35)', padding: 8, fontSize: 10, color: '#ff6b6b', overflow: 'auto', fontFamily: 'monospace', borderRadius: 4, lineHeight: 1.5 }}>
        <strong>Preview error:</strong><br />{err}
      </div>
    );
  }
  if (reactEl) {
    return (
      <div style={{ position: 'absolute', top: 0, left: 0, width: compW, height: compH, transform: `scale(${scale})`, transformOrigin: 'top left', pointerEvents: 'none' }}>
        <UiPreviewErrorBoundary key={debounced} onError={(e) => setErr(e.message)}>
          {reactEl}
        </UiPreviewErrorBoundary>
      </div>
    );
  }
  return (
    <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--card)', border: '1px dashed var(--border)', borderRadius: 4 }}>
      <span style={{ color: 'var(--text3)', fontSize: 11 }}>No ui.tsx preview</span>
    </div>
  );
}

// ── Panel ────────────────────────────────────────────────────────────────────
export default function ComponentCreatorPanel({
  projectFiles,
  activeCodeFileId,
  components,
  selectedId,
  onApplyComponent,
  onPlaceCreatorComponent,
  appendConsoleEntry,
}) {
  const setFileContent = useEditorStore((s) => s.setFileContent);
  const [tab, setTab] = useState('visual');
  const [hiddenFolder, setHiddenFolder] = useState(null);
  const [zoomOverride, setZoomOverride] = useState(null);
  const [resizeMode, setResizeMode] = useState('bounds');
  const [placing, setPlacing] = useState(false);
  const [retakeIdx, setRetakeIdx] = useState(null);
  const [selectedPinIdx, setSelectedPinIdx] = useState(null);
  const [newPinId, setNewPinId] = useState('');
  const [newPinType, setNewPinType] = useState('digital');
  const [newPinDesc, setNewPinDesc] = useState('');
  const [checks, setChecks] = useState(null);
  const [checking, setChecking] = useState(false);
  const [busyAction, setBusyAction] = useState(null);
  const [actionMsg, setActionMsg] = useState(null);
  const [showApiHelp, setShowApiHelp] = useState(false);
  // Canvas-direct editing (Edit on canvas): overlay portalled into the
  // bound instance's comp-master node so it inherits world zoom/pan.
  const [canvasEdit, setCanvasEdit] = useState(false);
  const [canvasTool, setCanvasTool] = useState('bounds'); // 'bounds' | 'canvas' | 'pins'
  const [portalTarget, setPortalTarget] = useState(null);
  const [domScale, setDomScale] = useState(1);
  const domScaleRef = useRef(1);
  const overlayRootRef = useRef(null);
  const placeRequestedRef = useRef(null);
  const hadEditInstanceRef = useRef(false);
  const stageInnerRef = useRef(null);
  const panelRef = useRef(null);
  const [panelWidth, setPanelWidth] = useState(() => loadCreatorPanelWidth());
  const panelWidthRef = useRef(panelWidth);
  panelWidthRef.current = panelWidth;

  const persistPanelWidth = (next) => {
    panelWidthRef.current = next;
    try { window.localStorage.setItem(CREATOR_PANEL_WIDTH_KEY, String(next)); } catch { /* ignore */ }
  };

  // Drag the panel's left edge to resize its width. Pointer capture + blur
  // backstop so a release outside the window can't leave a stuck drag
  // (same lesson as the AI Agent panel resize).
  const startPanelWidthResize = (event) => {
    if (event.button !== 0) return;
    // NOTE: no preventDefault() here — preventing pointerdown suppresses the
    // compatibility mousedown, which breaks document-level mousedown
    // handlers (e.g. palette context-menu dismissal) for clicks on the grip.
    // Text selection during the drag is already blocked via userSelect below.
    event.stopPropagation();
    const startX = event.clientX;
    const startWidth = panelWidthRef.current;
    const onMove = (moveEvent) => {
      // Cap by the space actually available inside the Right Panel: parent
      // row width minus the Explorer sidebar (first child). The editor
      // column can shrink to 0, but the designer must never overflow the
      // aside's right edge (clipped off-screen).
      const parent = panelRef.current?.parentElement;
      let avail = CREATOR_PANEL_MAX_WIDTH;
      if (parent) {
        const explorerW = parent.firstElementChild?.getBoundingClientRect().width || 260;
        avail = Math.max(CREATOR_PANEL_MIN_WIDTH, parent.clientWidth - explorerW);
      }
      const cap = Math.min(CREATOR_PANEL_MAX_WIDTH, avail);
      const next = Math.min(Math.max(CREATOR_PANEL_MIN_WIDTH, startWidth + (startX - moveEvent.clientX)), cap);
      setPanelWidth(next);
      persistPanelWidth(next);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      window.removeEventListener('blur', onUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
    try { event.currentTarget?.setPointerCapture?.(event.pointerId); } catch { /* ignore */ }
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    window.addEventListener('blur', onUp);
  };

  const activeFile = useMemo(
    () => (projectFiles || []).find((f) => f.id === activeCodeFileId) || null,
    [projectFiles, activeCodeFileId],
  );
  const folderType = useMemo(
    () => parseComponentFolderPath(activeFile?.path || activeFile?.id),
    [activeFile],
  );

  const collected = useMemo(
    () => (folderType ? collectComponentFolderFiles(projectFiles, folderType) : null),
    [projectFiles, folderType],
  );
  const missing = useMemo(() => (collected ? missingComponentFiles(collected) : []), [collected]);

  const manifestObj = useMemo(() => {
    if (!collected?.manifestStr) return null;
    try {
      return JSON.parse(collected.manifestStr);
    } catch {
      return null;
    }
  }, [collected]);
  const manifestErr = collected?.manifestStr && !manifestObj ? 'manifest.json is not valid JSON.' : null;

  const compW = Math.max(GRID, Number(manifestObj?.w) || STARTER_W);
  const compH = Math.max(GRID, Number(manifestObj?.h) || STARTER_H);
  const bounds = useMemo(
    () => clampBoundsToCanvas(
      parseBoundsFromUiSource(collected?.uiStr, { x: 0, y: 0, w: compW, h: compH }),
      compW,
      compH,
    ),
    [collected?.uiStr, compW, compH],
  );
  const pins = manifestObj?.pins || [];
  const controls = manifestObj?.controls || [];

  const pinDotColor = (p, selected) => {
    if (selected) return '#f1c40f';
    if (p.type === 'power') return '#ef4444';
    if (p.direction === 'output') return '#4ade80';
    if (p.direction === 'inout') return '#f59e0b';
    return '#22d3ee';
  };

  const fitScale = Math.max(0.2, Math.min(2.5, Math.min(320 / compW, 260 / compH)));
  const scale = zoomOverride ?? fitScale;

  const fileIdForLeaf = useCallback((leaf) => {
    if (!folderType) return null;
    const found = (projectFiles || []).find(
      (f) => f.path === `project/components/${folderType}/${leaf}`,
    );
    return found?.id || null;
  }, [projectFiles, folderType]);

  const writeManifest = useCallback((next) => {
    const id = fileIdForLeaf('manifest.json');
    if (id) setFileContent(id, `${JSON.stringify(next, null, 2)}\n`);
  }, [fileIdForLeaf, setFileContent]);

  const updateManifest = useCallback((mutator) => {
    if (!manifestObj) return;
    writeManifest(mutator({ ...manifestObj, pins: [...(manifestObj.pins || [])] }));
  }, [manifestObj, writeManifest]);

  const writeBounds = useCallback((next) => {
    const id = fileIdForLeaf('ui.tsx');
    if (!id || !collected?.uiStr) return;
    const clamped = clampBoundsToCanvas(next, compW, compH);
    setFileContent(id, writeBoundsToUiSource(collected.uiStr, clamped));
  }, [fileIdForLeaf, collected?.uiStr, compW, compH, setFileContent]);

  const setCanvasSize = useCallback((w, h, currentBounds) => {
    const nextW = Math.max(GRID, Math.round(Number(w) || GRID));
    const nextH = Math.max(GRID, Math.round(Number(h) || GRID));
    updateManifest((m) => ({ ...m, w: nextW, h: nextH }));
    const id = fileIdForLeaf('ui.tsx');
    if (id && collected?.uiStr) {
      const clamped = clampBoundsToCanvas(currentBounds || bounds, nextW, nextH);
      setFileContent(id, writeBoundsToUiSource(collected.uiStr, clamped));
    }
  }, [updateManifest, fileIdForLeaf, collected?.uiStr, bounds, setFileContent]);

  const updatePin = useCallback((idx, patch) => {
    updateManifest((m) => ({
      ...m,
      pins: m.pins.map((p, i) => (i === idx ? { ...p, ...patch } : p)),
    }));
  }, [updateManifest]);

  const movePin = useCallback((idx, dir) => {
    updateManifest((m) => {
      const pins = [...m.pins];
      const j = idx + dir;
      if (j < 0 || j >= pins.length) return m;
      [pins[idx], pins[j]] = [pins[j], pins[idx]];
      return { ...m, pins };
    });
  }, [updateManifest]);

  // ── Live Controls (Wokwi-style sliders) ──
  const updateControl = useCallback((idx, patch) => {
    updateManifest((m) => {
      const nextControls = (m.controls || []).map((c, i) => (i === idx ? { ...c, ...patch } : c));
      const attrs = { ...(m.attrs || {}) };
      const c = nextControls[idx];
      if (c && patch.default !== undefined) attrs[c.id] = patch.default;
      return { ...m, controls: nextControls, attrs };
    });
  }, [updateManifest]);

  const addControl = useCallback(() => {
    updateManifest((m) => {
      const controls = [...(m.controls || [])];
      const id = `control${controls.length + 1}`;
      controls.push({ id, label: 'Control', type: 'range', min: 0, max: 100, step: 1, default: 50 });
      return { ...m, controls, attrs: { ...(m.attrs || {}), [id]: 50 } };
    });
  }, [updateManifest]);

  const deleteControl = useCallback((idx) => {
    updateManifest((m) => {
      const attrs = { ...(m.attrs || {}) };
      const removed = (m.controls || [])[idx];
      if (removed?.id) delete attrs[removed.id];
      return { ...m, controls: (m.controls || []).filter((_, i) => i !== idx), attrs };
    });
  }, [updateManifest]);

  // Reset transient pin-editing state when the folder changes.
  useEffect(() => {
    setPlacing(false);
    setRetakeIdx(null);
    setSelectedPinIdx(null);
    setChecks(null);
    setActionMsg(null);
    setCanvasEdit(false);
    setCanvasTool('bounds');
    placeRequestedRef.current = null;
    hadEditInstanceRef.current = false;
  }, [folderType]);

  // Shared by the panel Pins preview click-to-place and canvas Add Pin:
  // next P<n> id (deduped), the panel's chosen new-pin type/description.
  const addPinAtModel = ({ x, y }) => {
    let id = newPinId.trim() || `P${pins.length + 1}`;
    const existing = new Set(pins.map((p) => p.id));
    let suffix = 2;
    const baseId = id;
    while (existing.has(id)) {
      id = `${baseId}${suffix}`;
      suffix += 1;
    }
    updateManifest((m) => ({
      ...m,
      pins: [
        ...m.pins,
        { id, x, y, type: newPinType, ...(newPinDesc.trim() ? { description: newPinDesc.trim() } : {}) },
      ],
    }));
    setSelectedPinIdx(pins.length);
    setPlacing(false);
  };

  const handlePreviewClick = (e) => {
    if (tab !== 'pins') return;
    if (!placing && retakeIdx === null) return;
    const rect = stageInnerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const sc = rect.width / compW || scale;
    const x = Math.max(0, Math.min(compW, Math.round((e.clientX - rect.left) / sc)));
    const y = Math.max(0, Math.min(compH, Math.round((e.clientY - rect.top) / sc)));
    if (retakeIdx !== null) {
      updatePin(retakeIdx, { x, y });
      setSelectedPinIdx(retakeIdx);
      setRetakeIdx(null);
      setPlacing(false);
      return;
    }
    addPinAtModel({ x, y });
  };

  const startPinDrag = (e, idx) => {
    e.stopPropagation();
    e.preventDefault();
    const rect = stageInnerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const sc = rect.width / compW || scale;
    const move = (me) => {
      const x = Math.max(0, Math.min(compW, Math.round((me.clientX - rect.left) / sc)));
      const y = Math.max(0, Math.min(compH, Math.round((me.clientY - rect.top) / sc)));
      updatePin(idx, { x, y });
    };
    const up = () => {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up);
    };
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', up);
  };


  // ── Canvas-direct editing ─────────────────────────────────────────────────
  // The instance bound to the open folder (attrs.creatorFolder). If several
  // are placed, the canvas-selected one wins, else the first.
  const boundInstances = useMemo(
    () => (components || []).filter((c) => c?.attrs?.creatorFolder === folderType),
    [components, folderType],
  );
  const editComp = useMemo(() => {
    if (!boundInstances.length) return null;
    if (selectedId) {
      const sel = boundInstances.find((c) => c.id === selectedId);
      if (sel) return sel;
    }
    return boundInstances[0];
  }, [boundInstances, selectedId]);
  const editCompId = editComp?.id || null;
  const editRotation = Number(editComp?.rotation) || 0;

  // No bound instance: place one through the normal palette placement path
  // (onPlaceCreatorComponent → addComponentAtCenter), once per folder.
  useEffect(() => {
    if (!canvasEdit || !folderType) return;
    if (editCompId) { placeRequestedRef.current = null; return; }
    if (placeRequestedRef.current === folderType) return;
    if (typeof onPlaceCreatorComponent !== 'function') return;
    placeRequestedRef.current = folderType;
    Promise.resolve(onPlaceCreatorComponent(folderType)).catch(() => {});
  }, [canvasEdit, folderType, editCompId, onPlaceCreatorComponent]);

  // Instance deleted mid-edit → exit cleanly (placement-in-flight is not).
  useEffect(() => {
    if (editCompId) {
      hadEditInstanceRef.current = true;
    } else if (canvasEdit && hadEditInstanceRef.current) {
      hadEditInstanceRef.current = false;
      setCanvasEdit(false);
      setPlacing(false);
    }
  }, [canvasEdit, editCompId]);

  // ESC exits canvas edit mode.
  useEffect(() => {
    if (!canvasEdit) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setCanvasEdit(false);
        setPlacing(false);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [canvasEdit]);

  // Resolve the portal target (the instance's comp-master node) live.
  useEffect(() => {
    if (!canvasEdit || !editCompId) {
      if (portalTarget) setPortalTarget(null);
      return;
    }
    const el = document.getElementById(`comp-master-${editCompId}`);
    if (el && el !== portalTarget) setPortalTarget(el);
    else if (!el && portalTarget) setPortalTarget(null);
  }, [canvasEdit, editCompId, components, portalTarget]);

  // Effective on-screen scale of the world transform (for counter-scaling
  // overlay chrome like handles/toolbar). Zoom changes resize the target.
  useEffect(() => {
    if (!canvasEdit || !portalTarget) return undefined;
    const measure = () => {
      const node = overlayRootRef.current || portalTarget;
      const r = node.getBoundingClientRect();
      const s = compW ? r.width / compW : 0;
      if (Number.isFinite(s) && s > 0) {
        domScaleRef.current = s;
        setDomScale((prev) => (Math.abs(prev - s) > 0.001 ? s : prev));
      }
    };
    measure();
    let ro = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(measure);
      ro.observe(portalTarget);
      if (overlayRootRef.current) ro.observe(overlayRootRef.current);
    }
    window.addEventListener('resize', measure);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [canvasEdit, portalTarget, compW]);

  const rotateDelta = useCallback((dx, dy) => {
    if (!editRotation) return [dx, dy];
    const th = (editRotation * Math.PI) / 180;
    const c = Math.cos(th);
    const s = Math.sin(th);
    return [dx * c + dy * s, -dx * s + dy * c];
  }, [editRotation]);

  // Drag helper: NOTE no preventDefault on pointerdown — that would suppress
  // the compatibility mousedown other handlers rely on. stopPropagation keeps
  // the canvas pan/comp-drag from starting (overlay is a DOM sibling of the
  // component body and a React-tree outsider to <main>, so main's React pan
  // handler never sees these events; wheel zoom is opted out via
  // data-no-canvas-scroll on the overlay root).
  const startCanvasDrag = (e, onMoveDelta) => {
    e.stopPropagation();
    const scaleNow = domScaleRef.current || 1;
    const ox = e.clientX;
    const oy = e.clientY;
    const move = (me) => {
      let dx = (me.clientX - ox) / scaleNow;
      let dy = (me.clientY - oy) / scaleNow;
      [dx, dy] = rotateDelta(dx, dy);
      onMoveDelta(dx, dy);
    };
    const up = () => {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up);
      document.removeEventListener('pointercancel', up);
    };
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', up);
    document.addEventListener('pointercancel', up);
  };

  const startBoundsDrag = (e, handle) => {
    const start = { ...bounds };
    startCanvasDrag(e, (dx, dy) => {
      let { x, y, w, h } = start;
      if (handle === 'move') { x += dx; y += dy; }
      if (handle.includes('w')) { x += dx; w = Math.max(GRID, w - dx); }
      if (handle.includes('e')) { w = Math.max(GRID, w + dx); }
      if (handle.includes('n')) { y += dy; h = Math.max(GRID, h - dy); }
      if (handle.includes('s')) { h = Math.max(GRID, h + dy); }
      const snap1 = (v) => Math.round(v / GRID) * GRID;
      writeBounds({ x: snap1(x), y: snap1(y), w: Math.max(GRID, snap1(w)), h: Math.max(GRID, snap1(h)) });
    });
  };

  const startCanvasSizeDrag = (e, handle) => {
    const startW = compW;
    const startH = compH;
    startCanvasDrag(e, (dx, dy) => {
      let w = startW;
      let h = startH;
      if (handle.includes('e')) w = Math.max(GRID, Math.round((startW + dx) / GRID) * GRID);
      if (handle.includes('s')) h = Math.max(GRID, Math.round((startH + dy) / GRID) * GRID);
      setCanvasSize(w, h, bounds);
    });
  };

  const startCanvasPinDrag = (e, idx) => {
    const startPin = pins[idx];
    if (!startPin) return;
    startCanvasDrag(e, (dx, dy) => {
      updatePin(idx, {
        x: Math.max(0, Math.min(compW, Math.round(startPin.x + dx))),
        y: Math.max(0, Math.min(compH, Math.round(startPin.y + dy))),
      });
    });
  };

  const clientToLocal = (clientX, clientY) => {
    const rect = overlayRootRef.current?.getBoundingClientRect();
    if (!rect) return null;
    const sc = domScaleRef.current || 1;
    let dx = (clientX - (rect.left + rect.width / 2)) / sc;
    let dy = (clientY - (rect.top + rect.height / 2)) / sc;
    [dx, dy] = rotateDelta(dx, dy);
    return {
      x: Math.max(0, Math.min(compW, Math.round(compW / 2 + dx))),
      y: Math.max(0, Math.min(compH, Math.round(compH / 2 + dy))),
    };
  };

  const selectCanvasTool = (tool) => {
    setCanvasTool(tool);
    if (tool === 'bounds') { setResizeMode('bounds'); setPlacing(false); setRetakeIdx(null); }
    if (tool === 'canvas') { setResizeMode('canvas'); setPlacing(false); setRetakeIdx(null); }
    if (tool === 'pins') { setPlacing(true); setTab('pins'); }
  };

  // ── Run Checks (mirrors old editor Step 7) ────────────────────────────────
  const runChecks = useCallback(async () => {
    setChecking(true);
    setChecks(null);
    const issues = [];
    const notes = [];
    try {
      const Babel = await getBabel();
      let transpiledLogic = '';
      try {
        transpiledLogic = Babel.transform(collected?.logicStr || '', {
          filename: 'logic.ts',
          presets: ['typescript', 'env'],
        }).code || '';
        notes.push('logic.ts syntax: OK');
      } catch (err) {
        issues.push(`logic.ts syntax error: ${err.message}`);
      }
      let transpiledValidation = '';
      try {
        transpiledValidation = Babel.transform(collected?.validationStr || 'export const validation = [];', {
          filename: 'validation.ts',
          presets: ['typescript', 'env'],
        }).code || '';
        notes.push('validation.ts syntax: OK');
      } catch (err) {
        issues.push(`validation.ts syntax error: ${err.message}`);
      }

      if (!issues.length) {
        try {
          assertSafeDynamicModule(transpiledLogic, 'logic.ts');
          const logicExports = {};
          const moduleObj = { exports: logicExports };
          class MockBaseComponent {
            constructor(id, manifest) {
              this.id = id;
              this.type = manifest?.type || 'mock-component';
              this.manifest = manifest || {};
              this.attrs = manifest?.attrs || {};
              this.state = {};
              this.stateChanged = false;
              this.pins = {};
              (manifest?.pins || []).forEach((pin) => {
                this.pins[pin.id] = { voltage: 0, mode: 'INPUT' };
              });
            }
            init() {}
            reset() {
              Object.values(this.pins).forEach((p) => { p.voltage = 0; });
              this.stateChanged = false;
            }
            destroy() {}
            capabilities() {
              return Array.isArray(this.manifest?.capabilities) ? [...this.manifest.capabilities] : [];
            }
            setPinVoltage(pinId, voltage) {
              if (!this.pins[pinId]) this.pins[pinId] = { voltage: 0, mode: 'INPUT' };
              this.pins[pinId].voltage = Number(voltage) || 0;
            }
            getPinVoltage(pinId) {
              return Number(this.pins[pinId]?.voltage || 0);
            }
            setPin(pinId, volts) {
              this.setPinVoltage(pinId, volts);
            }
            getPin(pinId) {
              return this.getPinVoltage(pinId);
            }
            setState(nextState) {
              this.state = { ...(this.state || {}), ...(nextState || {}) };
              this.stateChanged = true;
            }
            getSyncState() {
              return this.state;
            }
          }
          const evalLogic = new Function('exports', 'module', 'require', transpiledLogic);
          evalLogic(logicExports, moduleObj, (mod) => {
            if (String(mod || '').toLowerCase().includes('basecomponent')) {
              return { BaseComponent: MockBaseComponent };
            }
            return {};
          });
          const merged = { ...logicExports, ...(moduleObj.exports || {}) };
          const entries = Object.entries(merged).filter(([, v]) => typeof v === 'function');
          const preferred = entries.find(([name]) => /logic$/i.test(name)) || entries[0];
          if (!preferred) {
            issues.push('logic.ts check failed: no exported Logic class/function found.');
          } else {
            const pinManifest = pins.map((p) => ({ id: p.id }));
            const inst = new preferred[1]('__logic_probe__', {
              type: manifestObj?.type || folderType || 'component',
              pins: pinManifest,
            });
            if (typeof inst.reset === 'function') inst.reset();
            if (typeof inst.update === 'function') inst.update(0, [], []);
            if (typeof inst.onPinStateChange === 'function') {
              inst.onPinStateChange(pins[0]?.id || 'P1', true, 1);
            }
            if (typeof inst.onEvent === 'function') inst.onEvent({ type: 'check' });
            if (typeof inst.getSyncState !== 'function') {
              issues.push('logic.ts check failed: getSyncState() is missing.');
            } else {
              inst.getSyncState();
            }
            notes.push(`logic.ts runtime smoke: OK (${preferred[0]})`);
          }
        } catch (err) {
          issues.push(`logic.ts runtime error: ${err.message}`);
        }

        try {
          assertSafeDynamicModule(transpiledValidation, 'validation.ts');
          const validationExports = {};
          const validationModule = { exports: validationExports };
          const evalValidation = new Function('exports', 'module', transpiledValidation);
          evalValidation(validationExports, validationModule);
          const mergedValidation = { ...validationExports, ...(validationModule.exports || {}) };
          const validation = mergedValidation.validation;
          if (!(Array.isArray(validation) || typeof validation === 'function')) {
            issues.push('validation.ts check failed: export const validation must be an array or function.');
          } else {
            notes.push('validation.ts export check: OK');
          }
        } catch (err) {
          issues.push(`validation.ts runtime error: ${err.message}`);
        }
      }
    } catch (err) {
      issues.push(`Run Checks failed: ${err.message}`);
    }
    setChecking(false);
    setChecks({ ok: issues.length === 0, issues, notes });
  }, [collected, pins, manifestObj, folderType]);

  // ── Footer actions ─────────────────────────────────────────────────────────
  const guardFiles = () => {
    if (missing.length) {
      setActionMsg({ kind: 'error', text: `Missing required files: ${missing.join(', ')}` });
      return false;
    }
    if (manifestErr) {
      setActionMsg({ kind: 'error', text: manifestErr });
      return false;
    }
    return true;
  };

  const handleApply = async () => {
    if (!guardFiles() || !onApplyComponent) return;
    setBusyAction('apply');
    setActionMsg(null);
    try {
      const result = await onApplyComponent(folderType);
      if (result?.ok) {
        setActionMsg({
          kind: result.warning ? 'warn' : 'ok',
          text: result.warning || `Applied: ${result.manifest?.label || result.manifest?.type} is registered and on the canvas.`,
        });
      } else {
        setActionMsg({ kind: 'error', text: result?.message || 'Apply failed.' });
      }
    } catch (e) {
      setActionMsg({ kind: 'error', text: `Apply failed: ${e.message}` });
    } finally {
      setBusyAction(null);
    }
  };

  const handleExport = async () => {
    if (!guardFiles()) return;
    setBusyAction('export');
    setActionMsg(null);
    try {
      const { fileName } = await exportComponentFolderZip(collected);
      setActionMsg({ kind: 'ok', text: `Exported ${fileName}` });
      appendConsoleEntry?.('info', `Component Creator: exported ${fileName}`, 'creator');
    } catch (e) {
      setActionMsg({ kind: 'error', text: `Export failed: ${e.message}` });
    } finally {
      setBusyAction(null);
    }
  };

  const handlePublish = async () => {
    if (!guardFiles()) return;
    setBusyAction('publish');
    setActionMsg(null);
    try {
      const { submitted, offlineQueued } = await submitCollectedComponent(collected);
      let text = submitted
        ? `Submitted ${manifestObj?.type} to admin.`
        : `Offline: ${manifestObj?.type} queued for submission when back online.`;
      if (onApplyComponent) {
        const result = await onApplyComponent(folderType, { skipSwapConfirm: true });
        if (result?.ok) text += ` Registered locally${result.warning ? ` (${result.warning})` : ''}.`;
        else text += ` Local register failed: ${result?.message || 'unknown error'}`;
      }
      setActionMsg({ kind: submitted ? 'ok' : 'warn', text });
      appendConsoleEntry?.('info', `Component Creator: ${text}`, 'creator');
    } catch (e) {
      setActionMsg({ kind: 'error', text: `Publish failed: ${e.message}` });
    } finally {
      setBusyAction(null);
    }
  };

  if (!folderType) return null;

  if (hiddenFolder === folderType) {
    return (
      <button
        type="button"
        onClick={() => setHiddenFolder(null)}
        style={{ writingMode: 'vertical-rl', padding: '10px 6px', fontSize: 11, fontWeight: 700, background: 'var(--bg2)', color: 'var(--accent)', border: 'none', borderLeft: '1px solid var(--border)', cursor: 'pointer', alignSelf: 'stretch' }}
        title="Show component designer"
      >
        Component Designer
      </button>
    );
  }

  const previewStage = (overlay) => (
    <div
      style={{
        width: '100%',
        height: 300,
        backgroundColor: 'var(--canvas-bg)',
        backgroundImage: 'linear-gradient(var(--border) 1px,transparent 1px),linear-gradient(90deg,var(--border) 1px,transparent 1px)',
        backgroundSize: `${GRID * scale}px ${GRID * scale}px`,
        borderRadius: 10,
        border: `1px solid ${(placing || retakeIdx !== null) ? 'var(--accent)' : 'var(--border)'}`,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        overflow: 'hidden',
        position: 'relative',
        cursor: (placing || retakeIdx !== null) ? 'crosshair' : 'default',
      }}
    >
      <div ref={stageInnerRef} data-testid="component-creator-preview-stage" onClick={handlePreviewClick} style={{ position: 'relative', width: compW * scale, height: compH * scale, flexShrink: 0 }}>
        <UiPreview uiSource={collected?.uiStr || ''} compW={compW} compH={compH} scale={scale} />
        {overlay}
      </div>
    </div>
  );

  const stopOverlay = (e) => e.stopPropagation();
  const counterScale = 1 / (domScale || 1);
  const CANVAS_HANDLES = [
    { id: 'nw', pos: { top: 0, left: 0, cursor: 'nw-resize' } },
    { id: 'n', pos: { top: 0, left: '50%', cursor: 'n-resize' } },
    { id: 'ne', pos: { top: 0, right: 0, cursor: 'ne-resize' } },
    { id: 'e', pos: { top: '50%', right: 0, cursor: 'e-resize' } },
    { id: 'se', pos: { bottom: 0, right: 0, cursor: 'se-resize' } },
    { id: 's', pos: { bottom: 0, left: '50%', cursor: 's-resize' } },
    { id: 'sw', pos: { bottom: 0, left: 0, cursor: 'sw-resize' } },
    { id: 'w', pos: { top: '50%', left: 0, cursor: 'w-resize' } },
  ];
  const canvasEditOverlay =
    canvasEdit && portalTarget && editComp
      ? createPortal(
          <div
            ref={overlayRootRef}
            data-testid="creator-canvas-edit-overlay"
            data-no-canvas-scroll="true"
            onPointerDown={stopOverlay}
            onMouseDown={stopOverlay}
            onWheel={stopOverlay}
            style={{ position: 'absolute', left: 0, top: 0, width: compW, height: compH, zIndex: 40, pointerEvents: 'none' }}
          >
            <div
              style={{
                position: 'absolute', inset: 0, pointerEvents: 'none',
                transform: editRotation ? `rotate(${editRotation}deg)` : undefined,
                transformOrigin: 'center center',
              }}
            >
              {placing && (
                <div
                  data-testid="creator-canvas-addpin-catcher"
                  onClick={(e) => {
                    e.stopPropagation();
                    const local = clientToLocal(e.clientX, e.clientY);
                    if (local) addPinAtModel(local);
                  }}
                  style={{ position: 'absolute', inset: 0, pointerEvents: 'auto', cursor: 'crosshair' }}
                />
              )}
              {canvasTool === 'bounds' && (
                <div
                  data-testid="creator-canvas-bounds-box"
                  style={{
                    position: 'absolute', left: bounds.x, top: bounds.y, width: bounds.w, height: bounds.h,
                    border: '2px solid var(--accent)', background: 'rgba(0,212,255,0.06)', pointerEvents: 'none', boxSizing: 'border-box',
                  }}
                >
                  <div
                    onPointerDown={(e) => startBoundsDrag(e, 'move')}
                    onMouseDown={stopOverlay}
                    style={{ position: 'absolute', inset: 8, cursor: 'move', pointerEvents: 'auto' }}
                  />
                  <div
                    style={{
                      position: 'absolute', top: 2, left: 2,
                      transform: `scale(${counterScale})`, transformOrigin: 'top left',
                      fontSize: 9, fontWeight: 700, color: 'var(--accent)', background: 'var(--bg)', padding: '1px 4px', borderRadius: 3, whiteSpace: 'nowrap',
                    }}
                  >
                    BOUNDS
                  </div>
                  {CANVAS_HANDLES.map((h) => (
                    <div
                      key={h.id}
                      data-testid={`creator-canvas-bounds-handle-${h.id}`}
                      onPointerDown={(e) => startBoundsDrag(e, h.id)}
                      onMouseDown={stopOverlay}
                      style={{
                        position: 'absolute', width: 12, height: 12, background: 'var(--accent)',
                        border: '2px solid rgba(0,0,0,.5)', borderRadius: 2, pointerEvents: 'auto',
                        transform: `translate(-50%, -50%) scale(${counterScale})`, ...h.pos,
                      }}
                    />
                  ))}
                </div>
              )}
              {canvasTool === 'canvas' && (
                <>
                  <div
                    data-testid="creator-canvas-size-box"
                    style={{ position: 'absolute', inset: 0, border: '2px solid #3b82f6', background: 'rgba(59,130,246,0.05)', pointerEvents: 'none', boxSizing: 'border-box' }}
                  />
                  {[
                    { id: 'e', pos: { top: '50%', right: 0, cursor: 'ew-resize' } },
                    { id: 's', pos: { bottom: 0, left: '50%', cursor: 'ns-resize' } },
                    { id: 'se', pos: { bottom: 0, right: 0, cursor: 'se-resize' } },
                  ].map((h) => (
                    <div
                      key={h.id}
                      data-testid={`creator-canvas-size-handle-${h.id}`}
                      onPointerDown={(e) => startCanvasSizeDrag(e, h.id)}
                      onMouseDown={stopOverlay}
                      style={{
                        position: 'absolute', width: 14, height: 14, background: '#3b82f6',
                        border: '2px solid rgba(0,0,0,.5)', borderRadius: 2, pointerEvents: 'auto',
                        transform: `translate(-50%, -50%) scale(${counterScale})`, ...h.pos,
                      }}
                    />
                  ))}
                </>
              )}
              {pins.map((pin, i) => (
                <div
                  key={`${pin.id}-${i}`}
                  data-testid="creator-canvas-pin-dot"
                  data-pin-id={pin.id}
                  title={`${pin.id} (${pin.x}, ${pin.y})`}
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    setSelectedPinIdx(i);
                    setTab('pins');
                    if (!placing) startCanvasPinDrag(e, i);
                  }}
                  onMouseDown={stopOverlay}
                  onClick={(e) => e.stopPropagation()}
                  style={{
                    position: 'absolute', left: pin.x, top: pin.y, width: 14, height: 14,
                    transform: `translate(-50%, -50%) scale(${counterScale})`,
                    borderRadius: '50%', background: pinDotColor(pin, selectedPinIdx === i),
                    border: '2px solid #fff', zIndex: 25, cursor: placing ? 'crosshair' : 'move',
                    pointerEvents: 'auto', boxShadow: '0 1px 4px rgba(0,0,0,.5)',
                  }}
                />
              ))}
            </div>
            <div
              data-testid="creator-canvas-edit-toolbar"
              onPointerDown={stopOverlay}
              onMouseDown={stopOverlay}
              onWheel={stopOverlay}
              style={{
                position: 'absolute', left: 0, top: 0,
                transform: `translateY(calc(-100% - ${8 * counterScale}px)) scale(${counterScale})`,
                transformOrigin: 'bottom left',
                display: 'flex', gap: 4, padding: '4px 6px', alignItems: 'center',
                background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 999,
                pointerEvents: 'auto', zIndex: 50, whiteSpace: 'nowrap', boxShadow: '0 4px 14px rgba(0,0,0,.35)',
              }}
            >
              <button
                type="button"
                data-testid="creator-canvas-tool-addpin"
                aria-pressed={placing}
                onClick={() => { if (placing) { setPlacing(false); } else { selectCanvasTool('pins'); } }}
                style={{ ...btnStyle(placing), padding: '3px 8px', borderRadius: 999 }}
              >
                Add Pin
              </button>
              <button
                type="button"
                data-testid="creator-canvas-tool-bounds"
                aria-pressed={canvasTool === 'bounds'}
                onClick={() => selectCanvasTool('bounds')}
                style={{ ...btnStyle(canvasTool === 'bounds'), padding: '3px 8px', borderRadius: 999 }}
              >
                Bounds
              </button>
              <button
                type="button"
                data-testid="creator-canvas-tool-canvas"
                aria-pressed={canvasTool === 'canvas'}
                onClick={() => selectCanvasTool('canvas')}
                style={{ ...btnStyle(canvasTool === 'canvas'), padding: '3px 8px', borderRadius: 999 }}
              >
                Canvas
              </button>
              <button
                type="button"
                data-testid="creator-canvas-tool-done"
                onClick={() => { setCanvasEdit(false); setPlacing(false); }}
                style={{ ...btnStyle(true), padding: '3px 8px', borderRadius: 999 }}
              >
                Done
              </button>
            </div>
          </div>,
          portalTarget,
        )
      : null;

  const zoomBar = (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: 'var(--text3)' }}>
      <button type="button" style={btnStyle(false)} onClick={() => setZoomOverride(Math.max(0.2, scale - 0.25))}>−</button>
      <span style={{ minWidth: 44, textAlign: 'center' }}>{Math.round(scale * 100)}%</span>
      <button type="button" style={btnStyle(false)} onClick={() => setZoomOverride(Math.min(3, scale + 0.25))}>+</button>
      <button type="button" style={btnStyle(false)} onClick={() => setZoomOverride(null)}>Fit</button>
      <span style={{ marginLeft: 'auto' }}>{compW} × {compH} · BOUNDS {bounds.x},{bounds.y} {bounds.w}×{bounds.h}</span>
    </div>
  );

  return (
    <div
      ref={panelRef}
      data-testid="component-creator-panel"
      style={{ position: 'relative', width: panelWidth, flexShrink: 1, minWidth: CREATOR_PANEL_MIN_WIDTH, maxWidth: '100%', display: 'flex', flexDirection: 'column', minHeight: 0, background: 'var(--bg2)', borderLeft: '1px solid var(--border)' }}
    >
      <div
        data-testid="component-creator-panel-resize-handle"
        aria-label="Resize Component Designer panel"
        title="Drag to resize (double-click to reset)"
        onPointerDown={startPanelWidthResize}
        onDoubleClick={() => { setPanelWidth(CREATOR_PANEL_DEFAULT_WIDTH); persistPanelWidth(CREATOR_PANEL_DEFAULT_WIDTH); }}
        style={{
          position: 'absolute', left: -5, top: 0, bottom: 0, width: 10, zIndex: 20,
          cursor: 'col-resize', touchAction: 'none', display: 'flex', justifyContent: 'center',
        }}
      >
        <div style={{ width: 3, background: 'var(--border)', opacity: 0.7 }} />
      </div>
      <div style={{ padding: '10px 12px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', gap: 8 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 12, fontWeight: 800, color: 'var(--accent)', textTransform: 'uppercase', letterSpacing: 0.8 }}>
            Component Designer
          </div>
          <div style={{ fontSize: 11, color: 'var(--text3)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {folderType} · {manifestObj?.label || '…'}
            {manifestObj?.logicKind === 'wasm' ? ' · WASM logic' : ''}
          </div>
        </div>
        <button
          type="button"
          data-testid="creator-edit-on-canvas"
          aria-pressed={canvasEdit}
          disabled={!onPlaceCreatorComponent && boundInstances.length === 0}
          title={
            !onPlaceCreatorComponent && boundInstances.length === 0
              ? 'Place this component on the canvas first, then edit it there'
              : canvasEdit
                ? 'Exit canvas editing (or press ESC)'
                : 'Edit bounds/pins directly on the placed canvas instance'
          }
          onClick={() => {
            if (canvasEdit) { setCanvasEdit(false); setPlacing(false); }
            else { setCanvasEdit(true); }
          }}
          style={{ ...btnStyle(canvasEdit), padding: '4px 8px' }}
        >
          Edit on canvas
        </button>
        <button
          type="button"
          data-testid="creator-api-help-btn"
          aria-label="Component API Reference"
          aria-expanded={showApiHelp}
          title="Unified Component API v1 Reference"
          onClick={() => setShowApiHelp((v) => !v)}
          style={{ ...btnStyle(showApiHelp), padding: '4px 8px', fontWeight: 800 }}
        >
          ?
        </button>
        <button type="button" onClick={() => setHiddenFolder(folderType)} style={{ ...btnStyle(false), padding: '4px 8px' }} title="Hide designer">✕</button>
      </div>

      {showApiHelp && (
        <div
          data-testid="creator-api-help-modal"
          role="dialog"
          aria-label="Unified Component API v1 Reference"
          style={{
            position: 'absolute', inset: 12, zIndex: 40,
            background: 'var(--bg2)', border: '1px solid var(--accent)', borderRadius: 10,
            boxShadow: '0 12px 32px rgba(0,0,0,0.45)',
            display: 'flex', flexDirection: 'column', minHeight: 0, overflow: 'hidden',
          }}
        >
          <div style={{ padding: '10px 12px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <div style={{ fontSize: 12, fontWeight: 800, color: 'var(--accent)', textTransform: 'uppercase', letterSpacing: 0.6 }}>
              Unified Component API v1 Reference
            </div>
            <button
              type="button"
              data-testid="creator-api-help-close"
              onClick={() => setShowApiHelp(false)}
              style={{ ...btnStyle(false), padding: '3px 8px' }}
            >
              Close
            </button>
          </div>
          <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 12, fontSize: 11, lineHeight: 1.5, color: 'var(--text2)', display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div>
              <div style={{ fontWeight: 700, color: 'var(--text)', marginBottom: 2 }}>1. IComponent (BaseComponent)</div>
              <div><code>init(ctx)</code>, <code>update(ctx: StepContext | number)</code>, <code>reset()</code>, <code>destroy()</code>, <code>getPin(pinId)</code>, <code>setPin(pinId, volts)</code>, <code>capabilities()</code></div>
            </div>
            <div>
              <div style={{ fontWeight: 700, color: 'var(--text)', marginBottom: 2 }}>2. ProtocolHandler</div>
              <div><code>protocol</code>, <code>attach(comp)</code>, <code>onTransfer(req)</code>, <code>onSelect?(selected)</code></div>
              <div>Supported protocols: <code>'can'</code>, <code>'i2c'</code>, <code>'spi'</code>, <code>'uart'</code>, <code>'1wire'</code>, <code>'pwm'</code>, <code>'i2s'</code>, <code>'neopixel'</code>, <code>'sd'</code>, <code>'gpio'</code></div>
            </div>
            <div>
              <div style={{ fontWeight: 700, color: 'var(--text)', marginBottom: 2 }}>3. StimulusTarget &amp; stimuli[]</div>
              <div><code>onEnvironmentChanged(env: Record&lt;string, number | boolean | string&gt;)</code></div>
              <div><code>manifest.stimuli[]</code> (<code>StimulusDescriptor</code>): <code>{'{ id, key, kind: "number"|"boolean"|"enum"|"string", min?, max?, default?, options? }'}</code></div>
            </div>
            <div>
              <div style={{ fontWeight: 700, color: 'var(--text)', marginBottom: 2 }}>4. Extensions</div>
              <div>• <strong>AnalogDevice</strong>: <code>stamp(solver)</code>, <code>onParamsChanged(params)</code> (nodes: <code>{'${id}:${pin}'}</code>, battery: <code>{'${id}:__src'}</code>)</div>
              <div>• <strong>PhysicsDevice</strong>: <code>step(dtUs, electrical)</code>, <code>torqueInfo()</code></div>
              <div>• <strong>HostProvider</strong>: <code>ctx.hosts</code> (<code>camera</code>, <code>network</code>, <code>location</code>, <code>audio</code>, <code>usb</code>, <code>files</code>)</div>
              <div>• <strong>AudioSink</strong>: <code>push(samples: Int16Array, rateHz)</code>, <code>setGain(v)</code></div>
              <div>• <strong>FaultModel</strong>: <code>injectFault(fault)</code>, <code>clearFault()</code></div>
            </div>
            <div>
              <div style={{ fontWeight: 700, color: 'var(--text)', marginBottom: 2 }}>5. ManifestV1 Schema</div>
              <div><code>type</code>, <code>apiVersion: 1</code>, <code>capabilities[]</code>, <code>handlers</code>, <code>domain</code>, <code>pins[]</code>, <code>stimuli[]</code>, <code>libraries[]</code>, <code>ui</code>, <code>wasm</code>, <code>telemetry</code></div>
            </div>
          </div>
        </div>
      )}

      <div style={{ display: 'flex', gap: 4, padding: '8px 12px 0' }} role="tablist" aria-label="Component designer tabs">
        {[['visual', 'Visual'], ['bounds', 'Bounds'], ['pins', 'Pins'], ['controls', 'Controls'], ['docs', 'Docs']].map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
            style={{
              flex: 1,
              padding: '6px 4px',
              borderRadius: 7,
              fontSize: 11,
              fontWeight: 700,
              cursor: 'pointer',
              border: `1px solid ${tab === id ? 'var(--accent)' : 'var(--border)'}`,
              background: tab === id ? 'var(--accent)' : 'var(--bg)',
              color: tab === id ? '#000' : 'var(--text2)',
            }}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="panel-scroll" style={{ flex: 1, overflowY: 'auto', padding: 12, display: 'flex', flexDirection: 'column', gap: 12, minHeight: 0 }}>
        {manifestErr && (
          <div style={{ padding: '8px 10px', borderRadius: 8, fontSize: 12, background: 'rgba(239,68,68,0.08)', color: '#ef4444' }}>{manifestErr}</div>
        )}
        {missing.length > 0 && (
          <div style={{ padding: '8px 10px', borderRadius: 8, fontSize: 12, background: 'rgba(245,158,11,0.1)', color: '#f59e0b' }}>
            Missing files: {missing.join(', ')}
          </div>
        )}

        {tab === 'visual' && (
          <>
            {previewStage(null)}
            {zoomBar}
            <div style={{ fontSize: 12, color: 'var(--text2)', lineHeight: 1.5 }}>
              Live preview of the current <code>ui.tsx</code> (debounced). SVG-mode files from the
              classic Component Editor and plain React components both render here.
              Edit <code>ui.tsx</code> in the editor, then use Bounds/Pins to shape it.
            </div>
          </>
        )}

        {tab === 'bounds' && (
          <>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <div>
                <label style={labelStyle}>Canvas width</label>
                <input type="number" style={inputStyle} value={compW} onChange={(e) => setCanvasSize(Number(e.target.value), compH)} />
              </div>
              <div>
                <label style={labelStyle}>Canvas height</label>
                <input type="number" style={inputStyle} value={compH} onChange={(e) => setCanvasSize(compW, Number(e.target.value))} />
              </div>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8 }}>
              {['x', 'y', 'w', 'h'].map((k) => (
                <div key={k}>
                  <label style={labelStyle}>Bounds {k}</label>
                  <input
                    type="number"
                    style={inputStyle}
                    value={bounds[k]}
                    onChange={(e) => writeBounds({ ...bounds, [k]: Number(e.target.value) })}
                  />
                </div>
              ))}
            </div>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <span style={{ fontSize: 11, color: 'var(--text3)', fontWeight: 700 }}>Drag to edit:</span>
              <button type="button" style={btnStyle(resizeMode === 'bounds')} onClick={() => setResizeMode('bounds')}>BOUNDS</button>
              <button type="button" style={btnStyle(resizeMode === 'canvas')} onClick={() => setResizeMode('canvas')}>Canvas</button>
              <span style={{ fontSize: 10, color: 'var(--text3)' }}>snaps to {GRID}px grid</span>
            </div>
            {previewStage(
              resizeMode === 'bounds' ? (
                <DragResizeBox bx={bounds.x} by={bounds.y} bw={bounds.w} bh={bounds.h} scale={scale} color="var(--accent)" label="BOUNDS" snap={GRID} onChange={(v) => writeBounds(v)} />
              ) : (
                <>
                  <div style={{ position: 'absolute', pointerEvents: 'none', left: bounds.x * scale, top: bounds.y * scale, width: bounds.w * scale, height: bounds.h * scale, border: '2px solid var(--accent)', background: 'rgba(0,212,255,0.05)', borderRadius: 2 }} />
                  <DragResizeBox bx={0} by={0} bw={compW} bh={compH} scale={scale} color="#3b82f6" label={`${compW}×${compH}`} noMove onlyEdges snap={GRID} onChange={(v) => setCanvasSize(v.w, v.h, bounds)} />
                </>
              ),
            )}
            {zoomBar}
            <div style={{ fontSize: 11, color: 'var(--text3)', fontFamily: 'JetBrains Mono, monospace' }}>
              export const BOUNDS = &#123; x:{bounds.x}, y:{bounds.y}, w:{bounds.w}, h:{bounds.h} &#125;;
            </div>
          </>
        )}

        {tab === 'pins' && (
          <>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text)' }}>
                Pins ({pins.length})
                <span style={{ marginLeft: 8, fontSize: 11, color: 'var(--text3)', fontWeight: 500 }}>
                  {retakeIdx !== null ? `Retake: click preview to reposition ${pins[retakeIdx]?.id || 'pin'}` : placing ? 'Click preview to place' : 'Drag pins or use the table'}
                </span>
              </div>
              <button
                type="button"
                style={btnStyle(!(placing || retakeIdx !== null))}
                onClick={() => {
                  const next = !(placing || retakeIdx !== null);
                  setRetakeIdx(null);
                  setPlacing(next);
                }}
              >
                {(placing || retakeIdx !== null) ? 'Cancel' : 'Add Pin'}
              </button>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1.4fr', gap: 8 }}>
              <div>
                <label style={labelStyle}>New pin ID</label>
                <input style={inputStyle} placeholder={`P${pins.length + 1}`} value={newPinId} onChange={(e) => setNewPinId(e.target.value)} />
              </div>
              <div>
                <label style={labelStyle}>Type</label>
                <select style={inputStyle} value={newPinType} onChange={(e) => setNewPinType(e.target.value)}>
                  {PIN_TYPES.map((t) => <option key={t}>{t}</option>)}
                </select>
              </div>
              <div>
                <label style={labelStyle}>Description</label>
                <input style={inputStyle} placeholder="Optional" value={newPinDesc} onChange={(e) => setNewPinDesc(e.target.value)} />
              </div>
            </div>
            {previewStage(
              pins.map((p, i) => (
                <div
                  key={`${p.id}-${i}`}
                  onPointerDown={(e) => startPinDrag(e, i)}
                  onClick={(e) => { e.stopPropagation(); setSelectedPinIdx(i); }}
                  title={`${p.id} (${p.x}, ${p.y})`}
                  style={{
                    position: 'absolute',
                    left: p.x * scale,
                    top: p.y * scale,
                    width: 12,
                    height: 12,
                    marginLeft: -6,
                    marginTop: -6,
                    borderRadius: '50%',
                    background: pinDotColor(p, selectedPinIdx === i),
                    border: '2px solid #fff',
                    zIndex: 20,
                    cursor: 'move',
                    boxShadow: '0 1px 4px rgba(0,0,0,.5)',
                  }}
                />
              )),
            )}
            {zoomBar}
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
              <thead>
                <tr style={{ textAlign: 'left', color: 'var(--text3)', textTransform: 'uppercase', fontSize: 10 }}>
                  <th style={{ padding: '4px 6px' }}>ID</th>
                  <th style={{ padding: '4px 6px' }}>Type</th>
                  <th style={{ padding: '4px 6px' }}>Dir</th>
                  <th style={{ padding: '4px 6px' }}>X</th>
                  <th style={{ padding: '4px 6px' }}>Y</th>
                  <th style={{ padding: '4px 6px' }}>Description</th>
                  <th style={{ padding: '4px 6px' }} />
                </tr>
              </thead>
              <tbody>
                {pins.length === 0 ? (
                  <tr><td colSpan={7} style={{ padding: 12, textAlign: 'center', color: 'var(--text3)' }}>No pins yet — click “Add Pin”, then click the preview.</td></tr>
                ) : pins.map((p, i) => (
                  <tr key={`${p.id}-${i}`} style={{ borderTop: '1px solid var(--border)', background: selectedPinIdx === i ? 'rgba(0,212,255,0.06)' : 'transparent' }}>
                    <td style={{ padding: '4px 6px' }}><input style={inputStyle} value={p.id} onChange={(e) => updatePin(i, { id: e.target.value })} /></td>
                    <td style={{ padding: '4px 6px' }}>
                      <select style={inputStyle} value={p.type || 'digital'} onChange={(e) => updatePin(i, { type: e.target.value })}>
                        {PIN_TYPES.map((t) => <option key={t}>{t}</option>)}
                      </select>
                    </td>
                    <td style={{ padding: '4px 6px' }}>
                      <select style={inputStyle} value={p.direction || (p.type === 'power' ? 'inout' : 'input')} onChange={(e) => updatePin(i, { direction: e.target.value })}>
                        <option value="input">input</option>
                        <option value="output">output</option>
                        <option value="inout">inout</option>
                      </select>
                    </td>
                    <td style={{ padding: '4px 6px', width: 62 }}><input type="number" style={inputStyle} value={p.x} onChange={(e) => updatePin(i, { x: Number(e.target.value) })} /></td>
                    <td style={{ padding: '4px 6px', width: 62 }}><input type="number" style={inputStyle} value={p.y} onChange={(e) => updatePin(i, { y: Number(e.target.value) })} /></td>
                    <td style={{ padding: '4px 6px' }}><input style={inputStyle} value={p.description || ''} placeholder="—" onChange={(e) => updatePin(i, { description: e.target.value })} /></td>
                    <td style={{ padding: '4px 6px', whiteSpace: 'nowrap' }}>
                      <button type="button" title="Move up" style={{ ...btnStyle(false), padding: '4px 6px', marginRight: 4, opacity: i === 0 ? 0.35 : 1 }} disabled={i === 0} onClick={() => movePin(i, -1)}>↑</button>
                      <button type="button" title="Move down" style={{ ...btnStyle(false), padding: '4px 6px', marginRight: 4, opacity: i === pins.length - 1 ? 0.35 : 1 }} disabled={i === pins.length - 1} onClick={() => movePin(i, 1)}>↓</button>
                      <button type="button" style={{ ...btnStyle(false), padding: '4px 7px', marginRight: 4 }} onClick={() => { setRetakeIdx(i); setPlacing(true); setSelectedPinIdx(i); }}>Retake</button>
                      <button
                        type="button"
                        style={{ ...btnStyle(false), padding: '4px 7px', color: 'var(--red)' }}
                        onClick={() => {
                          updateManifest((m) => ({ ...m, pins: m.pins.filter((_, j) => j !== i) }));
                          if (retakeIdx === i) setRetakeIdx(null);
                          setSelectedPinIdx(null);
                        }}
                      >
                        ✕
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}

        {tab === 'controls' && (
          <>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text)' }}>
                Controls ({controls.length})
                <span style={{ marginLeft: 8, fontSize: 11, color: 'var(--text3)', fontWeight: 500 }}>
                  live sliders while running (Wokwi-style) — defaults seed <code>attrs</code>
                </span>
              </div>
              <button type="button" style={btnStyle(true)} onClick={addControl}>Add Control</button>
            </div>
            <div style={{ fontSize: 12, color: 'var(--text2)', lineHeight: 1.5 }}>
              Each control is stored in <code>manifest.json</code> under <code>controls</code> and its
              default under <code>attrs</code>. In <code>ui.tsx</code>, render a slider and report it with
              <code> attrs.onInteract({'{'}type:'input', value{'}'})</code>; handle it in logic via
              <code> onEvent(event)</code>. The sliders below edit the defaults.
            </div>
            {controls.length === 0 ? (
              <div style={{ padding: 12, textAlign: 'center', color: 'var(--text3)', fontSize: 12 }}>
                No controls yet — click Add Control to create one.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {controls.map((c, i) => (
                  <div key={`${c.id}-${i}`} style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <div style={{ display: 'grid', gridTemplateColumns: '1.4fr 1fr', gap: 8 }}>
                      <div>
                        <label style={labelStyle}>Label</label>
                        <input style={inputStyle} value={c.label || ''} onChange={(e) => updateControl(i, { label: e.target.value })} />
                      </div>
                      <div>
                        <label style={labelStyle}>ID (attrs key)</label>
                        <input style={inputStyle} value={c.id} onChange={(e) => updateControl(i, { id: e.target.value })} />
                      </div>
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8 }}>
                      <div>
                        <label style={labelStyle}>Min</label>
                        <input type="number" style={inputStyle} value={c.min ?? 0} onChange={(e) => updateControl(i, { min: Number(e.target.value) })} />
                      </div>
                      <div>
                        <label style={labelStyle}>Max</label>
                        <input type="number" style={inputStyle} value={c.max ?? 100} onChange={(e) => updateControl(i, { max: Number(e.target.value) })} />
                      </div>
                      <div>
                        <label style={labelStyle}>Step</label>
                        <input type="number" style={inputStyle} value={c.step ?? 1} onChange={(e) => updateControl(i, { step: Number(e.target.value) })} />
                      </div>
                      <div>
                        <label style={labelStyle}>Default</label>
                        <input type="number" style={inputStyle} value={c.default ?? 0} onChange={(e) => updateControl(i, { default: Number(e.target.value) })} />
                      </div>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{ fontSize: 11, color: 'var(--text3)', minWidth: 90 }}>{c.label || c.id}</span>
                      <input
                        type="range"
                        min={c.min ?? 0}
                        max={c.max ?? 100}
                        step={c.step ?? 1}
                        value={c.default ?? 0}
                        onChange={(e) => updateControl(i, { default: Number(e.target.value) })}
                        style={{ flex: 1 }}
                      />
                      <span style={{ fontSize: 11, fontFamily: 'JetBrains Mono, monospace', color: 'var(--text2)', minWidth: 44, textAlign: 'right' }}>{c.default ?? 0}</span>
                      <button
                        type="button"
                        style={{ ...btnStyle(false), padding: '4px 7px', color: 'var(--red)' }}
                        onClick={() => deleteControl(i)}
                      >
                        ✕
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </>
        )}

        {tab === 'docs' && (
          collected?.docHtml ? (
            <iframe
              title={`${manifestObj?.label || folderType} documentation`}
              sandbox=""
              srcDoc={collected.docHtml}
              style={{ width: '100%', height: 480, border: '1px solid var(--border)', borderRadius: 10, background: '#fff' }}
            />
          ) : (
            <div style={{ fontSize: 12, color: 'var(--text3)', padding: 16, textAlign: 'center' }}>
              No doc/index.html in this folder yet — add one and it will render here.
            </div>
          )
        )}
      </div>

      <div style={{ borderTop: '1px solid var(--border)', padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <button type="button" style={btnStyle(false)} disabled={checking} onClick={runChecks}>
            {checking ? 'Checking…' : 'Run Checks'}
          </button>
          <button type="button" style={btnStyle(true)} disabled={busyAction === 'apply'} onClick={handleApply}>
            {busyAction === 'apply' ? 'Applying…' : 'Apply / Test'}
          </button>
          <button type="button" style={btnStyle(false)} disabled={busyAction === 'export'} onClick={handleExport}>
            Export ZIP
          </button>
          <button type="button" style={btnStyle(false)} disabled={busyAction === 'publish'} onClick={handlePublish}>
            {busyAction === 'publish' ? 'Publishing…' : 'Publish / Submit'}
          </button>
        </div>
        {checks && (
          <div style={{ fontSize: 11, display: 'flex', flexDirection: 'column', gap: 3 }}>
            <div style={{ fontWeight: 800, color: checks.ok ? '#22c55e' : '#ef4444' }}>
              {checks.ok ? '✓ Logic checks passed' : `✗ ${checks.issues.length} issue(s)`}
            </div>
            {checks.notes.map((n, i) => (
              <div key={`n-${i}`} style={{ color: 'var(--text2)' }}>• {n}</div>
            ))}
            {checks.issues.map((n, i) => (
              <div key={`i-${i}`} style={{ color: '#ef4444' }}>• {n}</div>
            ))}
          </div>
        )}
        {actionMsg && (
          <div
            style={{
              fontSize: 12,
              padding: '8px 10px',
              borderRadius: 8,
              background: actionMsg.kind === 'ok' ? 'rgba(34,197,94,0.1)' : actionMsg.kind === 'warn' ? 'rgba(245,158,11,0.12)' : 'rgba(239,68,68,0.1)',
              color: actionMsg.kind === 'ok' ? '#22c55e' : actionMsg.kind === 'warn' ? '#f59e0b' : '#ef4444',
            }}
          >
            {actionMsg.text}
          </div>
        )}
      </div>
      {canvasEditOverlay}
    </div>
  );
}
