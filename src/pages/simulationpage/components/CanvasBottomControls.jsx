import React from 'react';
import { SimulationConsolePanel, TerminalIcon, piConsoleFamily } from '../SimulationConsole';

/**
 * Zoom affordance (restored pre-compact-polish layout): inline
 * zoom-out button, percentage (click = center & reset, double-click =
 * center only), zoom-in button — always visible in the bar.
 */
function ZoomControl({ canvasZoom, canvasZoomRef, applyZoomAtCenter, handleZoomTextClick }) {
  const pct = Math.round(canvasZoom * 100);
  return (
    <>
      <button className="zoom-btn" onClick={() => applyZoomAtCenter(Math.max(0.25, parseFloat((canvasZoomRef.current - 0.25).toFixed(2))))} style={{ background: 'none', border: 'none', color: 'var(--text)', cursor: 'pointer', lineHeight: 1, padding: '4px 7px', borderRadius: 6, display: 'flex', alignItems: 'center' }} title="Zoom Out">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><circle cx="11" cy="11" r="8" /><line x1="21" y1="21" x2="16.65" y2="16.65" /><line x1="8" y1="11" x2="14" y2="11" /></svg>
      </button>
      <button onClick={handleZoomTextClick} style={{ background: 'none', border: 'none', color: 'var(--text2)', cursor: 'pointer', fontSize: 11, padding: '2px 6px', borderRadius: 6, minWidth: 40, fontFamily: 'JetBrains Mono, monospace' }} title="Center & Reset Zoom (Click) | Center Only (Double Click)">{pct}%</button>
      <button className="zoom-btn" onClick={() => applyZoomAtCenter(Math.min(2, parseFloat((canvasZoomRef.current + 0.25).toFixed(2))))} style={{ background: 'none', border: 'none', color: 'var(--text)', cursor: 'pointer', lineHeight: 1, padding: '4px 7px', borderRadius: 6, display: 'flex', alignItems: 'center' }} title="Zoom In">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><circle cx="11" cy="11" r="8" /><line x1="21" y1="21" x2="16.65" y2="16.65" /><line x1="11" y1="8" x2="11" y2="14" /><line x1="8" y1="11" x2="14" y2="11" /></svg>
      </button>
    </>
  );
}

function AgentZoomButton({ agentOpen, onToggleAgent, agentConnected, agentRunning }) {
  const running = !!agentRunning;
  const dotColor = running ? '#3b82f6' : agentConnected ? '#22c55e' : '#9ca3af';
  return (
    <>
      <style>{`@keyframes agentZoomPulse { 0%,100% { opacity: 1; } 50% { opacity: 0.35; } }`}</style>
      <button
        type="button"
        data-tour-id="agent-avatar"
        data-testid="agent-avatar"
        aria-label="AI Agent"
        aria-pressed={!!agentOpen}
        title="AI Agent"
        onClick={(e) => { e.stopPropagation(); onToggleAgent?.(); }}
        style={{
          position: 'relative', width: 38, height: 38, flexShrink: 0,
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          border: agentOpen ? '1px solid var(--accent)' : '1px solid var(--border)', borderRadius: 999, padding: 0,
          background: agentOpen ? 'var(--accent)' : 'var(--bg2)',
          boxShadow: '0 4px 16px rgba(0,0,0,0.4)',
          color: agentOpen ? '#fff' : 'var(--text)', cursor: 'pointer',
        }}
      >
        <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 8V4" /><circle cx="12" cy="3.2" r="0.9" fill="currentColor" stroke="none" />
          <rect x="4" y="8" width="16" height="11" rx="2.5" />
          <circle cx="9" cy="13.2" r="1.15" fill="currentColor" stroke="none" />
          <circle cx="15" cy="13.2" r="1.15" fill="currentColor" stroke="none" />
          <path d="M9.5 16.4h5" />
          <path d="M19.5 13.5 20 11.5M4.5 13.5 4 11.5" />
          <path d="M18.6 2.6l.45 1.15 1.15.45-1.15.45-.45 1.15-.45-1.15-1.15-.45 1.15-.45z" fill="currentColor" stroke="none" />
        </svg>
        <span
          data-testid="agent-avatar-dot"
          title={running ? 'AI tool running' : agentConnected ? 'MCP connected' : 'AI Agent not connected'}
          style={{
            position: 'absolute', right: 1, bottom: 1, width: 9, height: 9,
            borderRadius: '50%', background: dotColor, border: '2px solid var(--bg2, #111827)',
            boxSizing: 'border-box', pointerEvents: 'none',
            ...(running ? { animation: 'agentZoomPulse 1s ease-in-out infinite' } : {}),
          }}
        />
      </button>
    </>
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
  agentOpen = false,
  onToggleAgent,
  agentConnected = false,
  agentRunning = false,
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
        style={{ position: 'absolute', bottom: 12, right: 12, zIndex: 100, display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 8 }}
        onClick={e => e.stopPropagation()}
        onMouseDown={e => e.stopPropagation()}
        onDoubleClick={e => e.stopPropagation()}
      >
        <AgentZoomButton
          agentOpen={agentOpen}
          onToggleAgent={onToggleAgent}
          agentConnected={agentConnected}
          agentRunning={agentRunning}
        />
        <div
          style={{ display: 'flex', alignItems: 'center', gap: 4, background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 10, padding: '4px 6px', boxShadow: '0 4px 16px rgba(0,0,0,0.4)' }}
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