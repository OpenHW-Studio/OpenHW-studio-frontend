/**
 * Deterministic orthogonal (Manhattan) routing for the Schematic View.
 *
 * Pure data transform: it never touches the canvas renderer. Inputs are the
 * schematic wires, each component's body rectangle and its pin world coords;
 * output is a list of horizontal/vertical segments, junction dots and net
 * labels for the generated A4 SVG.
 *
 * Strategy: build nets with union-find, give every pin a short outward stub
 * (so the first segment always leaves the body through its pin edge), then
 * connect all stubs to a single vertical or horizontal trunk candidate. The
 * candidate with the fewest body crossings and the shortest total length wins.
 * More than two pins on a net produce junction dots where branches meet the
 * trunk.
 */

const EPS = 0.01;
const STUB = 14;
const fmt = (n) => Math.round(Number(n) * 100) / 100;
const key = (x, y) => `${fmt(x)},${fmt(y)}`;

export function groupWiresIntoNets(wires) {
  const parent = new Map();
  const nodes = new Set();
  const parse = (endpoint) => {
    const s = String(endpoint ?? "");
    const i = s.indexOf(":");
    return i < 0 ? { compId: s, pinId: "" } : { compId: s.slice(0, i), pinId: s.slice(i + 1) };
  };
  const add = (endpoint) => {
    const node = parse(endpoint);
    const k = `${node.compId}:${node.pinId}`;
    nodes.add(k);
    if (!parent.has(k)) parent.set(k, k);
    return k;
  };
  const find = (k) => {
    let root = k;
    while (parent.get(root) !== root) root = parent.get(root);
    while (parent.get(k) !== root) { const next = parent.get(k); parent.set(k, root); k = next; }
    return root;
  };
  const union = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(rb, ra); };

  (Array.isArray(wires) ? wires : []).forEach((w) => {
    const a = add(w?.from), b = add(w?.to);
    if (a && b) union(a, b);
  });

  const groups = new Map();
  nodes.forEach((k) => {
    const root = find(k);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push({ key: k, ...parse(k) });
  });
  return [...groups.entries()]
    .map(([root, list], i) => ({ id: i + 1, root, nodes: list.sort((a, b) => a.key.localeCompare(b.key)) }))
    .filter((net) => net.nodes.length > 1);
}

const outwardStub = (p) => {
  const x = Number(p.x), y = Number(p.y);
  switch (p.side) {
    case "right": return { ...p, sx: fmt(x + STUB), sy: fmt(y) };
    case "top": return { ...p, sx: fmt(x), sy: fmt(y - STUB) };
    case "bottom": return { ...p, sx: fmt(x), sy: fmt(y + STUB) };
    default: return { ...p, sx: fmt(x - STUB), sy: fmt(y) };
  }
};

const seg = (x1, y1, x2, y2) => ({
  x1: fmt(x1), y1: fmt(y1), x2: fmt(x2), y2: fmt(y2),
});
const isZero = (s) => Math.abs(s.x1 - s.x2) < EPS && Math.abs(s.y1 - s.y2) < EPS;

/** Strict interior intersection — touching a body edge is allowed. */
export function segmentCrossesBody(s, b) {
  const bx2 = b.x + b.w, by2 = b.y + b.h;
  if (Math.abs(s.y1 - s.y2) < EPS) {
    return s.y > b.y + EPS && s.y < by2 - EPS &&
      Math.max(s.x1, s.x2) > b.x + EPS && Math.min(s.x1, s.x2) < bx2 - EPS;
  }
  return s.x > b.x + EPS && s.x < bx2 - EPS &&
    Math.max(s.y1, s.y2) > b.y + EPS && Math.min(s.y1, s.y2) < by2 - EPS;
}

function buildVertical(stubs, X) {
  const segments = [];
  stubs.forEach((s) => {
    segments.push(seg(s.x, s.y, s.sx, s.sy));
    if (Math.abs(s.sx - X) > EPS) segments.push(seg(s.sx, s.sy, X, s.sy));
  });
  const lo = Math.min(...stubs.map((s) => s.sy));
  const hi = Math.max(...stubs.map((s) => s.sy));
  if (hi - lo > EPS) segments.push(seg(X, lo, X, hi));
  return {
    segments: segments.filter((s) => !isZero(s)),
    junctions: stubs.map((s) => ({ x: fmt(X), y: fmt(s.sy) })),
    trunk: { x: fmt(X), y1: fmt(lo), y2: fmt(hi), orientation: "vertical" },
  };
}

