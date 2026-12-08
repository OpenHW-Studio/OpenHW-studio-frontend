import React, { useEffect, useState } from 'react';
import { hasActiveCompilerWorker } from '../../../compile/compileClient.js';

function formatMb(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return null;
  return `${Math.round(bytes / (1024 * 1024))} MB`;
}

function useSystemLoadMonitor(enabled) {
  const [stats, setStats] = useState({ ramLabel: '—', loadPct: 0, tip: '' });

  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;
    let lastTick = performance.now();
    let maxLagMs = 0;

    const lagTimer = setInterval(() => {
      const now = performance.now();
      const lag = Math.max(0, now - lastTick - 250);
      if (lag > maxLagMs) maxLagMs = lag;
      lastTick = now;
    }, 250);

    const sample = async () => {
      let totalBytes = null;
      let sourceLabel = 'JS Heap';
      if (typeof performance !== 'undefined') {
        if (globalThis.crossOriginIsolated && typeof performance.measureUserAgentSpecificMemory === 'function') {
          try {
            const mem = await performance.measureUserAgentSpecificMemory();
            if (Number.isFinite(mem?.bytes)) {
              totalBytes = mem.bytes;
              sourceLabel = 'Total (All Workers)';
            }
          } catch { /* fall back to performance.memory */ }
        }
        if (totalBytes === null && performance.memory?.usedJSHeapSize) {
          totalBytes = performance.memory.usedJSHeapSize;
        }
      }
      if (cancelled) return;

      const heapUsed = performance.memory?.usedJSHeapSize;
      const heapLimit = performance.memory?.jsHeapSizeLimit;
      const ramLabel = formatMb(totalBytes) || 'N/A';
      // Main-thread UI load estimate from 250ms event-loop drift (0..100%).
      const loadPct = Math.min(100, Math.round((maxLagMs / 250) * 100));
      const lagRounded = Math.round(maxLagMs);
      maxLagMs = 0;

      const compilerActive = hasActiveCompilerWorker();
      const tipLines = [
        `${sourceLabel}: ${ramLabel}`,
        heapUsed && heapLimit ? `Main Heap: ${formatMb(heapUsed)} / ${formatMb(heapLimit)}` : null,
        `UI Load: ${loadPct}% (${lagRounded}ms loop lag)`,
        `Compiler Worker: ${compilerActive ? 'Active (warm)' : 'Unloaded'}`,
      ].filter(Boolean);

      setStats({ ramLabel, loadPct, tip: tipLines.join('\n') });
    };

    void sample();
    const sampleTimer = setInterval(() => { void sample(); }, 1500);

    return () => {
      cancelled = true;
      clearInterval(lagTimer);
      clearInterval(sampleTimer);
    };
  }, [enabled]);

  return stats;
}

