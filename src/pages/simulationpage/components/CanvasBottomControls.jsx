import React from 'react';
import { SimulationConsolePanel, TerminalIcon, piConsoleFamily } from '../SimulationConsole';

/**
 * Zoom affordance: just the percentage in the bar; tapping it opens a
 * small popover with a slider (plus − / ＋ / Fit / 100% presets).
 * Double-click still centers without resetting (legacy behavior).
 */
function ZoomControl({ canvasZoom, canvasZoomRef, applyZoomAtCenter, handleZoomTextClick, fitToView }) {
  const [open, setOpen] = React.useState(false);
  const pct = Math.round(canvasZoom * 100);
  const setZoom = (value) => {
    const clamped = Math.min(3, Math.max(0.25, value));
    applyZoomAtCenter(parseFloat(clamped.toFixed(2)));
  };
  return (
    <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
      <button
        type="button"
        aria-label={`Zoom ${pct} percent. Activate for zoom controls`}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        onDoubleClick={(e) => { e.stopPropagation(); handleZoomTextClick?.(e); }}
        style={{ background: open ? 'var(--card)' : 'none', border: open ? '1px solid var(--accent)' : 'none', color: 'var(--text2)', cursor: 'pointer', fontSize: 12, padding: '6px 8px', borderRadius: 8, minWidth: 52, minHeight: 36, fontFamily: 'JetBrains Mono, monospace' }}
        title="Zoom controls (double-click to center)"
      >
        {pct}%
      </button>
      {open && (
        <div
          className="zoom-popover"
          onMouseLeave={() => setOpen(false)}
          style={{
            position: 'absolute', bottom: 'calc(100% + 10px)', right: 0, zIndex: 10000,
            width: 230, padding: '10px 12px', borderRadius: 12,
            background: 'var(--bg2)', border: '1px solid var(--border)', boxShadow: 'var(--shadow)',
            display: 'flex', flexDirection: 'column', gap: 10,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button type="button" aria-label="Zoom out" onClick={() => setZoom(canvasZoomRef.current - 0.25)} style={{ width: 36, height: 36, flexShrink: 0, borderRadius: 8, border: '1px solid var(--border)', background: 'var(--card)', color: 'var(--text)', cursor: 'pointer', fontSize: 18, lineHeight: 1 }}>−</button>
            <input
              type="range"
              aria-label="Zoom level"
              min="25"
              max="300"
              step="1"
              value={pct}
              onChange={(e) => setZoom(Number(e.target.value) / 100)}
              style={{ flex: 1, accentColor: 'var(--accent)', minHeight: 36 }}
            />
            <button type="button" aria-label="Zoom in" onClick={() => setZoom(canvasZoomRef.current + 0.25)} style={{ width: 36, height: 36, flexShrink: 0, borderRadius: 8, border: '1px solid var(--border)', background: 'var(--card)', color: 'var(--text)', cursor: 'pointer', fontSize: 18, lineHeight: 1 }}>+</button>
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <button type="button" onClick={() => { fitToView?.('fit'); setOpen(false); }} style={{ flex: 1, minHeight: 40, borderRadius: 8, border: '1px solid var(--border)', background: 'var(--card)', color: 'var(--text)', cursor: 'pointer', fontSize: 12, fontWeight: 600 }}>Fit</button>
            <button type="button" onClick={() => { setZoom(1); setOpen(false); }} style={{ flex: 1, minHeight: 40, borderRadius: 8, border: '1px solid var(--border)', background: 'var(--card)', color: 'var(--text)', cursor: 'pointer', fontSize: 12, fontWeight: 600 }}>100%</button>
          </div>
        </div>
      )}
    </div>
  );
}

function CanvasBottomControlsBase({
  validationToast,
  setValidationToast,
  isConsoleOpen,
  setIsConsoleOpen,
  consoleHeight,
  consoleEntries,
  protocolLogs,
  setProtocolLogs,
  components,
  serialHistory = [],
  sendSerialInput,
  componentTelemetryEnabled,
  setComponentTelemetryEnabled,
  telemetryMode,
  setTelemetryMode,
  telemetrySampleInterval,
  setTelemetrySampleInterval,
  selectedTelemetryComponentIds,
  setSelectedTelemetryComponentIds,
  onOpenTelemetryModal,
  onMouseDownConsoleResize,
  clearConsoleEntries,
  clearSerialMonitor,
  downloadConsoleLog,
  showCanvasMenu,
  setShowCanvasMenu,
  theme,
  history,
  isRunning,
  showInspector,
  showGrid,
  isCanvasLocked,
  isFullscreen,
  wirepointsEnabled,
  showComponentDesc,
  showConnectionsPanel,
  blocklyDisabled,
  fitToView,
  undo,
  redo,
  toggleFullscreen,
  setWirepointsEnabled,
  setWiresAlwaysOnTop,
  wiresAlwaysOnTop,
  saveHistory,
  setComponents,
  setWires,
  setProjectFiles,
  setCode,
  setSelected,
  chrome,
  applyZoomAtCenter,
  canvasZoomRef,
  canvasZoom,
  handleZoomTextClick,
}) {
  // Pi boards get their own guest-terminal tab in the console panel; other
  // boards keep the existing Serial monitor untouched.
  const piConsoleBoards = React.useMemo(() => (components || [])
    .map((c) => ({ id: String(c.id), family: piConsoleFamily(c.type) }))
    .filter((b) => b.family), [components]);

  React.useEffect(() => {
    if (!setIsConsoleOpen) return;
    const handleOpen = () => setIsConsoleOpen(true);
    const handleClose = () => setIsConsoleOpen(false);
    const handleClear = () => {
      if (clearConsoleEntries) clearConsoleEntries('console');
    };
    window.addEventListener('open-simulation-console', handleOpen);
    window.addEventListener('close-simulation-console', handleClose);
    window.addEventListener('clear-simulation-console', handleClear);
    return () => {
      window.removeEventListener('open-simulation-console', handleOpen);
      window.removeEventListener('close-simulation-console', handleClose);
      window.removeEventListener('clear-simulation-console', handleClear);
    };
  }, [setIsConsoleOpen, clearConsoleEntries]);

  return (
    <>
      <div
        data-export-ignore="true"
        style={{ position: 'absolute', bottom: 12, right: 12, zIndex: 100, display: 'flex', alignItems: 'center', gap: 4, background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 10, padding: '4px 6px', boxShadow: '0 4px 16px rgba(0,0,0,0.4)' }}
        onClick={e => e.stopPropagation()}
        onMouseDown={e => e.stopPropagation()}
        onDoubleClick={e => e.stopPropagation()}
      >
        <button
          id="tour-console-btn"
          data-tour-step="console"
          className="zoom-btn"
          onClick={() => setIsConsoleOpen(v => !v)}
          style={{ background: isConsoleOpen ? 'var(--card)' : 'none', border: isConsoleOpen ? '1px solid var(--accent)' : 'none', color: isConsoleOpen ? 'var(--accent)' : 'var(--text)', cursor: 'pointer', lineHeight: 1, padding: '4px 7px', borderRadius: 6, display: 'flex', alignItems: 'center' }}
          title="Toggle Console"
        >
          <TerminalIcon size={14} />
        </button>
        <ZoomControl
          canvasZoom={canvasZoom}
          canvasZoomRef={canvasZoomRef}
          applyZoomAtCenter={applyZoomAtCenter}
          handleZoomTextClick={handleZoomTextClick}
          fitToView={fitToView}
        />
        <div style={{ width: 1, height: 16, background: 'var(--border)', margin: '0 2px' }} />
        <div style={{ position: 'relative' }}>
          <button onClick={() => setShowCanvasMenu(m => !m)} style={{ background: 'none', border: 'none', color: 'var(--text)', cursor: 'pointer', fontSize: 16, padding: '2px 7px', borderRadius: 6 }} title="Canvas Menu">⋮</button>
          {showCanvasMenu && (
            <div className="canvas-menu" onMouseLeave={() => setShowCanvasMenu(false)} style={{ position: 'absolute', bottom: '100%', right: 0, marginBottom: 10, zIndex: 10000, background: theme === 'light' ? 'rgba(248, 250, 252, 0.8)' : 'rgba(13, 21, 37, 0.75)', backdropFilter: 'blur(16px) saturate(1.4)', WebkitBackdropFilter: 'blur(16px) saturate(1.4)', border: theme === 'light' ? '1px solid rgba(203, 213, 225, 0.6)' : '1px solid rgba(30, 45, 71, 0.6)', borderRadius: 12, boxShadow: theme === 'light' ? '0 8px 32px rgba(0, 0, 0, 0.08)' : '0 10px 40px rgba(0,0,0,0.5)', padding: '5px', minWidth: 190, animation: 'canvasMenuIn 0.12s cubic-bezier(0.16, 1, 0.3, 1)', transformOrigin: 'bottom right', fontFamily: "'Space Grotesk', sans-serif", willChange: 'transform, opacity, backdrop-filter', backfaceVisibility: 'hidden', WebkitBackfaceVisibility: 'hidden' }}>
              <button className="canvas-menu-item" onClick={() => { fitToView('fit'); setShowCanvasMenu(false); }}>Fit to Canvas</button>
              <button className={`canvas-menu-item${history.past.length === 0 || isRunning ? ' canvas-menu-item--disabled' : ''}`} onClick={() => { undo(); setShowCanvasMenu(false); }} disabled={history.past.length === 0 || isRunning}>Undo</button>
              <button className={`canvas-menu-item${history.future.length === 0 || isRunning ? ' canvas-menu-item--disabled' : ''}`} onClick={() => { redo(); setShowCanvasMenu(false); }} disabled={history.future.length === 0 || isRunning}>Redo</button>
              <div style={{ borderTop: '1px solid var(--border)', margin: '4px 0' }} />
              <button className="canvas-menu-item" onClick={() => { chrome.setShowInspector(v => !v); setShowCanvasMenu(false); }}>{showInspector ? 'Disable Inspector' : 'Enable Component Inspector'}</button>
              <div style={{ borderTop: '1px solid var(--border)', margin: '4px 0' }} />
              <button className="canvas-menu-item" onClick={() => { chrome.setShowGrid(g => !g); setShowCanvasMenu(false); }}>{showGrid ? 'Hide Grid' : 'Show Grid'}</button>
              <button className="canvas-menu-item" onClick={() => { chrome.setIsCanvasLocked(l => !l); setShowCanvasMenu(false); }}>{isCanvasLocked ? 'Unlock Canvas' : 'Lock Canvas'}</button>
              <button className="canvas-menu-item" onClick={() => { toggleFullscreen(); setShowCanvasMenu(false); }}>{isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}</button>
              <button className="canvas-menu-item" onClick={() => { setWirepointsEnabled(v => !v); setShowCanvasMenu(false); }}>{wirepointsEnabled ? 'Disable Wire Waypoints' : 'Enable Wire Waypoints'}</button>
              <button className="canvas-menu-item" onClick={() => { chrome.setShowComponentDesc(d => !d); setShowCanvasMenu(false); }}>{showComponentDesc ? 'Hide Component Info' : 'Show Component Info'}</button>
              <button className="canvas-menu-item" onClick={() => { setWiresAlwaysOnTop(v => !v); setShowCanvasMenu(false); }}>{wiresAlwaysOnTop ? 'Move Wires to Bottom' : 'Move Wires to Top'}</button>
              <button className="canvas-menu-item" onClick={() => { chrome.setShowConnectionsPanel(p => !p); setShowCanvasMenu(false); }}>{showConnectionsPanel ? 'Hide Connections Panel' : 'Show Connections Panel'}</button>
              <button className="canvas-menu-item" onClick={() => { const next = !blocklyDisabled; chrome.setBlocklyDisabled(next); setShowCanvasMenu(false); }} title={blocklyDisabled ? 'Re-enable block code editor (uses more CPU)' : 'Disable block code editor to improve canvas performance'}>{blocklyDisabled ? 'Enable Block Coding' : 'Disable Block Coding'}</button>
              <div style={{ borderTop: '1px solid var(--border)', margin: '4px 0' }} />
              <button className="canvas-menu-item canvas-menu-item--danger" onClick={() => { if (!isRunning) { saveHistory(); setComponents([]); setWires([]); if (setProjectFiles) setProjectFiles(prev => prev.filter(f => f.id === 'project/diagram.json')); if (setCode) setCode(''); setSelected(null); } setShowCanvasMenu(false); }}>Clear Canvas</button>
            </div>
          )}
        </div>
      </div>

      <SimulationConsolePanel
        isOpen={isConsoleOpen}
        height={consoleHeight}
        entries={consoleEntries}
        protocolLogs={protocolLogs}
        componentTelemetryEnabled={componentTelemetryEnabled}
        setComponentTelemetryEnabled={setComponentTelemetryEnabled}
        telemetryMode={telemetryMode}
        setTelemetryMode={setTelemetryMode}
        telemetrySampleInterval={telemetrySampleInterval}
        setTelemetrySampleInterval={setTelemetrySampleInterval}
        selectedTelemetryComponentIds={selectedTelemetryComponentIds}
        onOpenTelemetryModal={onOpenTelemetryModal}
        onResizeStart={onMouseDownConsoleResize}
        onClose={() => setIsConsoleOpen(false)}
        onClear={(tab) => {
          if (typeof tab === 'string' && tab.startsWith('board:')) {
            // Pi terminal tab: clear guest serial output (own data source).
            clearSerialMonitor?.();
          } else if (tab === 'telemetry') {
            setProtocolLogs([]);
            clearConsoleEntries('telemetry');
          } else {
            clearConsoleEntries('console');
          }
        }}
        onDownload={(tab) => downloadConsoleLog(tab, protocolLogs, telemetryMode, 'json')}
        onDownloadLog={(tab) => downloadConsoleLog(tab, protocolLogs, telemetryMode, 'log')}
        piConsoleBoards={piConsoleBoards}
        serialHistory={serialHistory}
        onSendSerialInput={sendSerialInput}
      />
    </>
  );
}

export const CanvasBottomControls = React.memo(CanvasBottomControlsBase);