function buildHorizontal(stubs, Y) {
  const segments = [];
  stubs.forEach((s) => {
    segments.push(seg(s.x, s.y, s.sx, s.sy));
    if (Math.abs(s.sy - Y) > EPS) segments.push(seg(s.sx, s.sy, s.sx, Y));
  });
  const lo = Math.min(...stubs.map((s) => s.sx));
  const hi = Math.max(...stubs.map((s) => s.sx));
  if (hi - lo > EPS) segments.push(seg(lo, Y, hi, Y));
  return {
    segments: segments.filter((s) => !isZero(s)),
    junctions: stubs.map((s) => ({ x: fmt(s.sx), y: fmt(Y) })),
    trunk: { y: fmt(Y), x1: fmt(lo), x2: fmt(hi), orientation: "horizontal" },
  };
}

function candidates(values, min, max) {
  const set = new Set(values.map(fmt));
  const sorted = [...set].sort((a, b) => a - b);
  for (let i = 0; i < sorted.length - 1; i++) set.add(fmt((sorted[i] + sorted[i + 1]) / 2));
  const mid = sorted[Math.floor(sorted.length / 2)];
  [-30, -18, 18, 30].forEach((d) => set.add(fmt(mid + d)));
  return [...set].filter((v) => v >= min && v <= max);
}

function score(route, obstacles) {
  let crossings = 0, length = 0;
  route.segments.forEach((s) => {
    length += Math.abs(s.x2 - s.x1) + Math.abs(s.y2 - s.y1);
    obstacles.forEach((b) => { if (segmentCrossesBody(s, b)) crossings++; });
  });
  // A bend costs a little; crossing a body costs a lot.
  return crossings * 10000 + length + route.segments.length * 2;
}

function dedupeJunctions(points) {
  const seen = new Set();
  return points.filter((p) => {
    const k = key(p.x, p.y);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

export function routeSchematicNets({ nets, pinWorld, obstacles = [], frame }) {
  const paths = [], junctions = [], labels = [];
  const stats = { nets: nets.length, segments: 0, crossings: 0, junctions: 0 };

  nets.forEach((net) => {
    const pins = net.nodes.map((n) => pinWorld[n.key]).filter(Boolean);
    if (pins.length < 2) return;
    const stubs = pins.map(outwardStub);
    const minX = frame ? frame.x1 + 4 : -1e9;
    const maxX = frame ? frame.x2 - 4 : 1e9;
    const minY = frame ? frame.y1 + 4 : -1e9;
    const maxY = frame ? frame.y2 - 4 : 1e9;
    const trials = [
      ...candidates(stubs.map((s) => s.sx), minX, maxX).map((x) => buildVertical(stubs, x)),
      ...candidates(stubs.map((s) => s.sy), minY, maxY).map((y) => buildHorizontal(stubs, y)),
    ];
    if (!trials.length) return;
    const best = trials.reduce((a, b) => (score(b, obstacles) < score(a, obstacles) ? b : a));
    const netId = `N${net.id}`;
    const starts = pins.map((p) => key(p.x, p.y));
    const labelPos = best.trunk.orientation === "vertical"
      ? { x: best.trunk.x + 7, y: fmt((best.trunk.y1 + best.trunk.y2) / 2 - 6), anchor: "start" }
      : { x: fmt((best.trunk.x1 + best.trunk.x2) / 2), y: best.trunk.y - 6, anchor: "middle" };

    paths.push({
      net: netId,
      nodes: net.nodes.map((n) => n.key),
      start: starts[0],
      end: starts[starts.length - 1],
      segments: best.segments,
      trunk: best.trunk,
      label: labelPos,
    });
    if (pins.length > 2) {
      dedupeJunctions(best.junctions).forEach((j) => junctions.push({ net: netId, ...j }));
    }
    labels.push({ net: netId, ...labelPos, text: netId, count: pins.length });
    stats.segments += best.segments.length;
    stats.crossings += best.segments.reduce((n, s) => n + obstacles.filter((b) => segmentCrossesBody(s, b)).length, 0);
  });
  stats.junctions = junctions.length;
  return { paths, junctions, labels, stats };
}
