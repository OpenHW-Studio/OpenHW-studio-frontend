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

export default function MobileBottomNav({ activeTab, onTabChange, isRunning, handleToggleRun, isCompiling = false }) {
  const runLabel = isCompiling ? "Compiling" : isRunning ? "Stop simulation" : "Run simulation";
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
        <button
          type="button"
          onClick={() => { pulseHaptics(isRunning ? [8, 30, 8] : 18); handleToggleRun?.(); }}
          disabled={isCompiling}
          aria-label={runLabel}
          aria-pressed={isRunning}
          style={{
            width: "56px",
            height: "56px",
            borderRadius: "50%",
            background: isRunning ? "var(--role-danger, var(--red))" : "var(--green)",
            border: "none",
            color: "#fff",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            cursor: isCompiling ? "wait" : "pointer",
            opacity: isCompiling ? 0.7 : 1,
            transform: "translateY(-6px)",
            transition: "transform 120ms ease, opacity 120ms ease",
          }}
        >
          {isCompiling ? (
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
              <path d="M21 12a9 9 0 1 1-6.2-8.56" />
            </svg>
          ) : isRunning ? (
            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2" /></svg>
          ) : (
            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" style={{ marginLeft: "2px" }} aria-hidden="true"><polygon points="5 3 19 12 5 21 5 3" /></svg>
          )}
        </button>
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
