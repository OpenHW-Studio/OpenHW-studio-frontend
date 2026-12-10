import React, { useEffect, useMemo, useState } from "react";
import { isComponentHidden } from "./utils/componentVisibilityConfig";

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
  editingDisabled = false,
}) {
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState("All");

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
                    return (
                      <button
                        key={item.type}
                        type="button"
                        disabled={editingDisabled || locked}
                        onClick={() => choose(item)}
                        aria-label={locked ? `${item.label} locked` : `Add ${item.label}`}
                        className="component-sheet-item"
                      >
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
