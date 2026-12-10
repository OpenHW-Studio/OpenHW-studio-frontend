import React from "react";
import { pulseHaptics } from "../../utils/haptics.js";

// Compact-window navigation for the simulator (shared by the adaptive
// desktop page). Layout: Canvas · Code · [Run] · Blocks · Serial — the
// run action is the one primary action and gets a filled 56px disc;
// tabs are ≥48px targets with 11.5px labels. Colours come from role
// tokens so light/dark themes both work without per-theme constants.
const TABS = [
  {
    id: "canvas",
    label: "Canvas",
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="2" y="2" width="20" height="8" rx="2" />
        <rect x="2" y="14" width="20" height="8" rx="2" />
        <line x1="6" y1="10" x2="6" y2="14" />
        <line x1="18" y1="10" x2="18" y2="14" />
      </svg>
    ),
  },
  {
    id: "code",
    label: "Code",
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <polyline points="16 18 22 12 16 6" />
        <polyline points="8 6 2 12 8 18" />
      </svg>
    ),
  },
  {
    id: "blocks",
    label: "Blocks",
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M7 10h4v4H7z" />
        <path d="M13 10h4v4h-4z" />
        <path d="M10 7h4v4h-4z" />
        <path d="M10 13h4v4h-4z" />
        <rect x="3" y="3" width="18" height="18" rx="2" />
      </svg>
    ),
  },
  {
    id: "serial",
    label: "Serial",
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <polyline points="4 17 10 11 4 5" />
        <line x1="12" y1="19" x2="20" y2="19" />
      </svg>
    ),
  },
];

