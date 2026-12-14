import React, { useEffect, useMemo, useState } from "react";
import { isComponentHidden } from "./utils/componentVisibilityConfig";
import { PalettePreviewGuard } from "./components/PalettePreviewGuard";

/**
 * Touch-first component picker for compact windows.
 *
 * Reuses the exact catalog/registry/locking props already passed to
 * PalettePanel, and the same addComponentAtCenter(item) action — a tap
 * places the component at the visible canvas centre. On compact the
 * hover palette is unavailable, so this sheet is the only add path.
 */
export default function ComponentSheet({
  open,
  onClose,
  catalog,
  groupColors,
  addComponentAtCenter,
  isPaletteItemLocked,
  showLockToast,
  registryTypeToWokwiId,
  componentRegistry,
  editingDisabled = false,
}) {
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState("All");
  const [previewMode, setPreviewMode] = useState(() => {
    try { return localStorage.getItem("ohw_component_sheet_preview") === "1"; } catch { return false; }
  });

  const groups = useMemo(
    () => ["All", ...(catalog || []).map((g) => g.group).filter(Boolean)],
    [catalog]
  );

  const visibleGroups = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (catalog || [])
      .filter((g) => group === "All" || g.group === group)
      .map((g) => ({
        ...g,
        items: (g.items || []).filter((item) => {
          if (isComponentHidden(item.type)) return false;
          if (!q) return true;
          return (
            (item.label || item.name || "").toLowerCase().includes(q) ||
            String(item.type || "").toLowerCase().includes(q)
          );
        }),
      }))
      .filter((g) => g.items.length > 0);
  }, [catalog, group, query]);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => { if (e.key === "Escape") onClose?.(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const choose = (item) => {
    if (editingDisabled) return;
    if (isPaletteItemLocked?.(item.type)) {
      showLockToast?.(item.label, registryTypeToWokwiId?.[item.type]);
      return;
    }
    addComponentAtCenter?.(item);
    onClose?.();
  };

  return (
    <div
      className="component-sheet-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Add component"
      onClick={onClose}
    >
      <section className="component-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="component-sheet-grip" aria-hidden="true" />
        <header className="component-sheet-head">
          <h2>Add component</h2>
          <button type="button" onClick={onClose} aria-label="Close component picker" className="component-sheet-close">
            ×
          </button>
        </header>

        <div className="component-sheet-tools">
          <label className="component-sheet-search">
            <span className="sr-only">Search components</span>
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search components…"
              inputMode="search"
              autoFocus
            />
          </label>
          <div className="component-sheet-mode" role="group" aria-label="Component display mode">
            <button type="button" aria-pressed={!previewMode} aria-label="List view" title="List view" className={!previewMode ? "is-active" : ""} onClick={() => { setPreviewMode(false); try { localStorage.setItem("ohw_component_sheet_preview", "0"); } catch {} }}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><line x1="8" y1="6" x2="21" y2="6" /><line x1="8" y1="12" x2="21" y2="12" /><line x1="8" y1="18" x2="21" y2="18" /><line x1="3" y1="6" x2="3.01" y2="6" /><line x1="3" y1="12" x2="3.01" y2="12" /><line x1="3" y1="18" x2="3.01" y2="18" /></svg>
            </button>
            <button type="button" aria-pressed={previewMode} aria-label="Preview view" title="Preview view" className={previewMode ? "is-active" : ""} onClick={() => { setPreviewMode(true); try { localStorage.setItem("ohw_component_sheet_preview", "1"); } catch {} }}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2" /><circle cx="8.5" cy="8.5" r="1.5" /><path d="m21 15-5-5L5 21" /></svg>
            </button>
          </div>
        </div>

        <div className="component-sheet-groups" role="tablist" aria-label="Component groups">
          {groups.map((name) => (
            <button
              key={name}
              type="button"
              role="tab"
              aria-selected={group === name}
              className={group === name ? "is-active" : ""}
              onClick={() => setGroup(name)}
            >
              {name}
            </button>
          ))}
        </div>

        <div className="component-sheet-body panel-scroll">
          {visibleGroups.length === 0 ? (
            <p className="component-sheet-empty">No components match “{query}”.</p>
          ) : (
            visibleGroups.map((g) => (
              <section key={g.group} className="component-sheet-section">
                <h3 style={{ color: groupColors?.[g.group] || "var(--accent)" }}>{g.group}</h3>
                <div className="component-sheet-grid">
                  {g.items.map((item) => {
                    const locked = isPaletteItemLocked?.(item.type);
                    const RegistryUI = componentRegistry?.[item.type]?.UI;
                    const compW = item.w || 60;
                    const compH = item.h || 60;
                    const scale = Math.max(0.22, Math.min(1.25, Math.min(84 / compW, 58 / compH)));
                    return (
                      <button
                        key={item.type}
                        type="button"
                        disabled={editingDisabled || locked}
                        onClick={() => choose(item)}
                        aria-label={locked ? `${item.label} locked` : `Add ${item.label}`}
                        className={`component-sheet-item${previewMode ? " has-preview" : ""}`}
                      >
                        {previewMode && (
                          <span className="component-sheet-preview" aria-hidden="true">
                            {RegistryUI ? (
                              <span style={{ width: compW, height: compH, transform: `scale(${scale})` }}>
                                <PalettePreviewGuard
                                  type={item.type}
                                  fallback={<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.2" opacity="0.5"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" /><polyline points="3.27 6.96 12 12.01 20.73 6.96" /><line x1="12" y1="22.08" x2="12" y2="12" /></svg>}
                                >
                                  {React.createElement(RegistryUI, { state: {}, attrs: {}, isRunning: false, isPalette: true })}
                                </PalettePreviewGuard>
                              </span>
                            ) : (
                              <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.2" opacity="0.5"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" /><polyline points="3.27 6.96 12 12.01 20.73 6.96" /><line x1="12" y1="22.08" x2="12" y2="12" /></svg>
                            )}
                          </span>
                        )}
                        <span>{item.label}</span>
                        {locked && <small>Locked</small>}
                      </button>
                    );
                  })}
                </div>
              </section>
            ))
          )}
        </div>
      </section>
    </div>
  );
}