function SimulatorRuntimePanelBase({
  isRunning,
  isCompiling,
  compileStatus,
  isPaused,
  runDurationSec,
  simulationSpeedPercent,
  measuredSpeed,
  formatRunDuration,
}) {
  const hasReadout = measuredSpeed && Array.isArray(measuredSpeed.rows) && measuredSpeed.rows.length > 0;
  const sysStats = useSystemLoadMonitor(isRunning && !isCompiling);

  if (isCompiling) {
    const isObj = compileStatus && typeof compileStatus === 'object';
    const text = isObj
      ? (compileStatus.detail || compileStatus.label || 'Compiling...')
      : (typeof compileStatus === 'string' && compileStatus ? compileStatus : 'Compiling...');
    const rawPercent = isObj && Number.isFinite(compileStatus.percent)
      ? Math.max(0, Math.min(100, Math.round(compileStatus.percent)))
      : null;

    return (
      <div
        data-export-ignore="true"
        data-testid="compile-progress-pill"
        onClick={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
        style={{
          position: 'absolute',
          top: 14,
          left: 14,
          zIndex: 90,
          display: 'flex',
          flexDirection: 'column',
          gap: '6px',
          minWidth: '240px',
          maxWidth: '360px',
          background: 'color-mix(in srgb, var(--bg2) 88%, transparent)',
          backdropFilter: 'blur(10px)',
          WebkitBackdropFilter: 'blur(10px)',
          border: '1px solid var(--border)',
          borderRadius: '10px',
          boxShadow: '0 4px 16px rgba(0,0,0,0.25)',
          padding: '8px 12px',
          pointerEvents: 'auto',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px' }}>
          <span
            style={{
              color: 'var(--text)',
              fontFamily: 'var(--font-mono, "JetBrains Mono", monospace)',
              fontSize: '11px',
              fontWeight: 600,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
            title={text}
          >
            {text}
          </span>
          {rawPercent !== null && (
            <span
              style={{
                color: 'var(--text2, var(--text3))',
                fontFamily: 'var(--font-mono, "JetBrains Mono", monospace)',
                fontSize: '11px',
                fontWeight: 600,
                flexShrink: 0,
              }}
            >
              {rawPercent}%
            </span>
          )}
        </div>
        <div
          style={{
            width: '100%',
            height: '5px',
            borderRadius: '999px',
            background: 'color-mix(in srgb, var(--border) 75%, transparent)',
            overflow: 'hidden',
          }}
        >
          <div
            style={{
              height: '100%',
              width: rawPercent !== null ? `${rawPercent}%` : '40%',
              borderRadius: '999px',
              background: 'var(--accent, #3b82f6)',
              transition: 'width 180ms ease-out',
              opacity: rawPercent !== null ? 1 : 0.75,
            }}
          />
        </div>
      </div>
    );
  }

  if (!isRunning) return null;

  return (
    <div
      data-export-ignore="true"
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      style={{
        position: 'absolute',
        top: 14,
        left: 14,
        zIndex: 90,
        display: 'flex',
        alignItems: 'center',
        gap: '16px',
        // Theme-aware translucent surface (was hardcoded dark — unreadable
        // in light mode). color-mix tracks var(--bg2) across themes.
        background: 'color-mix(in srgb, var(--bg2) 82%, transparent)',
        backdropFilter: 'blur(10px)',
        WebkitBackdropFilter: 'blur(10px)',
        border: '1px solid var(--border)',
        borderRadius: '10px',
        boxShadow: '0 4px 16px rgba(0,0,0,0.25)',
        padding: '6px 12px',
        pointerEvents: 'auto',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
        <div style={{ color: 'var(--text3)', display: 'flex', alignItems: 'center' }}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M10 2h4" /><path d="M12 14v-4" /><path d="M4 13a8 8 0 0 1 8-7 8 8 0 1 1-5.3 14L4 17.6V13z" />
          </svg>
        </div>
        <span style={{ color: 'var(--text)', fontFamily: 'var(--font-mono, "JetBrains Mono", monospace)', fontSize: '11px', fontWeight: 600, letterSpacing: '0.02em', minWidth: '65px' }}>
          {formatRunDuration(runDurationSec)}
        </span>
      </div>

      <div style={{ width: '1px', height: '12px', background: 'var(--border)' }} />

      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
        <div style={{ color: 'var(--accent)', display: 'flex', alignItems: 'center' }}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="m12 14 4-4" /><path d="M3.34 19a10 10 0 1 1 17.32 0" />
          </svg>
        </div>
        <span
          data-speed-pill
          data-speed-stale={hasReadout && measuredSpeed.stale ? 'true' : 'false'}
          data-speed-rows={hasReadout ? measuredSpeed.rows.map((r) => `${r.id}|${r.tag.engineTag}|${r.state}`).join(',') : ''}
          style={{ color: hasReadout && measuredSpeed.stale ? 'var(--text3)' : 'var(--accent)', fontFamily: 'var(--font-mono, "JetBrains Mono", monospace)', fontSize: '11px', fontWeight: 700, minWidth: '35px', position: 'relative', cursor: 'default' }}
          onMouseEnter={(e) => {
            try {
              const tip = e.currentTarget.querySelector('[data-pace-tip]');
              if (tip) tip.style.display = 'block';
            } catch { /* ignore */ }
          }}
          onMouseLeave={(e) => {
            try {
              const tip = e.currentTarget.querySelector('[data-pace-tip]');
              if (tip) tip.style.display = 'none';
            } catch { /* ignore */ }
          }}
        >
          {measuredSpeed === null ? `${simulationSpeedPercent}%` : measuredSpeed.label}
          {measuredSpeed !== null && (
            <span
              data-pace-tip
              style={{
                display: 'none', position: 'absolute', top: 'calc(100% + 8px)', left: 0,
                background: 'var(--bg2)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: '8px',
                padding: '6px 10px', fontSize: '10px', fontWeight: 500, whiteSpace: 'pre-line', textAlign: 'left',
                boxShadow: '0 4px 16px rgba(0,0,0,0.35)', zIndex: 200, pointerEvents: 'none', minWidth: 'max-content', maxWidth: '340px',
              }}
            >
              {measuredSpeed.title}
            </span>
          )}
        </span>
      </div>

      <div style={{ width: '1px', height: '12px', background: 'var(--border)' }} />

      <div
        data-testid="runtime-sysmon-pill"
        style={{ display: 'flex', alignItems: 'center', gap: '8px', position: 'relative', cursor: 'default' }}
        onMouseEnter={(e) => {
          try {
            const tip = e.currentTarget.querySelector('[data-sysmon-tip]');
            if (tip) tip.style.display = 'block';
          } catch { /* ignore */ }
        }}
        onMouseLeave={(e) => {
          try {
            const tip = e.currentTarget.querySelector('[data-sysmon-tip]');
            if (tip) tip.style.display = 'none';
          } catch { /* ignore */ }
        }}
      >
        <span style={{ color: 'var(--text2)', fontFamily: 'var(--font-mono, "JetBrains Mono", monospace)', fontSize: '11px', fontWeight: 600 }}>
          RAM {sysStats.ramLabel} · CPU {sysStats.loadPct}%
        </span>
        {sysStats.tip && (
          <span
            data-sysmon-tip
            style={{
              display: 'none', position: 'absolute', top: 'calc(100% + 8px)', left: 0,
              background: 'var(--bg2)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: '8px',
              padding: '6px 10px', fontSize: '10px', fontWeight: 500, whiteSpace: 'pre-line', textAlign: 'left',
              boxShadow: '0 4px 16px rgba(0,0,0,0.35)', zIndex: 200, pointerEvents: 'none', minWidth: 'max-content', maxWidth: '340px',
            }}
          >
            {sysStats.tip}
          </span>
        )}
      </div>

      {isPaused && (
        <div style={{ position: 'absolute', inset: 0, background: 'rgba(245, 158, 11, 0.15)', borderRadius: '10px', border: '1px solid var(--orange)', zIndex: -1, animation: 'pulse 2s cubic-bezier(0.4, 0, 0.6, 1) infinite' }} />
      )}
    </div>
  );
}

export const SimulatorRuntimePanel = React.memo(SimulatorRuntimePanelBase);