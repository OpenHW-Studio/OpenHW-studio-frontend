import React, { useEffect, useState } from 'react';
import { Btn } from '../Btn';
import { runBrowserCompileBenchmark } from '../../../compile/browserBenchmark.js';

function F1MenuOverlayBase({
  showF1Menu,
  setShowF1Menu,
  downloadSimulationJson,
  generateTeacherKey,
  openFirmwareDownloadDialog,
  openFirmwareUploadDialog,
  componentTelemetryEnabled,
  setComponentTelemetryEnabled,
  deepSiliconDebuggingEnabled,
  setDeepSiliconDebuggingEnabled,
  telemetryMode = 'detail',
  setTelemetryMode,
  respectExitSide,
  setRespectExitSide,
  compilerMode = 'backend',
  onSelectCompiler,
  releaseCompilerOnRun = true,
  onToggleReleaseCompilerOnRun,
  showRpiBoards = false,
  onToggleRpiBoards,
  showDebugPanel = false,
  onToggleDebugPanel,
  onOpenTelemetryModal,
  setShowSpeedDialog,
  simulationSpeed,
  setSimulationSpeed,
  isRunning,
  workerRef,
  handleStartGDB,
}) {
  const [benchResult, setBenchResult] = useState(null);

  useEffect(() => {
    if (!showF1Menu || compilerMode !== 'browser') return;
    let cancelled = false;
    runBrowserCompileBenchmark().then((res) => {
      if (!cancelled) setBenchResult(res);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [showF1Menu, compilerMode]);

  if (!showF1Menu) return null;

  const closeMenu = () => setShowF1Menu(false);
  const resetSpeed = 1.0;

  const cycleTelemetryMode = () => {
    const modes = ['simple', 'detail', 'delta'];
    const nextIdx = (modes.indexOf(telemetryMode) + 1) % modes.length;
    const nextMode = modes[nextIdx];
    setTelemetryMode?.(nextMode);
    if (isRunning && workerRef?.current) {
      workerRef.current.postMessage({
        type: 'SET_COMPONENT_TELEMETRY',
        enabled: !!componentTelemetryEnabled,
        mode: nextMode,
        deepSilicon: deepSiliconDebuggingEnabled,
      });
    }
  };

  const toggleComponentTelemetry = () => {
    setComponentTelemetryEnabled?.((prev) => {
      const next = !prev;
      if (isRunning && workerRef?.current) {
        workerRef.current.postMessage({
          type: 'SET_COMPONENT_TELEMETRY',
          enabled: next,
          mode: telemetryMode,
          deepSilicon: deepSiliconDebuggingEnabled,
        });
      }
      return next;
    });
  };

  return (
    <div
      className="fixed inset-0 bg-[rgba(0,0,0,.55)] flex items-center justify-center z-[9999] backdrop-blur-sm"
      onClick={closeMenu}
    >
      <div
        className="bg-[var(--bg2)] border border-[var(--border)] rounded-xl p-6 w-[420px] shadow-[0_16px_64px_rgba(0,0,0,.5)] flex flex-col max-h-[90vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="text-base font-bold mb-5 text-[var(--text)] tracking-tight flex items-center justify-between pb-3 border-b border-[var(--border)]">
          <span>Quick Actions (F1)</span>
          <span className="text-xs bg-[var(--card)] px-2.5 py-1 rounded-full text-[var(--text2)] font-mono">v3.9</span>
        </div>
        <div className="flex flex-col gap-3">
          <Btn
            onClick={() => {
              generateTeacherKey?.();
              closeMenu();
            }}
            style={{ width: '100%', justifyContent: 'flex-start', padding: '12px 16px', background: 'var(--card)', border: '1px solid var(--green)', color: 'var(--green)' }}
          >
            Generate Teacher Reference Key (8s Visual Capture)
          </Btn>
          <Btn
            onClick={() => {
              downloadSimulationJson?.();
              closeMenu();
            }}
            style={{ width: '100%', justifyContent: 'flex-start', padding: '12px 16px' }}
          >
            Download Simulation JSON
          </Btn>
          <Btn
            onClick={() => {
              openFirmwareDownloadDialog?.();
              closeMenu();
            }}
            style={{ width: '100%', justifyContent: 'flex-start', padding: '12px 16px' }}
          >
            Download Firmware
          </Btn>
          <Btn
            onClick={() => {
              openFirmwareUploadDialog?.();
              closeMenu();
            }}
            style={{ width: '100%', justifyContent: 'flex-start', padding: '12px 16px' }}
          >
            Board Firmware Manager
          </Btn>

          <div className="text-[10px] font-bold text-[var(--text3)] uppercase tracking-wider mt-2 mb-1 px-1">
            Component Telemetry & Diagnostics
          </div>

          <Btn
            onClick={toggleComponentTelemetry}
            style={{ width: '100%', justifyContent: 'space-between', padding: '12px 16px', background: componentTelemetryEnabled ? 'var(--card)' : 'var(--bg)' }}
            className={componentTelemetryEnabled ? 'border-[var(--accent)] text-[var(--accent)]' : ''}
          >
            <span>{componentTelemetryEnabled ? 'Disable Component Telemetry' : 'Enable Component Telemetry'}</span>
            <span className="text-xs font-bold font-mono">{componentTelemetryEnabled ? 'ON' : 'OFF'}</span>
          </Btn>

          <Btn
            onClick={() => {
              if (!componentTelemetryEnabled) return;
              setDeepSiliconDebuggingEnabled?.((prev) => {
                const next = !prev;
                if (isRunning && workerRef?.current) {
                  workerRef.current.postMessage({
                    type: 'SET_COMPONENT_TELEMETRY',
                    enabled: componentTelemetryEnabled,
                    mode: telemetryMode,
                    deepSilicon: next,
                  });
                }
                return next;
              });
            }}
            style={{ 
              width: '100%', 
              justifyContent: 'space-between', 
              padding: '12px 16px', 
              background: deepSiliconDebuggingEnabled ? 'var(--card)' : 'var(--bg)',
              opacity: componentTelemetryEnabled ? 1 : 0.5,
              cursor: componentTelemetryEnabled ? 'pointer' : 'not-allowed'
            }}
            className={deepSiliconDebuggingEnabled ? 'border-[var(--accent)] text-[var(--accent)]' : ''}
            disabled={!componentTelemetryEnabled}
          >
            <span>{deepSiliconDebuggingEnabled ? 'Disable Deep Silicon Debugging' : 'Enable Deep Silicon Debugging'}</span>
            <span className="text-xs font-bold font-mono">{deepSiliconDebuggingEnabled ? 'ON' : 'OFF'}</span>
          </Btn>

          <Btn
            onClick={() => {
              if (!componentTelemetryEnabled) return;
              onOpenTelemetryModal?.();
              setShowF1Menu?.(false);
            }}
            style={{ 
              width: '100%', 
              justifyContent: 'flex-start', 
              padding: '12px 16px', 
              background: 'var(--bg)',
              opacity: componentTelemetryEnabled ? 1 : 0.5,
              cursor: componentTelemetryEnabled ? 'pointer' : 'not-allowed'
            }}
            disabled={!componentTelemetryEnabled}
          >
            Select Telemetry Components
          </Btn>

          <div className="text-[10px] font-bold text-[var(--text3)] uppercase tracking-wider mt-2 mb-1 px-1">
            Compiler
          </div>
          <div className="grid grid-cols-2 gap-2" role="group" aria-label="Compiler">
            {[
              { id: 'backend', label: 'Backend compiler' },
              { id: 'browser', label: 'In-browser compiler' },
            ].map(({ id, label }) => {
              const selected = id === 'browser' ? compilerMode === 'browser' : compilerMode !== 'browser';
              return (
                <Btn
                  key={id}
                  data-testid={`compiler-mode-${id}`}
                  aria-pressed={selected}
                  onClick={() => onSelectCompiler?.(id)}
                  style={{
                    justifyContent: 'center',
                    padding: '10px 12px',
                    background: selected ? 'color-mix(in srgb, var(--accent) 12%, var(--card))' : 'var(--bg)',
                    border: selected ? '1px solid var(--accent)' : '1px solid var(--border)',
                    color: selected ? 'var(--accent)' : 'var(--text2)',
                    fontWeight: selected ? 700 : 500,
                  }}
                >
                  {label}
                </Btn>
              );
            })}
          </div>
          <div
            className="text-[10px] text-[var(--text3)] px-1 leading-snug"
            data-testid="compiler-mode-note"
          >
            {compilerMode === 'browser'
              ? 'Applies to the next compile/run. The WASM toolchain compiles first; unsupported boards and failures fall back to the backend with a logged reason.'
              : 'Applies to the next compile/run. Compiles on the server (default).'}
          </div>
          {compilerMode === 'browser' && benchResult && (
            <div
              className="text-[10px] px-1 leading-snug"
              data-testid="compiler-benchmark-note"
              style={{
                color: benchResult.tier === 'capable'
                  ? 'var(--accent, #22c55e)'
                  : benchResult.tier === 'limited'
                    ? '#f59e0b'
                    : '#ef4444',
              }}
            >
              {benchResult.summary}
            </div>
          )}
          {compilerMode === 'browser' && (
            <Btn
              data-testid="toggle-release-compiler-on-run"
              aria-pressed={!!releaseCompilerOnRun}
              onClick={() => onToggleReleaseCompilerOnRun?.()}
              style={{
                width: '100%',
                justifyContent: 'space-between',
                padding: '10px 14px',
                background: releaseCompilerOnRun ? 'var(--card)' : 'var(--bg)',
                border: releaseCompilerOnRun ? '1px solid var(--accent)' : '1px solid var(--border)',
                color: releaseCompilerOnRun ? 'var(--accent)' : 'var(--text2)',
              }}
            >
              <span>Unload Compiler Before Run</span>
              <span className="text-xs font-bold font-mono">{releaseCompilerOnRun ? 'ON' : 'OFF'}</span>
            </Btn>
          )}

          <div className="text-[10px] font-bold text-[var(--text3)] uppercase tracking-wider mt-2 mb-1 px-1">
            System & Emulation Controls
          </div>
          
          <Btn
            onClick={() => {
              const currentCode = localStorage.getItem("NETWORK_ROOM_CODE") || "";
              const code = window.prompt("Enter Multiplayer Room Code (leave blank for private network):", currentCode);
              if (code !== null) {
                if (code.trim() === "") {
                  localStorage.removeItem("NETWORK_ROOM_CODE");
                  alert("Disconnected from multiplayer room. You are now using an isolated private network. Please restart the simulation to apply.");
                } else {
                  localStorage.setItem("NETWORK_ROOM_CODE", code.trim());
                  alert(`Joined room '${code.trim()}'! Please restart the simulation to connect your boards to this network.`);
                }
              }
              closeMenu();
            }}
            style={{ width: '100%', justifyContent: 'flex-start', padding: '12px 16px', background: 'var(--card)', border: '1px solid var(--accent)', color: 'var(--accent)' }}
          >
            Network: Join Multiplayer Room
          </Btn>

          <Btn
            onClick={() => {
              setRespectExitSide?.((prev) => !prev);
            }}
            style={{ 
              width: '100%', 
              justifyContent: 'space-between', 
              padding: '12px 16px', 
              background: respectExitSide ? 'var(--card)' : 'var(--bg)'
            }}
            className={respectExitSide ? 'border-[var(--accent)] text-[var(--accent)]' : ''}
          >
            <span>Respect Pin Exit Sides</span>
            <span className="text-xs font-bold font-mono">{respectExitSide ? 'ON' : 'OFF'}</span>
          </Btn>

          <Btn
            data-testid="toggle-rpi-boards"
            aria-pressed={!!showRpiBoards}
            onClick={() => onToggleRpiBoards?.()}
            style={{
              width: '100%',
              justifyContent: 'space-between',
              padding: '12px 16px',
              background: showRpiBoards ? 'var(--card)' : 'var(--bg)',
              border: showRpiBoards ? '1px solid var(--accent)' : '1px solid var(--border)',
              color: showRpiBoards ? 'var(--accent)' : 'var(--text2)',
            }}
          >
            <span>Show Raspberry Pi Boards (3/4/5)</span>
            <span className="text-xs font-bold font-mono">{showRpiBoards ? 'ON' : 'OFF'}</span>
          </Btn>

          <Btn
            data-testid="toggle-debug-panel"
            aria-pressed={!!showDebugPanel}
            onClick={() => onToggleDebugPanel?.()}
            style={{
              width: '100%',
              justifyContent: 'space-between',
              padding: '12px 16px',
              background: showDebugPanel ? 'var(--card)' : 'var(--bg)',
              border: showDebugPanel ? '1px solid var(--accent)' : '1px solid var(--border)',
              color: showDebugPanel ? 'var(--accent)' : 'var(--text2)',
            }}
          >
            <span>Show Debug Panel</span>
            <span className="text-xs font-bold font-mono">{showDebugPanel ? 'ON' : 'OFF'}</span>
          </Btn>

          <Btn
            onClick={() => {
              setShowSpeedDialog?.(true);
              closeMenu();
            }}
            style={{ width: '100%', justifyContent: 'flex-start', padding: '12px 16px' }}
          >
            Simulation Speed ({simulationSpeed.toFixed(1)}x)
          </Btn>
          <Btn
            onClick={() => {
              setSimulationSpeed?.(resetSpeed);
              if (isRunning && workerRef?.current) {
                workerRef.current.postMessage({ type: 'SET_SPEED', speed: resetSpeed });
              }
              closeMenu();
            }}
            style={{ width: '100%', justifyContent: 'flex-start', padding: '12px 16px' }}
          >
            Reset Simulation Speed (1.0x)
          </Btn>
          <Btn
            onClick={() => {
              handleStartGDB?.();
              closeMenu();
            }}
            style={{ width: '100%', justifyContent: 'flex-start', padding: '12px 16px' }}
          >
            Start GDB Session
          </Btn>
        </div>
        <button
          className="mt-6 w-full px-3 py-2 text-xs font-bold text-[var(--text3)] hover:text-[var(--text)] transition-colors uppercase tracking-widest cursor-pointer"
          onClick={closeMenu}
        >
          Close (Esc)
        </button>
      </div>
    </div>
  );
}

export const F1MenuOverlay = React.memo(F1MenuOverlayBase);