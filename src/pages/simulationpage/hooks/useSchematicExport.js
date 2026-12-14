import { useCallback, useRef } from "react";
import {
  COMPONENT_REGISTRY,
  LOCAL_PIN_DEFS,
  ensureEmulatorRegistry,
} from "../utils/componentRegistry";
import {
  groupWiresIntoNets,
  routeSchematicNets,
} from "../utils/schematicRouting";

/**
 * Schematic + viewer-export domain (see TopToolbox "Tool → Schematic View").
 *
 * Symbols come from the emulator catalog: every component folder ships a
 * schematic.ts next to its logic/UI code, exposing {width, height, pins, body}.
 * Pin ids/labels are always derived from that component's manifest.json. This
 * is a WIRING/VIEW diagram, not a SPICE netlist — no electrical behaviour is
 * asserted here. Custom components without a schematic.ts get a deterministic
 * rectangle + labelled pins derived from their manifest pins.
 *
 * Owns: generateSchematic (A4 SVG from components+wires+board),
 * downloadSchematicPng/Pdf. Filenames stay "schematic.png"/".svg".
 */
export function useSchematicExport({
  components,
  wires,
  board,
  setSchematicLoading,
  setSchematicDataUrl,
}) {
  const schematicSvgRef = useRef(null);

  const generateSchematic = useCallback(async () => {
    setSchematicLoading(true);
    setSchematicDataUrl(null);
    try {
      // The emulator package (and its schematic catalog) is lazy-loaded.
      await ensureEmulatorRegistry();

      const SW = 1122,
        SH = 794; // A4 landscape px
      const OM = 10,
        GL = 20,
        TH = 65; // outer-margin, grid-label, title height
      const FX1 = OM + GL,
        FY1 = OM + GL;
      const FX2 = SW - OM - GL,
        FY2 = SH - OM - GL - TH;
      const FW = FX2 - FX1,
        FH = FY2 - FY1;

      // ── SVG micro helpers ───────────────────────────────────────────────
      const esc = (v) =>
        String(v ?? "")
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;")
          .replace(/"/g, "&quot;")
          .replace(/'/g, "&#39;");
      const ln = (x1, y1, x2, y2, sw = 1.5, col = "#1a1a1a") =>
        `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${col}" stroke-width="${sw}"/>`;
      const bx = (x, y, w, h, fill = "white", sw = 1.5, rx = 0) =>
        `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}" fill="${fill}" stroke="#1a1a1a" stroke-width="${sw}"/>`;
      const tx = (
        x,
        y,
        t,
        sz = 9,
        anchor = "middle",
        bold = false,
        fill = "#1a1a1a",
        font = "monospace",
      ) =>
        `<text x="${x}" y="${y}" text-anchor="${anchor}" font-size="${sz}" font-family="${font}" ${bold ? 'font-weight="bold"' : ""} fill="${fill}">${esc(t)}</text>`;

      // ── Symbol catalog adapter ──────────────────────────────────────────
      // Each symbol definition is data shipped by the emulator component.
      const sides = ["left", "right", "top", "bottom"];
      const inferSide = (pin, w, h) => {
        if (sides.includes(pin.side)) return pin.side;
        const x = Number(pin.x ?? w / 2),
          y = Number(pin.y ?? h / 2);
        const d = [x, w - x, y, h - y];
        let best = 0;
        for (let i = 1; i < d.length; i++) if (d[i] < d[best]) best = i;
        return sides[best];
      };

      const adapt = (def, type) => {
        const width = Math.max(40, Number(def.width) || 100);
        const height = Math.max(30, Number(def.height) || 60);
        const pins = (Array.isArray(def.pins) ? def.pins : []).map((p) => ({
          id: String(p.id ?? ""),
          label: String(p.label ?? p.id ?? ""),
          x: Number(p.x) || 0,
          y: Number(p.y) || 0,
          side: inferSide(p, width, height),
        })).filter((p) => p.id);
        const rawBounds = def.bodyBounds;
        const bounds = rawBounds &&
          [rawBounds.x, rawBounds.y, rawBounds.w, rawBounds.h].every(Number.isFinite)
          ? {
              x: Number(rawBounds.x), y: Number(rawBounds.y),
              w: Number(rawBounds.w), h: Number(rawBounds.h),
            }
          : { x: 12, y: 12, w: Math.max(1, width - 24), h: Math.max(1, height - 24) };
        return {
          type,
          w: width,
          h: height,
          bodyBounds: bounds,
          refPrefix: String(def.refPrefix || "U"),
          pins,
          body: Array.isArray(def.body) ? def.body.join("") : String(def.body || ""),
        };
      };

      // Fallback for a custom component with no schematic.ts of its own.
      // Still deterministic and manifest-derived — never invented pin names.
      const makeFallback = (comp) => {
        const type = String(comp.type || "component");
        const manifestPins =
          COMPONENT_REGISTRY[type]?.manifest?.pins || LOCAL_PIN_DEFS[type] || [];
        const groups = { left: [], right: [], top: [], bottom: [] };
        manifestPins.forEach((p) => {
          const id = String(p?.id ?? "");
          if (!id) return;
          const x = Number(p.x ?? 0),
            y = Number(p.y ?? 0);
          const d = [x, (Number(COMPONENT_REGISTRY[type]?.manifest?.w) || 100) - x, y, (Number(COMPONENT_REGISTRY[type]?.manifest?.h) || 80) - y];
          let best = 0;
          for (let i = 1; i < d.length; i++) if (d[i] < d[best]) best = i;
          groups[sides[best]].push(id);
        });
        (Object.keys(groups)).forEach((s) => groups[s].sort());
        const maxPer = Math.max(1, ...sides.map((s) => groups[s].length));
        const w = Math.max(96, Math.min(180, 34 + Math.max(...sides.flatMap((s) => groups[s].map((id) => id.length)), 4) * 7));
        const h = Math.max(56, Math.min(260, maxPer * 11 + 26));
        const bounds = { x: 12, y: 12, w: w - 24, h: h - 24 };
        const pins = [];
        sides.forEach((side) => {
          groups[side].forEach((id, i) => {
            const t = 0.06 + (0.88 * (i + 1)) / (groups[side].length + 1);
            const x = side === "left" ? bounds.x
              : side === "right" ? bounds.x + bounds.w
              : bounds.x + t * bounds.w;
            const y = side === "top" ? bounds.y
              : side === "bottom" ? bounds.y + bounds.h
              : bounds.y + t * bounds.h;
            pins.push({
              id,
              label: id,
              side,
              x: Math.round(x * 100) / 100,
              y: Math.round(y * 100) / 100,
            });
          });
        });
        const label = COMPONENT_REGISTRY[type]?.manifest?.label || type;
        return {
          type,
          w,
          h,
          bodyBounds: bounds,
          refPrefix: "U",
          pins,
          body: [
            bx(12, 12, w - 24, h - 24),
            tx(w / 2, 28, "{{label}}", 9, "middle", true, "#1a1a1a", "sans-serif"),
            tx(w / 2, 10, "{{ref}}", 7, "middle", false, "#555"),
            tx(w / 2, h - 16, "{{type}}", 6, "middle", false, "#888"),
          ].join(""),
        };
      };

      // Pin label overlay. Highlighted with data-pin so the Schematic View
      // can be inspected/asserted in the DOM. Very wide pin headers are
      // sampled to keep the drawing legible (the full ids stay in the data).
      const pinLabelSvg = (sym) => {
        const grouped = { left: [], right: [], top: [], bottom: [] };
        sym.pins.forEach((p) => grouped[p.side]?.push(p));
        const b = sym.bodyBounds;
        return sides
          .map((side) => {
            const list = grouped[side];
            if (!list.length) return "";
            const step = Math.ceil(list.length / 24);
            const shown = list.filter((_, i) => i % step === 0);
            const labels = shown
              .map((p) => {
                const x = side === "left" ? b.x + 3 : side === "right" ? b.x + b.w - 3 : p.x;
                const y = side === "top" ? b.y + 11 : side === "bottom" ? b.y + b.h - 3 : p.y + 3;
                const anchor = side === "left" ? "start" : side === "right" ? "end" : "middle";
                return `<text data-pin="${esc(p.id)}" x="${x}" y="${y}" text-anchor="${anchor}" font-size="6.5" font-family="monospace" fill="#1a1a1a">${esc(p.label)}</text>`;
              })
              .join("");
            const extra =
              list.length > shown.length
                ? `<text x="${side === "left" ? b.x + 3 : side === "right" ? b.x + b.w - 3 : sym.w / 2}" y="${side === "bottom" ? b.y + b.h - 15 : b.y + b.h - 8}" text-anchor="${side === "right" ? "end" : "middle"}" font-size="6" fill="#888">+${list.length - shown.length} pins</text>`
                : "";
            return labels + extra;
          })
          .join("");
      };

      if (components.length === 0) {
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${SW}" height="${SH}" viewBox="0 0 ${SW} ${SH}"><rect width="${SW}" height="${SH}" fill="white"/><text x="${SW / 2}" y="${SH / 2}" text-anchor="middle" font-size="18" fill="#aaa" font-family="sans-serif">No components on canvas</text></svg>`;
        schematicSvgRef.current = svg;
        setSchematicDataUrl(
          `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(svg)))}`,
        );
        return;
      }

      // Assign reference designators (sorted left-to-right by canvas x).
      const sorted = [...components].sort((a, b) => a.x - b.x);
      const refCounts = {},
        compSymMap = {},
        compRefMap = {};
      sorted.forEach((c) => {
        const def = COMPONENT_REGISTRY[c.type]?.schematic;
        const sym = def ? adapt(def, c.type) : makeFallback(c);
        compSymMap[c.id] = sym;
        const pre = sym.refPrefix;
        refCounts[pre] = (refCounts[pre] || 0) + 1;
        compRefMap[c.id] = `${pre}${refCounts[pre]}`;
      });

      // Bounding box (canvas component centers)
      let mnX = 1e9,
        mnY = 1e9,
        mxX = -1e9,
        mxY = -1e9;
      components.forEach((c) => {
        const cx = c.x + (c.w || 60) / 2,
          cy = c.y + (c.h || 60) / 2;
        mnX = Math.min(mnX, cx);
        mnY = Math.min(mnY, cy);
        mxX = Math.max(mxX, cx);
        mxY = Math.max(mxY, cy);
      });

      // Shelf layout inside the drawing frame. Components keep their canvas
      // reading order (top-to-bottom, then left-to-right) but each symbol gets
      // a full routing channel around it — a scaled copy of a crowded canvas
      // can seal the gap between two component bodies and make wires collide.
      const MARGIN = 22, GAP_X = 28, GAP_Y = 34;
      const shelfOrder = [...components].sort((a, b) =>
        (a.y || 0) - (b.y || 0) || (a.x || 0) - (b.x || 0) || String(a.id).localeCompare(String(b.id)));
      const cPos = {};
      let cursorX = FX1 + MARGIN, cursorY = FY1 + MARGIN, rowH = 0;
      shelfOrder.forEach((c) => {
        const sym = compSymMap[c.id];
        if (cursorX > FX1 + MARGIN && cursorX + sym.w > FX2 - MARGIN) {
          cursorX = FX1 + MARGIN;
          cursorY += rowH + GAP_Y;
          rowH = 0;
        }
        cPos[c.id] = {
          x: Math.min(cursorX, FX2 - MARGIN - sym.w),
          y: Math.min(cursorY, FY2 - MARGIN - sym.h),
        };
        cursorX += sym.w + GAP_X;
        rowH = Math.max(rowH, sym.h);
      });
      // Centre the packed diagram in the drawing frame.
      const extents = components.map((c) => {
        const s = compSymMap[c.id], p = cPos[c.id];
        return { x1: p.x, y1: p.y, x2: p.x + s.w, y2: p.y + s.h };
      });
      const bx1 = Math.min(...extents.map((e) => e.x1)), by1 = Math.min(...extents.map((e) => e.y1));
      const bx2 = Math.max(...extents.map((e) => e.x2)), by2 = Math.max(...extents.map((e) => e.y2));
      const dx = FX1 + (FW - (bx2 - bx1)) / 2 - bx1;
      const dy = FY1 + (FH - (by2 - by1)) / 2 - by1;
      components.forEach((c) => {
        const s = compSymMap[c.id], p = cPos[c.id];
        p.x = Math.max(FX1 + 2, Math.min(FX2 - 2 - s.w, p.x + dx));
        p.y = Math.max(FY1 + 2, Math.min(FY2 - 2 - s.h, p.y + dy));
      });

      // World-space pin coords + body obstacles for the orthogonal router.
      const r2 = (n) => Math.round(Number(n) * 100) / 100;
      const pinWorld = {};
      const obstacles = [];
      components.forEach((c) => {
        const sym = compSymMap[c.id], pos = cPos[c.id];
        pos.x = r2(pos.x); pos.y = r2(pos.y);
        const b = sym.bodyBounds;
        obstacles.push({
          id: c.id,
          x: r2(pos.x + b.x), y: r2(pos.y + b.y),
          w: r2(b.w), h: r2(b.h),
        });
        sym.pins.forEach((p) => {
          pinWorld[`${c.id}:${p.id}`] = {
            x: r2(pos.x + p.x), y: r2(pos.y + p.y),
            side: p.side, compId: c.id, pinId: p.id,
          };
        });
      });

      const nets = groupWiresIntoNets(wires);
      const routed = routeSchematicNets({
        nets,
        pinWorld,
        obstacles,
        frame: { x1: FX1, y1: FY1, x2: FX2, y2: FY2 },
      });

      // Net labels: try a few positions along the longest wire run and keep
      // the first one clear of component bodies, frame edges and other labels.
      // The white plate drawn behind each label keeps it readable over wires.
      const pathByNet = new Map(routed.paths.map((p) => [p.net, p]));
      const labelBoxes = [];
      const boxOf = (l) => {
        const bw = 12 + l.text.length * 6;
        return {
          x: l.anchor === "start" ? l.x - 2
            : l.anchor === "end" ? l.x - bw + 2 : l.x - bw / 2,
          y: l.y - 9, w: bw, h: 11,
        };
      };
      const clear = (box) =>
        box.x >= FX1 && box.y >= FY1 && box.x + box.w <= FX2 && box.y + box.h <= FY2 &&
        !obstacles.some((b) =>
          box.x < b.x + b.w + 2 && box.x + box.w > b.x - 2 &&
          box.y < b.y + b.h + 2 && box.y + box.h > b.y - 2) &&
        !labelBoxes.some((o) =>
          box.x < o.x + o.w + 3 && box.x + box.w > o.x - 3 &&
          box.y < o.y + o.h + 2 && box.y + o.h > o.y - 2);
      routed.labels.forEach((l) => {
        const path = pathByNet.get(l.net);
        const original = { x: l.x, y: l.y, anchor: l.anchor };
        const candidates = [];
        (path?.segments || []).forEach((s) => {
          if (Math.abs(s.y1 - s.y2) < 0.01) {
            [0.15, 0.5, 0.85].forEach((t) => {
              const x = s.x1 + (s.x2 - s.x1) * t;
              [-6, 14, -22, 30].forEach((dy) =>
                candidates.push({ x, y: s.y1 + dy, anchor: "middle" }));
            });
          } else {
            [0.15, 0.5, 0.85].forEach((t) => {
              const y = s.y1 + (s.y2 - s.y1) * t;
              [7, -7, 17, -17].forEach((dx) =>
                candidates.push({ x: s.x1 + dx, y, anchor: dx > 0 ? "start" : "end" }));
            });
          }
        });
        let chosen = candidates
          .map((c) => ({ ...l, ...c }))
          .find((c) => clear(boxOf(c)));
        if (!chosen) {
          // Last resort: nearest free slot in the drawing frame.
          let best = null, bestDist = Infinity;
          for (let x = FX1 + 20; x <= FX2 - 40; x += 22) {
            for (let y = FY1 + 20; y <= FY2 - 20; y += 18) {
              const c = { x, y, anchor: "middle" };
              if (!clear(boxOf({ ...l, ...c }))) continue;
              const d = Math.abs(x - original.x) + Math.abs(y - original.y);
              if (d < bestDist) { bestDist = d; best = c; }
            }
          }
          chosen = best ? { ...l, ...best } : { ...l, ...original };
        }
        l.x = chosen.x; l.y = chosen.y; l.anchor = chosen.anchor;
        if (path) path.label = { x: l.x, y: l.y, anchor: l.anchor };
        labelBoxes.push(boxOf(l));
      });

      // ── Components SVG ────────────────────────────────────────────────────
      const compsSVG = components
        .map((c) => {
          const sym = compSymMap[c.id];
          const pos = cPos[c.id];
          const ref = compRefMap[c.id];
          const body = sym.body.replace(/\{\{ref\}\}/g, esc(ref))
            .replace(/\{\{label\}\}/g, esc(c.label || c.name || COMPONENT_REGISTRY[c.type]?.manifest?.label || sym.type))
            .replace(/\{\{type\}\}/g, esc(sym.type))
            .replace(/\{\{value\}\}/g, esc(c.attrs?.value ?? COMPONENT_REGISTRY[c.type]?.manifest?.attrs?.value ?? ""));
          return `<g class="comp" id="${esc(c.id)}" data-symbol-type="${esc(c.type)}"><g transform="translate(${pos.x.toFixed(1)},${pos.y.toFixed(1)})">${body}${pinLabelSvg(sym)}</g></g>`;
        })
        .join("\n");

      // ── Wires SVG (orthogonal Manhattan routing) ──────────────────────────
      const wiresSVG = routed.paths
        .map((route) => {
          const lines = route.segments
            .map((s) =>
              `<line class="wire-segment" data-net="${route.net}" x1="${s.x1}" y1="${s.y1}" x2="${s.x2}" y2="${s.y2}" stroke="#1a1a1a" stroke-width="1.5" stroke-linecap="round"/>`)
            .join("\n    ");
          return `<g class="net" data-net="${route.net}" data-nodes="${esc(route.nodes.join("|"))}" data-pin-start="${route.start}" data-pin-end="${route.end}">\n    ${lines}\n  </g>`;
        })
        .join("\n");

      // A wire "hop" marks a last-resort crossing of two different nets:
      // the horizontal wire arcs over the vertical one with no junction dot.
      const hopSVG = routed.hops
        .map((h) =>
          `<g class="wire-hop" data-net="${h.net}" data-wire-hop="true">` +
          `<circle cx="${h.x}" cy="${h.y}" r="3.2" fill="white"/>` +
          `<path d="M${h.x - 3.5},${h.y} A3.5,3.5 0 0 1 ${h.x + 3.5},${h.y}" fill="none" stroke="#1a1a1a" stroke-width="1.5"/>` +
          `</g>`)
        .join("\n");

      const junctionSVG = routed.junctions
        .map((j) =>
          `<circle class="junction" data-net="${j.net}" data-junction="true" cx="${j.x}" cy="${j.y}" r="3" fill="#1a1a1a"/>`)
        .join("\n");

      const netLabelSVG = routed.labels
        .map((l) => {
          const bw = 12 + l.text.length * 6;
          const bx0 = l.anchor === "start" ? l.x - 2
            : l.anchor === "end" ? l.x - bw + 2 : l.x - bw / 2;
          return `<g class="net-label-group" data-net-label-group="${l.net}" data-pin-count="${l.count}">` +
            `<rect x="${bx0}" y="${l.y - 9}" width="${bw}" height="11" fill="white"/>` +
            `<text class="net-label" data-net-label="${l.net}" x="${l.x}" y="${l.y}" text-anchor="${l.anchor}" font-size="8" font-family="monospace" font-weight="bold" fill="#1a1a1a">${esc(l.text)}</text></g>`;
        })
        .join("\n");

      // Inspectable geometry for the routing proof (zero-opacity markers).
      const pinNodesSVG = components
        .flatMap((c) => compSymMap[c.id].pins.map((p) => {
          const node = pinWorld[`${c.id}:${p.id}`];
          return `<circle class="pin-node" data-pin-node="${esc(`${c.id}:${p.id}`)}" cx="${node.x}" cy="${node.y}" r="1.2" fill="#1a1a1a"/>`;
        }))
        .join("\n");
      const bodyBoundsSVG = obstacles
        .map((o) =>
          `<rect class="body-bounds" data-body-bounds="${esc(o.id)}" x="${o.x}" y="${o.y}" width="${o.w}" height="${o.h}" fill="none" stroke="none" opacity="0"/>`)
        .join("\n");

      // ── Border + grid coordinates ─────────────────────────────────────────
      const GCOLS = 6,
        GROWS = 4,
        GRL = ["A", "B", "C", "D"];
      const cStep = FW / GCOLS,
        rStep = FH / GROWS;
      let borderSVG = `
        <rect x="${OM}" y="${OM}" width="${SW - OM * 2}" height="${SH - OM * 2}" fill="none" stroke="#cc0000" stroke-width="1.2"/>
        <rect x="${FX1}" y="${FY1}" width="${FW}" height="${FH}" fill="none" stroke="#cc0000" stroke-width="2"/>
      `;
      for (let c = 1; c < GCOLS; c++) {
        const gx = FX1 + c * cStep;
        borderSVG += `${ln(gx, FY1, gx, FY1 - 3, 0.5, "#777")}${ln(gx, FY2, gx, FY2 + 3, 0.5, "#777")}`;
      }
      for (let r = 1; r < GROWS; r++) {
        const gy = FY1 + r * rStep;
        borderSVG += `${ln(FX1, gy, FX1 - 3, gy, 0.5, "#777")}${ln(FX2, gy, FX2 + 3, gy, 0.5, "#777")}`;
      }
      for (let c = 0; c < GCOLS; c++) {
        const cx = FX1 + c * cStep + cStep / 2;
        borderSVG += tx(cx, FY1 - 5, c + 1, 8, "middle", false, "#444", "sans-serif");
        borderSVG += tx(cx, FY2 + 14, c + 1, 8, "middle", false, "#444", "sans-serif");
      }
      for (let r = 0; r < GROWS; r++) {
        const ry = FY1 + r * rStep + rStep / 2 + 4;
        borderSVG += tx(FX1 - 5, ry, GRL[r], 8, "end", false, "#444", "sans-serif");
        borderSVG += tx(FX2 + 5, ry, GRL[r], 8, "start", false, "#444", "sans-serif");
      }

      // ── Title block ───────────────────────────────────────────────────────
      const TBY = FY2,
        TBH2 = SH - OM - GL - FY2,
        divW = FW / 3;
      const boardLabel =
        board === "arduino_uno"
          ? "Arduino Uno"
          : board === "pico"
            ? "Raspberry Pi Pico"
            : board === "pi3" || board === "pi4" || board === "pi5"
              ? `Raspberry Pi ${String(board).slice(2)}`
              : "ESP32";
      const dateStr = new Date().toISOString().slice(0, 10);
      borderSVG += `
        <rect x="${FX1}" y="${TBY}" width="${FW}" height="${TBH2}" fill="white" stroke="#cc0000" stroke-width="1"/>
        <line x1="${FX1 + divW}" y1="${TBY}" x2="${FX1 + divW}" y2="${TBY + TBH2}" stroke="#bbb" stroke-width="0.5"/>
        <line x1="${FX1 + divW * 2}" y1="${TBY}" x2="${FX1 + divW * 2}" y2="${TBY + TBH2}" stroke="#bbb" stroke-width="0.5"/>
        <text x="${FX1 + 10}" y="${TBY + TBH2 / 2 + 4}" font-size="9" font-family="sans-serif" fill="#666">Made with OpenHW Studio</text>
        <text x="${FX1 + 10}" y="${TBY + TBH2 - 4}" font-size="6" font-family="sans-serif" fill="#999">Wiring view — not a SPICE netlist</text>
        <text x="${FX1 + divW * 1.5}" y="${TBY + TBH2 / 2 - 4}" text-anchor="middle" font-size="10" font-weight="bold" font-family="sans-serif" fill="#1a1a1a">Board: ${esc(boardLabel)}</text>
        <text x="${FX1 + divW * 1.5}" y="${TBY + TBH2 / 2 + 10}" text-anchor="middle" font-size="8" font-family="sans-serif" fill="#555">${components.length} components · ${wires.length} wires · ${routed.stats.segments} orthogonal segments</text>
        <text x="${FX1 + divW * 2.5}" y="${TBY + TBH2 / 2 + 4}" text-anchor="middle" font-size="9" font-family="sans-serif" fill="#444">${dateStr}</text>
        <text x="${FX1 + divW}" y="${TBY + 8}" font-size="6" font-family="sans-serif" fill="#aaa">TITLE</text>
        <text x="${FX1 + divW * 2}" y="${TBY + 8}" font-size="6" font-family="sans-serif" fill="#aaa">DATE</text>
      `;

      // ── Assemble SVG ───────────────────────────────────────────────────────
      const svgStr = `<svg xmlns="http://www.w3.org/2000/svg" width="${SW}" height="${SH}" viewBox="0 0 ${SW} ${SH}">
  <rect width="${SW}" height="${SH}" fill="white"/>
  ${borderSVG}
  <g id="wires" stroke-linecap="round" stroke-linejoin="round" data-unrouted="${routed.stats.unrouted}" data-overlaps="${routed.stats.overlaps}" data-crossings="${routed.stats.crossings}" data-point-crossings="${routed.stats.pointCrossings}" data-grid="${esc(routed.stats.grid)}" data-failures="${esc((routed.stats.failures || []).join('|'))}">${wiresSVG}</g>
  <g id="wire-hops">${hopSVG}</g>
  <g id="junctions">${junctionSVG}</g>
  <g id="net-labels">${netLabelSVG}</g>
  <g id="components">${compsSVG}</g>
  <g id="pin-nodes">${pinNodesSVG}</g>
  <g id="body-bounds">${bodyBoundsSVG}</g>
</svg>`;

      schematicSvgRef.current = svgStr;
      const b64 = btoa(unescape(encodeURIComponent(svgStr)));
      setSchematicDataUrl(`data:image/svg+xml;base64,${b64}`);
    } catch (err) {
      console.error("[Schematic]", err);
    } finally {
      setSchematicLoading(false);
    }
  }, [components, wires, board]);

  const downloadSchematicPng = useCallback(() => {
    const svgStr = schematicSvgRef.current;
    if (!svgStr) return;
    const blob = new Blob([svgStr], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = 2244;
      canvas.height = 1588; // 2x high-res
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "white";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      const a = document.createElement("a");
      a.href = canvas.toDataURL("image/png", 0.95);
      a.download = "schematic.png";
      a.click();
    };
    img.onerror = () => {
      // Fallback: download SVG
      const a = document.createElement("a");
      a.href = url;
      a.download = "schematic.svg";
      a.click();
    };
    img.src = url;
  }, []);

  const downloadSchematicPdf = useCallback(() => {
    const svgStr = schematicSvgRef.current;
    if (!svgStr) return;
    const win = window.open("", "_blank");
    if (!win) return;
    win.document.write(
      `<html><head><title>Schematic</title>` +
      `<style>@page{margin:0;size:A4 landscape}body{margin:0;padding:0}svg{width:100%;height:auto;display:block}</style></head>` +
      `<body>${svgStr}<script>window.onload=function(){window.print();window.onafterprint=function(){window.close();};}<\/script></body></html>`,
    );
    win.document.close();
  }, []);

  return {
    schematicSvgRef,
    generateSchematic,
    downloadSchematicPng,
    downloadSchematicPdf,
  };
}