function compileStageInfo(compileStatus) {
  const text = `${compileStatus?.label || ""} ${compileStatus?.detail || ""}`.toLowerCase();
  if (/download/.test(text)) return { key: "download", label: "Downloading", icon: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><polyline points="7 10 12 15 17 10" /><line x1="12" y1="15" x2="12" y2="3" /></svg> };
  if (/unpack/.test(text)) return { key: "unpack", label: "Unpacking", icon: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 8v13H3V8" /><path d="M1 3h22v5H1z" /><path d="M10 12h4" /></svg> };
  if (/prepar/.test(text)) return { key: "prepare", label: "Preparing", icon: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z" /></svg> };
  if (/link/.test(text)) return { key: "link", label: "Linking", icon: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" /><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" /></svg> };
  if (/packag|finaliz/.test(text)) return { key: "package", label: "Packaging", icon: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4a2 2 0 0 0 1-1.73z" /><polyline points="3.27 6.96 12 12.01 20.73 6.96" /><line x1="12" y1="22.08" x2="12" y2="12" /></svg> };
  if (/backend/.test(text)) return { key: "backend", label: "Backend", icon: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="2" y="2" width="20" height="8" rx="2" /><rect x="2" y="14" width="20" height="8" rx="2" /><line x1="6" y1="6" x2="6.01" y2="6" /><line x1="6" y1="18" x2="6.01" y2="18" /></svg> };
  return { key: "compile", label: "Compiling", icon: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><polyline points="16 18 22 12 16 6" /><polyline points="8 6 2 12 8 18" /></svg> };
}
const STAGE_ORDER = ["download", "unpack", "prepare", "backend", "compile", "link", "package"];

/**
 * Run disc with staged compile feedback:
 * - rim arc rotates continuously while compiling
 * - centre icon + tiny label follow the current compile stage
 * - long-press (450ms) arms stop mode: a stop square appears and the
 *   disc lifts; sliding up ≥48px — or tapping the square — stops.
 */
function RunDisc({ isRunning, isCompiling, compileStatus, handleToggleRun }) {
  const [stopArmed, setStopArmed] = React.useState(false);
  const pressRef = React.useRef(null);
  const stage = compileStageInfo(compileStatus);
  const stageIdx = STAGE_ORDER.indexOf(stage.key);

  const stop = React.useCallback(() => {
    pulseHaptics([8, 30, 8]);
    setStopArmed(false);
    handleToggleRun?.();
  }, [handleToggleRun]);

  const onPointerDown = (e) => {
    if (!isCompiling && !isRunning) return;
    const startY = e.clientY;
    const timer = window.setTimeout(() => {
      setStopArmed(true);
      pulseHaptics(24);
    }, 450);
    pressRef.current = { timer, startY, pointerId: e.pointerId };
  };
  const onPointerMove = (e) => {
    const p = pressRef.current;
    if (!p) return;
    if (stopArmed && p.startY - e.clientY >= 48) stop();
  };
  const endPress = () => {
    if (pressRef.current?.timer) window.clearTimeout(pressRef.current.timer);
    pressRef.current = null;
    setStopArmed(false);
  };

  const runLabel = isCompiling
    ? `${stage.label}${compileStatus?.percent != null ? ` ${compileStatus.percent}%` : ""}. Long-press and slide up to stop`
    : isRunning
      ? "Stop simulation"
      : "Run simulation";

  return (
    <div style={{ position: "relative", display: "flex", alignItems: "center", justifyContent: "center" }}>
      {stopArmed && (
        <button
          type="button"
          aria-label="Stop"
          onPointerUp={(e) => { e.stopPropagation(); stop(); }}
          style={{
            position: "absolute", top: -52, left: "50%", transform: "translateX(-50%)",
            width: 48, height: 48, borderRadius: "50%", border: "2px solid #fff",
            background: "var(--role-danger, var(--red))", color: "#fff", cursor: "pointer", zIndex: 5,
            display: "flex", alignItems: "center", justifyContent: "center",
            boxShadow: "0 6px 16px rgba(0,0,0,0.4)",
          }}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="5" y="5" width="14" height="14" rx="2" /></svg>
        </button>
      )}
      <div style={{ position: "relative", width: 70, height: 70, display: "flex", alignItems: "center", justifyContent: "center", transform: `translateY(${stopArmed ? -20 : -12}px)`, transition: "transform 160ms cubic-bezier(0.2, 0.9, 0.3, 1)" }}>
        {isCompiling && (
          <svg className="run-disc-rim" width="70" height="70" viewBox="0 0 70 70" aria-hidden="true" style={{ position: "absolute", inset: 0, zIndex: 2, pointerEvents: "none", overflow: "visible" }}>
            <circle cx="35" cy="35" r="33" fill="none" stroke="rgba(0,0,0,0.35)" strokeWidth="4.5" />
            <circle cx="35" cy="35" r="33" fill="none" stroke="#fff" strokeWidth="4.5" strokeLinecap="round" strokeDasharray="64 144" />
          </svg>
        )}
        {isRunning && !isCompiling && <span className="run-disc-halo" aria-hidden="true" />}
        <button
          type="button"
          onClick={() => { if (!stopArmed) { pulseHaptics(isRunning ? [8, 30, 8] : 18); handleToggleRun?.(); } }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endPress}
          onPointerCancel={endPress}
          onPointerLeave={endPress}
          disabled={false}
          aria-label={runLabel}
          aria-pressed={isRunning}
          className="mobile-run-disc"
          style={{
            width: "58px", height: "58px", margin: "2px", borderRadius: "50%",
            background: isRunning ? "var(--role-danger, var(--red))" : "var(--green)",
            border: "none", color: "#fff",
            display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 1,
            cursor: isCompiling ? "wait" : "pointer",
            transition: "transform 120ms ease, opacity 120ms ease",
            touchAction: "none",
            WebkitTouchCallout: "none", userSelect: "none",
          }}
        >
          {isCompiling ? (
            <>
              <span key={stage.key} className="run-stage-pop" style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 1 }}>
                {stage.icon}
                <span style={{ fontSize: 8.5, fontWeight: 700, letterSpacing: "0.02em", lineHeight: 1.15, whiteSpace: "nowrap" }}>
                  {stage.label}{compileStatus?.percent != null ? ` ${compileStatus.percent}%` : ""}
                </span>
              </span>
              {stageIdx >= 0 && (
                <span aria-hidden="true" style={{ display: "flex", gap: 3, marginTop: 1 }}>
                  {STAGE_ORDER.map((s, i) => (
                    <span key={s} style={{ width: 3, height: 3, borderRadius: "50%", background: i <= stageIdx ? "#fff" : "rgba(255,255,255,0.4)" }} />
                  ))}
                </span>
              )}
            </>
          ) : isRunning ? (
            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2" /></svg>
          ) : (
            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" style={{ marginLeft: "2px" }} aria-hidden="true"><polygon points="5 3 19 12 5 21 5 3" /></svg>
          )}
        </button>
      </div>
    </div>
  );
}

export default function MobileBottomNav({ activeTab, onTabChange, isRunning, handleToggleRun, isCompiling = false, compileStatus = null }) {
  return (
    <nav
      aria-label="Simulator sections"
      style={{
        minHeight: "calc(64px + var(--safe-bottom, env(safe-area-inset-bottom, 0px)))",
        background: "var(--role-panel, var(--card))",
        borderTop: "1px solid var(--role-border, var(--border))",
        display: "flex",
        alignItems: "stretch",
        padding: "6px 8px calc(6px + var(--safe-bottom, env(safe-area-inset-bottom, 0px)))",
        position: "relative",
        zIndex: 30,
        flexShrink: 0,
      }}
    >
      {TABS.slice(0, 2).map((tab) => (
        <TabButton key={tab.id} tab={tab} active={activeTab === tab.id} onTabChange={onTabChange} />
      ))}

      <div style={{ display: "flex", alignItems: "center", justifyContent: "center", flex: "0 0 72px" }}>
        <RunDisc
          isRunning={isRunning}
          isCompiling={isCompiling}
          compileStatus={compileStatus}
          handleToggleRun={handleToggleRun}
        />
      </div>

      {TABS.slice(2).map((tab) => (
        <TabButton key={tab.id} tab={tab} active={activeTab === tab.id} onTabChange={onTabChange} />
      ))}
    </nav>
  );
}

function TabButton({ tab, active, onTabChange }) {
  const color = active ? "var(--role-signal, var(--accent))" : "var(--role-muted, var(--text2))";
  return (
    <button
      type="button"
      onClick={() => { pulseHaptics(8); onTabChange(tab.id); }}
      aria-current={active ? "page" : undefined}
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: "3px",
        background: "none",
        border: "none",
        color,
        cursor: "pointer",
        minWidth: "56px",
        minHeight: "52px",
        flex: "1 1 0",
        fontFamily: "inherit",
        WebkitTapHighlightColor: "transparent",
      }}
    >
      <span style={{ width: "24px", height: "24px", display: "flex", color }} aria-hidden="true">
        {tab.icon}
      </span>
      <span style={{ fontSize: "11.5px", lineHeight: 1.15, fontWeight: active ? 650 : 500 }}>
        {tab.label}
      </span>
    </button>
  );
}
