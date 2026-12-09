import React from "react";
import {
  ERROR_SOURCES,
  buildExportJson,
  clearErrorReports,
  formatEntriesAsText,
  getEntries,
  loadEntries,
  subscribeErrorReports,
} from "../services/errorReport.js";

const BADGE_COLORS = {
  "browser-compile": "#f59e0b",
  "backend-compile": "#ef4444",
  engine: "#a78bfa",
  validation: "#38bdf8",
  "runtime-js": "#fb7185",
  worker: "#34d399",
};

function download(filename, content, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
}

export default function ReportPage() {
  const [entries, setEntries] = React.useState(() => getEntries());
  const [filter, setFilter] = React.useState("all");
  const [sevFilter, setSevFilter] = React.useState("all");
  const [expanded, setExpanded] = React.useState(() => new Set());

  React.useEffect(() => {
    let alive = true;
    loadEntries().then(() => { if (alive) setEntries(getEntries()); });
    const unsub = subscribeErrorReports((list) => setEntries(list));
    return () => { alive = false; unsub(); };
  }, []);

  const counts = React.useMemo(() => {
    const m = { all: entries.length };
    for (const s of ERROR_SOURCES) m[s] = 0;
    for (const e of entries) m[e.source] = (m[e.source] || 0) + 1;
    return m;
  }, [entries]);

  const visible = entries.filter((e) =>
    (filter === "all" || e.source === filter) &&
    (sevFilter === "all" || e.severity === sevFilter));

  const toggle = (id) => setExpanded((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const onClear = async () => {
    if (!window.confirm(`Clear all ${entries.length} collected error report entries? This cannot be undone.`)) return;
    await clearErrorReports();
    setExpanded(new Set());
  };

  return (
    <div style={{ maxWidth: 980, margin: "0 auto", padding: "24px 16px 64px", fontFamily: "system-ui, sans-serif" }}>
      <h1 style={{ fontSize: 28, marginBottom: 4 }}>Error Report</h1>
      <p style={{ opacity: 0.75, marginTop: 0 }}>
        Everything captured in this browser: JS errors, console warnings/errors, and
        browser/backend compile failures. Download the report and attach it to a bug
        report (the .txt is human- and AI-readable; the .json is structured).
      </p>

      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", marginBottom: 16 }}>
        <label>
          Source{" "}
          <select
            data-testid="report-source-filter"
            aria-label="Filter by source"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            style={{ padding: "6px 8px" }}
          >
            <option value="all">All sources ({counts.all})</option>
            {ERROR_SOURCES.map((s) => (
              <option key={s} value={s}>{s} ({counts[s] || 0})</option>
            ))}
          </select>
        </label>
        <label>
          Severity{" "}
          <select
            data-testid="report-severity-filter"
            aria-label="Filter by severity"
            value={sevFilter}
            onChange={(e) => setSevFilter(e.target.value)}
            style={{ padding: "6px 8px" }}
          >
            <option value="all">All severities</option>
            <option value="error">Errors only</option>
            <option value="warn">Warnings only</option>
            <option value="info">Info only</option>
          </select>
        </label>
        <button
          type="button"
          data-testid="report-download-txt"
          onClick={() => download(`openhw-error-report-${stamp()}.txt`, formatEntriesAsText(entries), "text/plain;charset=utf-8")}
          style={{ padding: "8px 14px", cursor: "pointer" }}
        >
          Download .txt
        </button>
        <button
          type="button"
          data-testid="report-download-json"
          onClick={() => download(`openhw-error-report-${stamp()}.json`, JSON.stringify(buildExportJson(entries), null, 2), "application/json")}
          style={{ padding: "8px 14px", cursor: "pointer" }}
        >
          Download .json
        </button>
        <button
          type="button"
          data-testid="report-clear"
          onClick={onClear}
          disabled={entries.length === 0}
          style={{ padding: "8px 14px", cursor: "pointer" }}
        >
          Clear
        </button>
        <span aria-live="polite" style={{ opacity: 0.75 }}>{visible.length} shown / {entries.length} total</span>
      </div>

      {visible.length === 0 ? (
        <p data-testid="report-empty" style={{ opacity: 0.75 }}>
          No errors captured yet. Run the simulator, trigger a compile, then come back here.
        </p>
      ) : (
        <ul style={{ listStyle: "none", padding: 0, margin: 0, display: "flex", flexDirection: "column", gap: 10 }}>
          {visible.map((e) => {
            const isOpen = expanded.has(e.id);
            return (
              <li
                key={e.id}
                data-testid="report-entry"
                data-source={e.source}
                style={{ border: "1px solid rgba(127,127,127,0.35)", borderRadius: 8, padding: "10px 12px" }}
              >
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                  <time dateTime={e.timestamp} style={{ fontVariantNumeric: "tabular-nums", opacity: 0.8 }}>
                    {new Date(e.timestamp).toLocaleString()}
                  </time>
                  <span
                    data-testid="report-entry-source"
                    style={{
                      background: BADGE_COLORS[e.source] || "#888",
                      color: "#111",
                      borderRadius: 999,
                      padding: "2px 10px",
                      fontSize: 12,
                      fontWeight: 700,
                    }}
                  >
                    {e.source}
                  </span>
                  <span style={{ fontSize: 12, opacity: 0.75 }}>{e.severity}</span>
                  {e.fqbn ? <span style={{ fontSize: 12, opacity: 0.75 }}>{e.fqbn}</span> : null}
                  {e.count > 1 ? <span data-testid="report-entry-count" style={{ fontSize: 12, opacity: 0.75 }}>×{e.count}</span> : null}
                  <button
                    type="button"
                    data-testid="report-entry-toggle"
                    aria-expanded={isOpen}
                    onClick={() => toggle(e.id)}
                    style={{ marginLeft: "auto", padding: "4px 10px", cursor: "pointer" }}
                  >
                    {isOpen ? "Hide detail" : "Show detail"}
                  </button>
                </div>
                <div style={{ marginTop: 6, wordBreak: "break-word" }}>{e.message}</div>
                {isOpen ? (
                  <div data-testid="report-entry-detail" style={{ marginTop: 8 }}>
                    {e.detail ? (
                      <>
                        <div style={{ fontWeight: 700, marginBottom: 4 }}>Detail</div>
                        <pre style={{ whiteSpace: "pre-wrap", wordBreak: "break-word", background: "rgba(127,127,127,0.12)", padding: 10, borderRadius: 6, overflowX: "auto" }}>{e.detail}</pre>
                      </>
                    ) : null}
                    {e.stack ? (
                      <>
                        <div style={{ fontWeight: 700, marginBottom: 4 }}>Stack</div>
                        <pre style={{ whiteSpace: "pre-wrap", wordBreak: "break-word", background: "rgba(127,127,127,0.12)", padding: 10, borderRadius: 6, overflowX: "auto" }}>{e.stack}</pre>
                      </>
                    ) : null}
                    <div style={{ fontSize: 12, opacity: 0.75 }}>
                      Route: {e.route || "—"} · First seen: {e.firstSeen} · Last seen: {e.lastSeen}
                    </div>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
