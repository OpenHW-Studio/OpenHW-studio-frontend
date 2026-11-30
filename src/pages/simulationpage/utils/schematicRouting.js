/**
 * Deterministic orthogonal (Manhattan) routing for the Schematic View.
 *
 * Pure data transform: it never touches the canvas renderer. Inputs are the
 * schematic wires, each component's body rectangle and its pin world coords;
 * output is a list of horizontal/vertical segments, junction dots and net
 * labels for the generated A4 SVG.
 *
 * Algorithm (EDA maze routing, see docs/schematic-view.md):
 *  1. Union-find groups wires into nets.
 *  2. A sparse Hanan grid is built from pin escape points, body edges and
 *     frame edges, with half/quarter channels in wide gaps. Every terminal
 *     and obstacle boundary therefore lies on a grid line.
 *  3. Nets are routed hardest-first (most pins, then largest bounding box).
 *     Each pin gets a fixed outward stub; subsequent pins are attached to the
 *     net's existing tree with an A* maze search (Manhattan heuristic, bend
 *     penalty). Grid nodes and edges already used by another net are blocked,
 *     so two different nets can never share a trunk, cross, or overlap.
 *  4. Segments are de-duplicated, split at branch points for junction dots,
 *     then merged into maximal collinear runs for the SVG.
 *
 * If a tight clearance leaves a net unroutable the whole pass is retried with
 * a smaller clearance, then with zero clearance, before giving up. The result
 * is deterministic for identical inputs.
 */

const EPS = 0.01;
const STUB = 16;
/** Escape lengths tried in order when a pin's first channel is sealed. */
const ESCAPES = [16, 26, 38, 54, 72];
const MAX_COORDS = 240;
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

const outwardStub = (p, distance = STUB) => {
  const x = Number(p.x), y = Number(p.y);
  switch (p.side) {
    case "right": return { x: fmt(x + distance), y: fmt(y) };
    case "top": return { x: fmt(x), y: fmt(y - distance) };
    case "bottom": return { x: fmt(x), y: fmt(y + distance) };
    default: return { x: fmt(x - distance), y: fmt(y) };
  }
};

const seg = (x1, y1, x2, y2) => ({
  x1: fmt(x1), y1: fmt(y1), x2: fmt(x2), y2: fmt(y2),
});
const isZero = (s) => Math.abs(s.x1 - s.x2) < EPS && Math.abs(s.y1 - s.y2) < EPS;
const horiz = (s) => Math.abs(s.y1 - s.y2) < EPS;
const vert = (s) => Math.abs(s.x1 - s.x2) < EPS;

/** Strict interior intersection — touching a body edge is allowed. */
export function segmentCrossesBody(s, b) {
  const bx2 = b.x + b.w, by2 = b.y + b.h;
  if (horiz(s)) {
    return s.y > b.y + EPS && s.y < by2 - EPS &&
      Math.max(s.x1, s.x2) > b.x + EPS && Math.min(s.x1, s.x2) < bx2 - EPS;
  }
  return s.x > b.x + EPS && s.x < bx2 - EPS &&
    Math.max(s.y1, s.y2) > b.y + EPS && Math.min(s.y1, s.y2) < by2 - EPS;
}

const inflate = (b, c) => ({
  x: b.x - c, y: b.y - c, w: b.w + 2 * c, h: b.h + 2 * c,
});

/** Sparse Hanan grid: terminals + obstacle boundaries + channels. */
function buildAxis(raw, min, max, terminals) {
  const lo = Math.min(min, ...raw) - 1;
  const hi = Math.max(max, ...raw) + 1;
  const base = new Set([fmt(lo), fmt(hi)]);
  raw.forEach((v) => { if (Number.isFinite(v)) base.add(fmt(v)); });
  const sorted = [...base].sort((a, b) => a - b);
  const expanded = new Set(sorted);
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i], b = sorted[i + 1], gap = b - a;
    if (gap > 14) expanded.add(fmt(a + gap / 2));
    if (gap > 34) { expanded.add(fmt(a + gap * 0.25)); expanded.add(fmt(a + gap * 0.75)); }
  }
  let values = [...expanded].sort((a, b) => a - b);
  if (values.length > MAX_COORDS) {
    // Keep every terminal/obstacle coordinate; thin out only channel lines.
    const keep = new Set(terminals.map(fmt));
    const step = Math.ceil(values.length / MAX_COORDS);
    values = values.filter((v, i) => keep.has(v) || i % step === 0 || i === values.length - 1);
  }
  return values.filter((v) => v >= lo - EPS && v <= hi + EPS);
}

