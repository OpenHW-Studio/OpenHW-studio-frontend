# Schematic View

`Tool → Schematic View` renders an A4 wiring diagram of the current canvas. It
is a **wiring/view symbol** diagram, not a SPICE netlist: symbols show pin
names and wire routing derived from each component's manifest, and make no
claim about electrical behaviour.

## Where symbols live

Every emulator component folder (`openhw-studio-emulator/src/components/<id>/`)
has a `schematic.ts` exporting:

```js
{ width, height, refPrefix, pins: [{ id, label, x, y, side }], body: [/* SVG */], source }
```

`SCHEMATICS` is exported from the emulator's `components/index.ts`; the
frontend attaches it to `COMPONENT_REGISTRY` in
`src/pages/simulationpage/utils/emulatorLoader.js`. The generator
(`src/pages/simulationpage/hooks/useSchematicExport.js`) waits for the registry,
then draws one `<g class="comp" data-symbol-type="…">` per placed component.
Pin labels carry `data-pin` so they can be inspected in tests. Components
without a `schematic.ts` (e.g. uploaded ZIP components) still get a
deterministic rectangle with manifest-derived pin labels.

Regenerate emulator stubs with `node scripts/gen-schematics.mjs` in the
emulator repo (add the `HAND-WRITTEN OVERRIDE` marker to keep a custom symbol).
`node scripts/validate-schematics.mjs` now **asserts 100% coverage**: every
manifest-backed folder must have a symbol keyed by its manifest type, with
finite positive `bodyBounds` inside the symbol box, exactly one pin per
manifest id, unique pin coordinates, and every pin on its declared body edge.
Current state: 157/157 symbols pass.

Symbols are laid out on the A4 frame in deterministic shelves (canvas reading
order), with a full channel between bodies. A scaled copy of a crowded canvas
can seal the gap between two bodies and make correct routing impossible, so
placement intentionally leaves routing channels.

## Orthogonal router

`src/pages/simulationpage/utils/schematicRouting.js` is a maze router, not a
single-trunk heuristic:

1. **Union-find** groups wires into nets.
2. A sparse **Hanan / escape grid** is built from pin escape points, body
   edges (with clearance) and frame edges; wide gaps get quarter/half channels.
3. Each pin gets an outward stub; if the 16px escape is sealed, progressively
   longer escapes (26/38/54/72px) are tried until an open neighbour is found.
   Terminal escape points are reserved before any search.
4. Nets are routed hardest-first. A multi-pin net gets a **shared trunk** on a
   nearby channel line; every other pin's branch is an **A\* maze search**
   (Manhattan lower-bound heuristic, bend penalty) that attaches to the trunk.
5. `edgeOwner` forbids two nets ever sharing a track (no collinear overlap).
   `nodeOwner` blocks another net's node except as a last-resort, expensive
   perpendicular crossing; those crossings are drawn with a **wire hop**
   (`g.wire-hop`) and never get a junction dot. A branch point of another net
   can never be crossed.
6. **Rip-up-and-retry**: several deterministic net orders and clearances are
   tried; the candidate with fewest unrouted pins, then fewest overlaps, then
   fewest hops is kept.
7. Segments are split at branch points for junction dots, then merged into
   maximal collinear runs for the SVG. Labels are placed on clear candidates
   along the wires (white plate behind the text), with a frame scan as fallback.

The SVG exposes `line.wire-segment`, `circle.junction`, `g.wire-hop`,
`circle.pin-node`, `rect.body-bounds` and `g#wires` diagnostics
(`data-unrouted`, `data-overlaps`, `data-crossings`, `data-point-crossings`,
`data-grid`) for programmatic verification.

### Algorithm sources

- [Routing (electronic design automation)](https://en.wikipedia.org/wiki/Routing_(electronic_design_automation)) — maze/Lee routers, A\* in maze routers, channel/river routing, rip-up-and-reroute, rectilinear Steiner tree NP-completeness (Garey & Johnson 1977; Szymanski 1985).
- [Maze runner (maze router)](https://en.wikipedia.org/wiki/Maze_router) — grid cells blocked by components/existing wiring; Lee wave propagation and backtracking (Lee 1961).
- [A\* search algorithm](https://en.wikipedia.org/wiki/A*_search_algorithm) — `f = g + h`, admissible Manhattan heuristic on a 4-connected grid, completeness/optimality with a consistent heuristic.

## Export

The panel offers **Download PNG** (`schematic.png`, 2× A4) and **Download PDF**.
Export behaviour and filenames are unchanged from the previous implementation.
The e2e cell `tests/e2e/schematic-view.spec.js` proves both exports plus
axis alignment, zero body crossings, zero wire-wire overlaps, correct junction
dots, hops for crossings, readable labels and viewport fitting on dense
multi-board circuits.