/** Tiny binary min-heap, ordered by f then h then insertion (deterministic). */
class MinHeap {
  constructor() { this.a = []; }
  get size() { return this.a.length; }
  push(item) {
    const a = this.a;
    a.push(item);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.less(a[i], a[p])) { [a[i], a[p]] = [a[p], a[i]]; i = p; }
      else break;
    }
  }
  pop() {
    const a = this.a;
    const top = a[0], last = a.pop();
    if (a.length) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1, r = l + 1;
        let m = i;
        if (l < a.length && this.less(a[l], a[m])) m = l;
        if (r < a.length && this.less(a[r], a[m])) m = r;
        if (m === i) break;
        [a[i], a[m]] = [a[m], a[i]];
        i = m;
      }
    }
    return top;
  }
  less(a, b) {
    return a.f < b.f || (a.f === b.f && (a.h < b.h || (a.h === b.h && a.seq < b.seq)));
  }
}

function routePass({ nets, pinWorld, obstacles, frame, clearance, orderMode = 0 }) {
  const pinsByNet = nets
    .map((net) => ({
      net,
      pins: net.nodes.map((n) => ({ node: n.key, ...(pinWorld[n.key] || {}) })).filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y)),
    }))
    .filter((entry) => entry.pins.length > 1);

  const rawX = [frame.x1 + 4, frame.x2 - 4];
  const rawY = [frame.y1 + 4, frame.y2 - 4];
  const inflated = obstacles.map((b) => inflate(b, clearance));
  obstacles.forEach((b, i) => {
    rawX.push(b.x, b.x + b.w, inflated[i].x, inflated[i].x + inflated[i].w);
    rawY.push(b.y, b.y + b.h, inflated[i].y, inflated[i].y + inflated[i].h);
  });
  pinsByNet.forEach(({ pins }) => pins.forEach((p) => {
    [p.x].forEach((v) => rawX.push(v));
    [p.y].forEach((v) => rawY.push(v));
    ESCAPES.forEach((d) => {
      const s = outwardStub(p, d);
      rawX.push(s.x); rawY.push(s.y);
    });
  }));

  const xs = buildAxis(rawX, frame.x1 + 4, frame.x2 - 4, rawX);
  const ys = buildAxis(rawY, frame.y1 + 4, frame.y2 - 4, rawY);
  const xIndex = new Map(xs.map((v, i) => [fmt(v), i]));
  const yIndex = new Map(ys.map((v, i) => [fmt(v), i]));
  const nx = xs.length, ny = ys.length;
  const nodeKey = (ix, iy) => `${ix},${iy}`;
  const nodeOf = (x, y) => {
    const ix = xIndex.get(fmt(x)), iy = yIndex.get(fmt(y));
    return ix === undefined || iy === undefined ? null : nodeKey(ix, iy);
  };
  const coordOf = (k) => {
    const [ix, iy] = k.split(",").map(Number);
    return { x: xs[ix], y: ys[iy] };
  };
  /** All grid nodes on a straight run between two grid nodes (inclusive). */
  const spanNodes = (a, b) => {
    if (!a || !b || a === b) return [];
    const [ax, ay] = a.split(",").map(Number);
    const [bx, by] = b.split(",").map(Number);
    if (ax !== bx && ay !== by) return [a, b];
    const out = [];
    if (ax === bx) {
      const step = ay < by ? 1 : -1;
      for (let y = ay; ; y += step) { out.push(nodeKey(ax, y)); if (y === by) break; }
    } else {
      const step = ax < bx ? 1 : -1;
      for (let x = ax; ; x += step) { out.push(nodeKey(x, ay)); if (x === bx) break; }
    }
    return out;
  };
  const blockedNode = new Set();
  for (let iy = 0; iy < ny; iy++) for (let ix = 0; ix < nx; ix++) {
    const x = xs[ix], y = ys[iy];
    // Hard obstacles are the real drawn bodies. Inflated copies only shape
    // the grid; inflating the *blocked* area can seal the narrow escape
    // channel between two adjacent component bodies.
    if (obstacles.some((b) => x > b.x + EPS && x < b.x + b.w - EPS && y > b.y + EPS && y < b.y + b.h - EPS)) {
      blockedNode.add(nodeKey(ix, iy));
    }
  }
  const crossCache = new Map();
  const edgeBlocked = (a, b) => {
    const ek = a < b ? `${a}|${b}` : `${b}|${a}`;
    if (crossCache.has(ek)) return crossCache.get(ek);
    const p = coordOf(a), q = coordOf(b);
    const bad = obstacles.some((r) => segmentCrossesBody(seg(p.x, p.y, q.x, q.y), r));
    crossCache.set(ek, bad);
    return bad;
  };

  // edgeOwner forbids sharing a track outright. A different net may cross an
  // occupied grid node only as a last resort (expensive, no junction dot) —
  // the conventional schematic "crossing without a dot" — but never a branch
  // point of another net.
  const nodeOwner = new Map();
  const edgeOwner = new Map();
  const junctionNodes = new Set();
  const occupyNode = (k, id) => { if (k && !nodeOwner.has(k)) nodeOwner.set(k, id); };
  const occupyEdge = (a, b, id) => {
    if (!a || !b || a === b) return;
    const ek = a < b ? `${a}|${b}` : `${b}|${a}`;
    if (!edgeOwner.has(ek)) edgeOwner.set(ek, id);
  };
  // Terminal escape points are reserved before any search: an earlier net
  // must never block a later pin's start/goal (maze-router terminal guarding).
  // A pin whose 16px escape lands in a sealed gap tries progressively longer
  // escapes until it finds a channel with an open neighbour.
  const escapes = new Map();
  pinsByNet.forEach(({ net, pins }) => {
    pins.forEach((p) => occupyNode(nodeOf(p.x, p.y), `N${net.id}`));
  });
  pinsByNet.forEach(({ net, pins }) => {
    pins.forEach((p) => {
      const id = `N${net.id}`;
      let chosen = null;
      for (const d of ESCAPES) {
        const s = outwardStub(p, d);
        const k = nodeOf(s.x, s.y);
        if (!k || blockedNode.has(k)) continue;
        const owner = nodeOwner.get(k);
        if (owner !== undefined && owner !== id) continue;
        const { x, y } = coordOf(k);
        const [ix, iy] = k.split(",").map(Number);
        const open = [[ix - 1, iy], [ix + 1, iy], [ix, iy - 1], [ix, iy + 1]]
          .some(([jx, jy]) => {
            if (jx < 0 || jy < 0 || jx >= nx || jy >= ny) return false;
            const nk = nodeKey(jx, jy);
            if (blockedNode.has(nk)) return false;
            const no = nodeOwner.get(nk);
            return no === undefined || no === id;
          });
        if (!open) continue;
        chosen = { ...s, node: k };
        break;
      }
      if (!chosen) {
        const s = outwardStub(p, STUB);
        const k = nodeOf(s.x, s.y);
        chosen = { ...s, node: k };
      }
      if (chosen.node) occupyNode(chosen.node, id);
      escapes.set(p.node, chosen);
    });
  });

  let searchDebug = "";
  /** A* from a pin stub to any node of the net's current tree. */
  function astar(start, goals, id) {
    searchDebug = "";
    if (!start || !goals.size) { searchDebug = "no-goals"; return null; }
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    const goalSet = new Set(goals);
    goalSet.delete(start);
    if (!goalSet.size) { searchDebug = "goal-is-start"; return null; }
    goalSet.forEach((k) => {
      const { x, y } = coordOf(k);
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    });
    const hOf = (k) => {
      const { x, y } = coordOf(k);
      return Math.max(0, minX - x) + Math.max(0, x - maxX) +
        Math.max(0, minY - y) + Math.max(0, y - maxY);
    };
    const heap = new MinHeap();
    const came = new Map();
    const g = new Map([[start, 0]]);
    const startH = hOf(start);
    heap.push({ k: start, f: startH, h: startH, dir: -1, seq: 0 });
    let seq = 1;
    let expansions = 0;
    while (heap.size && expansions++ < 40000) {
      const cur = heap.pop();
      if (goalSet.has(cur.k)) {
        const path = [cur.k];
        let k = cur.k;
        while (came.has(k)) { k = came.get(k); path.push(k); }
        return path.reverse();
      }
      const from = coordOf(cur.k);
      const [ix, iy] = cur.k.split(",").map(Number);
      const neighbors = [
        [ix - 1, iy], [ix + 1, iy], [ix, iy - 1], [ix, iy + 1],
      ];
      for (const [jx, jy] of neighbors) {
        if (jx < 0 || jy < 0 || jx >= nx || jy >= ny) continue;
        const nk = nodeKey(jx, jy);
        const owner = nodeOwner.get(nk);
        if (blockedNode.has(nk)) continue;
        if (owner !== undefined && owner !== id && junctionNodes.has(nk)) continue;
        const ek = cur.k < nk ? `${cur.k}|${nk}` : `${nk}|${cur.k}`;
        const eo = edgeOwner.get(ek);
        if (eo !== undefined && eo !== id) continue; // never share a track
        if (edgeBlocked(cur.k, nk)) continue;
        const to = coordOf(nk);
        const dir = to.x !== from.x ? 0 : 1;
        const bend = cur.dir >= 0 && cur.dir !== dir ? 3 : 0;
        const crossing = owner !== undefined && owner !== id ? 45 : 0;
        const cost = Math.abs(to.x - from.x) + Math.abs(to.y - from.y) + bend + crossing;
        const ng = (g.get(cur.k) ?? Infinity) + cost;
        if (ng < (g.get(nk) ?? Infinity)) {
          g.set(nk, ng);
          came.set(nk, cur.k);
          const h = hOf(nk);
          heap.push({ k: nk, f: ng + h, h, dir, seq: seq++ });
        }
      }
    }
    const describe = (k) => {
      const [ix, iy] = k.split(",").map(Number);
      const ns = [`${ix - 1},${iy}`, `${ix + 1},${iy}`, `${ix},${iy - 1}`, `${ix},${iy + 1}`];
      return `${k}[${ns.map((n) => `${n}=${nodeOwner.get(n) || "-"}${blockedNode.has(n) ? "B" : ""}`).join(" ")}]`;
    };
    const goalOwners = [...goalSet].slice(0, 2).map(describe);
    searchDebug = `exhausted:${expansions}:start=${describe(start)}:goals=${goalOwners.join(",")}`;
    return null;
  }

  const paths = [], junctions = [], labels = [], hops = [];
  const stats = {
    nets: nets.length, segments: 0, crossings: 0, overlaps: 0, pointCrossings: 0, junctions: 0,
    unrouted: 0, failures: [], clearance, grid: `${nx}x${ny}`,
  };

  // Net order matters in maze routing. Several deterministic orders are
  // tried by routeSchematicNets (rip-up-and-retry) and the best result wins.
  const span = (e) => {
    const xs2 = e.pins.map((p) => p.x), ys2 = e.pins.map((p) => p.y);
    return (Math.max(...xs2) - Math.min(...xs2)) + (Math.max(...ys2) - Math.min(...ys2));
  };
  const comparators = [
    (a, b) => b.pins.length - a.pins.length || span(b) - span(a) || a.net.id - b.net.id,
    (a, b) => b.pins.length - a.pins.length || span(a) - span(b) || a.net.id - b.net.id,
    (a, b) => a.pins.length - b.pins.length || span(b) - span(a) || a.net.id - b.net.id,
    (a, b) => a.net.id - b.net.id,
    (a, b) => b.net.id - a.net.id,
  ];
  const ordered = pinsByNet.slice().sort(comparators[orderMode % comparators.length]);

  ordered.forEach(({ net, pins }) => {
    const id = `N${net.id}`;
    const tree = {
      nodes: new Set(),
      edges: new Map(), // edgeKey -> segment
    };
    const addEdge = (a, b) => {
      // Split long stubs at every intervening grid line so occupancy and
      // de-duplication are exact (no half-shared tracks).
      const span = spanNodes(a, b);
      for (let i = 1; i < span.length; i++) {
        const from = span[i - 1], to = span[i];
        const ek = from < to ? `${from}|${to}` : `${to}|${from}`;
        if (tree.edges.has(ek)) continue;
        const p = coordOf(from), q = coordOf(to);
        tree.edges.set(ek, seg(p.x, p.y, q.x, q.y));
        occupyEdge(from, to, id);
        occupyNode(from, id); occupyNode(to, id);
      }
    };

    // Start from the pin closest to the centroid; then grow toward the tree.
    const cx = pins.reduce((n, p) => n + p.x, 0) / pins.length;
    const cy = pins.reduce((n, p) => n + p.y, 0) / pins.length;
    const remaining = pins.slice().sort((a, b) =>
      (Math.abs(a.x - cx) + Math.abs(a.y - cy)) - (Math.abs(b.x - cx) + Math.abs(b.y - cy)) ||
      a.node.localeCompare(b.node));
    const first = remaining.shift();
    const firstStub = escapes.get(first.node) || outwardStub(first);
    const pinNode = nodeOf(first.x, first.y);
    const stubNode = firstStub.node || nodeOf(firstStub.x, firstStub.y);
    occupyNode(pinNode, id); occupyNode(stubNode, id);
    if (pinNode && stubNode) {
      addEdge(pinNode, stubNode);
      spanNodes(pinNode, stubNode).forEach((k) => tree.nodes.add(k));
    }
    // Multi-pin nets get a shared trunk (channel-routing style): every later
    // branch attaches to the trunk at a T point, which yields real junction
    // dots. Trunk candidates are the first pin's escape line and nearby
    // channels; a candidate is rejected if it hits a body or another net.
    let rootGoals = new Set(tree.nodes);
    if (pins.length > 2 && stubNode) {
      const vertical = first.side === "left" || first.side === "right";
      const firstPt = coordOf(stubNode);
      const otherPts = remaining.map((p) => {
        const s = escapes.get(p.node) || outwardStub(p);
        return { x: s.x, y: s.y };
      });
      const along = (pt) => (vertical ? pt.y : pt.x);
      const lo = Math.min(along(firstPt), ...otherPts.map(along));
      const hi = Math.max(along(firstPt), ...otherPts.map(along));
      const indexOf = (v) => (vertical ? yIndex : xIndex).get(fmt(v));
      const i1 = indexOf(lo), i2 = indexOf(hi);
      if (i1 !== undefined && i2 !== undefined) {
        const loI = Math.min(i1, i2), hiI = Math.max(i1, i2);
        const baseI = vertical ? xIndex.get(fmt(firstPt.x)) : yIndex.get(fmt(firstPt.y));
        const lineIndices = [];
        if (baseI !== undefined) {
          [0, 1, -1, 2, -2, 3, -3].forEach((d) => {
            const i = baseI + d;
            if (i >= 0 && i < (vertical ? nx : ny)) lineIndices.push(i);
          });
        }
        for (const li of lineIndices) {
          const nodes = [];
          for (let i = loI; i <= hiI; i++) nodes.push(vertical ? nodeKey(li, i) : nodeKey(i, li));
          const usable = nodes.every((k) => {
            const no = nodeOwner.get(k);
            if (no !== undefined && no !== id) return false;
            return !blockedNode.has(k);
          }) && nodes.slice(1).every((k, i) => {
            const a = nodes[i], ek = a < k ? `${a}|${k}` : `${k}|${a}`;
            const eo = edgeOwner.get(ek);
            return (eo === undefined || eo === id) && !edgeBlocked(a, k);
          });
          if (!usable) continue;
          for (let i = 1; i < nodes.length; i++) addEdge(nodes[i - 1], nodes[i]);
          nodes.forEach((k) => tree.nodes.add(k));
          rootGoals = new Set(nodes);
          break;
        }
      }
    }

    while (remaining.length) {
      const distance = (p) => {
        const s = escapes.get(p.node) || outwardStub(p);
        const sn = s.node || nodeOf(s.x, s.y);
        if (!sn) return Infinity;
        const { x, y } = coordOf(sn);
        let best = Infinity;
        tree.nodes.forEach((k) => {
          const q = coordOf(k);
          best = Math.min(best, Math.abs(q.x - x) + Math.abs(q.y - y));
        });
        return best;
      };
      let pick = 0;
      for (let i = 1; i < remaining.length; i++) {
        if (distance(remaining[i]) < distance(remaining[pick])) pick = i;
      }
      const pin = remaining.splice(pick, 1)[0];
      const stub = escapes.get(pin.node) || outwardStub(pin);
      const pn = nodeOf(pin.x, pin.y), sn = stub.node || nodeOf(stub.x, stub.y);
      const snWasConnected = !!sn && sn !== pinNode && tree.nodes.has(sn);
      occupyNode(pn, id); occupyNode(sn, id);
      if (pn && sn) {
        addEdge(pn, sn);
        spanNodes(pn, sn).forEach((k) => tree.nodes.add(k));
      }
      if (!sn) { stats.unrouted++; stats.failures.push(`${id}:${pin.node}:no-grid`); continue; }
      if (snWasConnected) {
        // Two pins share an escape point: already connected.
        tree.nodes.add(pn);
        continue;
      }
      const path = astar(sn, rootGoals, id);
      if (!path) { stats.unrouted++; stats.failures.push(`${id}:${pin.node}:${sn}:${searchDebug}`); continue; }
      for (let i = 1; i < path.length; i++) addEdge(path[i - 1], path[i]);
      path.forEach((k) => tree.nodes.add(k));
      tree.nodes.add(pn);
    }

    // Split every edge at intermediate tree nodes for correct branch degrees.
    const split = [];
    const adjacency = new Map();
    const link = (a, b) => {
      if (!adjacency.has(a)) adjacency.set(a, new Set());
      if (!adjacency.has(b)) adjacency.set(b, new Set());
      adjacency.get(a).add(b); adjacency.get(b).add(a);
    };
    tree.edges.forEach((s) => {
      const between = [...tree.nodes].filter((k) => {
        if (k === nodeOf(s.x1, s.y1) || k === nodeOf(s.x2, s.y2)) return false;
        const p = coordOf(k);
        return horiz(s)
          ? Math.abs(p.y - s.y1) < EPS && p.x > Math.min(s.x1, s.x2) + EPS && p.x < Math.max(s.x1, s.x2) - EPS
          : Math.abs(p.x - s.x1) < EPS && p.y > Math.min(s.y1, s.y2) + EPS && p.y < Math.max(s.y1, s.y2) - EPS;
      });
      const points = [
        { k: nodeOf(s.x1, s.y1), x: s.x1, y: s.y1 },
        ...between.map((k) => ({ k, ...coordOf(k) })),
        { k: nodeOf(s.x2, s.y2), x: s.x2, y: s.y2 },
      ].sort((a, b) => (horiz(s) ? a.x - b.x : a.y - b.y));
      for (let i = 1; i < points.length; i++) {
        const a = points[i - 1], b = points[i];
        split.push(seg(a.x, a.y, b.x, b.y));
        link(a.k, b.k);
      }
    });

    // Merge collinear runs back into single SVG segments.
    const merged = [];
    const groups = new Map();
    split.forEach((s) => {
      if (isZero(s)) return;
      const lineKey = horiz(s) ? `h:${s.y1}` : `v:${s.x1}`;
      if (!groups.has(lineKey)) groups.set(lineKey, []);
      groups.get(lineKey).push(horiz(s)
        ? { lo: Math.min(s.x1, s.x2), hi: Math.max(s.x1, s.x2), y: s.y1 }
        : { lo: Math.min(s.y1, s.y2), hi: Math.max(s.y1, s.y2), x: s.x1 });
    });
    groups.forEach((items, lineKey) => {
      items.sort((a, b) => a.lo - b.lo || a.hi - b.hi);
      let current = null;
      items.forEach((it) => {
        if (current && Math.abs(current.hi - it.lo) < EPS) {
          current.hi = Math.max(current.hi, it.hi);
        } else {
          current = { ...it };
          merged.push(lineKey.startsWith("h:")
            ? seg(current.lo, current.y, current.hi, current.y)
            : seg(current.x, current.lo, current.x, current.hi));
          // Keep a reference to the pushed segment so the next interval can
          // extend it in place without re-scanning the merged list.
          current.segment = merged[merged.length - 1];
        }
        if (current.segment) {
          if (lineKey.startsWith("h:")) current.segment.x2 = fmt(current.hi);
          else current.segment.y2 = fmt(current.hi);
        }
      });
    });

    // Junction dots at true branch points (three or more incident edges).
    if (pins.length > 2) {
      adjacency.forEach((neighbors, k) => {
        if (neighbors.size < 3) return;
        const { x, y } = coordOf(k);
        junctions.push({ net: id, x: fmt(x), y: fmt(y) });
        junctionNodes.add(k);
      });
    }

    const longest = merged.slice().sort((a, b) => {
      const len = (s) => Math.abs(s.x2 - s.x1) + Math.abs(s.y2 - s.y1);
      return len(b) - len(a);
    })[0];
    const trunk = longest
      ? (horiz(longest)
        ? { y: longest.y1, x1: Math.min(longest.x1, longest.x2), x2: Math.max(longest.x1, longest.x2), orientation: "horizontal" }
        : { x: longest.x1, y1: Math.min(longest.y1, longest.y2), y2: Math.max(longest.y1, longest.y2), orientation: "vertical" })
      : { x: 0, y: 0, x1: 0, x2: 0, y1: 0, y2: 0, orientation: "horizontal" };
    const labelPos = trunk.orientation === "vertical"
      ? { x: fmt(trunk.x + 7), y: fmt((trunk.y1 + trunk.y2) / 2 - 6), anchor: "start" }
      : { x: fmt((trunk.x1 + trunk.x2) / 2), y: fmt(trunk.y - 6), anchor: "middle" };

    paths.push({
      net: id,
      nodes: net.nodes.map((n) => n.key),
      start: key(pins[0].x, pins[0].y),
      end: key(pins[pins.length - 1].x, pins[pins.length - 1].y),
      segments: merged,
      trunk,
      label: labelPos,
    });
    labels.push({ net: id, ...labelPos, text: id, count: pins.length });
    stats.segments += merged.length;
    merged.forEach((s) => {
      obstacles.forEach((b) => { if (segmentCrossesBody(s, b)) stats.crossings++; });
    });
  });

  // Wire-wire overlap audit (collinear intervals shared by two segments).
  const all = paths.flatMap((p) => p.segments.map((s) => ({ net: p.net, s })));
  for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
    const a = all[i].s, b = all[j].s;
    const sameH = horiz(a) && horiz(b) && Math.abs(a.y1 - b.y1) < EPS;
    const sameV = vert(a) && vert(b) && Math.abs(a.x1 - b.x1) < EPS;
    if (!sameH && !sameV) {
      // Perpendicular crossing without a dot (last-resort wire hop).
      if (horiz(a) === horiz(b) || all[i].net === all[j].net) continue;
      const h = horiz(a) ? a : b, v = horiz(a) ? b : a;
      const x = v.x1, y = h.y1;
      if (x > Math.min(h.x1, h.x2) + EPS && x < Math.max(h.x1, h.x2) - EPS &&
          y > Math.min(v.y1, v.y2) + EPS && y < Math.max(v.y1, v.y2) - EPS) {
        stats.pointCrossings++;
        hops.push({ x: fmt(x), y: fmt(y), net: h === a ? all[i].net : all[j].net });
      }
      continue;
    }
    const lo = sameH
      ? Math.max(Math.min(a.x1, a.x2), Math.min(b.x1, b.x2))
      : Math.max(Math.min(a.y1, a.y2), Math.min(b.y1, b.y2));
    const hi = sameH
      ? Math.min(Math.max(a.x1, a.x2), Math.max(b.x1, b.x2))
      : Math.min(Math.max(a.y1, a.y2), Math.max(b.y1, b.y2));
    if (hi - lo > EPS) stats.overlaps++;
  }
  stats.junctions = junctions.length;
  const seenHops = new Set();
  const uniqueHops = hops.filter((h) => {
    const k = key(h.x, h.y);
    if (seenHops.has(k)) return false;
    seenHops.add(k);
    return true;
  });
  return { paths, junctions, labels, hops: uniqueHops, stats };
}

export function routeSchematicNets({ nets, pinWorld, obstacles = [], frame }) {
  const bounds = frame || { x1: -1e9, y1: -1e9, x2: 1e9, y2: 1e9 };
  const better = (a, b) =>
    a.stats.unrouted !== b.stats.unrouted
      ? a.stats.unrouted - b.stats.unrouted
      : a.stats.overlaps !== b.stats.overlaps
        ? a.stats.overlaps - b.stats.overlaps
        : a.stats.pointCrossings !== b.stats.pointCrossings
          ? a.stats.pointCrossings - b.stats.pointCrossings
          : a.stats.segments - b.stats.segments;
  let result = null;
  for (const clearance of [6, 2, 0]) {
    for (let mode = 0; mode < 5; mode++) {
      const attempt = routePass({ nets, pinWorld, obstacles, frame: bounds, clearance, orderMode: mode });
      if (!result || better(attempt, result) < 0) result = attempt;
      if (result.stats.unrouted === 0 && result.stats.overlaps === 0 && result.stats.crossings === 0 && result.stats.pointCrossings === 0) {
        return result;
      }
    }
  }
  return result;
}
