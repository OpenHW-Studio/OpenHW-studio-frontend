# OpenHW Uno Lane — Integration Status

Pick-up document for the Uno (AVR) engfix lane. Written at STOP-all-work
checkpoint, 2026-12-12. No owner engine repo for Uno (frontend `wt-uno` +
emulator worktree `wt-uno-emu-root/openhw-studio-emulator`); this file lives
in the frontend worktree root on branch `test/uno-components`.

## HEAD commits per repo

Frontend (`wt-uno`, branch `test/uno-components`, HEAD `1eb071f8`):

- `1eb071f8` test(e2e): T1 requestFrom int cast (preventive)
- `4c4836d6` fix(avr): ICP1 latch from AVRTimer internal counter
- `6c02bd6b` fix(avr): ICP1 latch also sets AVRTimer internal icr
- `399d22f9` fix(avr): pullup heldLow scan ignores released pushbuttons
- `f675209a` fix(avr): ACSR bit positions (ACI=bit4 ACIE=bit3)
- `07db37e3` Merge md (F1 integration `911ff11d`) — main-session merge
- `2ac38880` fix(avr): poll ADC at chunk cadence
- `3920be32` fix(avr): per-neighbor guards in visitNode
- `a5481528` fix(worker): sensor-shield is not a programmable board
- `9433ee64` fix(avr): per-node guard in visitNode; unwrapped updateOopPin restored
- `591ba657` fix(avr): cap UART RX serial buffer at 64KB
- `73e74122` fix(compile): retry cold browser compile once before backend fallback
- `4ba33242` test(e2e): T2 requestFrom int casts + probe9 HMR retry
- `cc9ced0f` test(e2e): poll-until-stable T4/I3, telemetry I8
- `b3209920` test(e2e): T14 bisect cells J15–J21
- `1cce1c69` fix(avr): timing-validate SoftwareSerial TX decode on pin 10
- `91432bac` Merge test/uno-components engfixes (pushbutton/ADC/LDR, prior round)

Emulator (`wt-uno-emu-root/openhw-studio-emulator`, branch `test/uno-components`, HEAD `675ffdd`):

- `675ffdd` fix(onewire): generation-guard timed backstop releases
- `3d8a06b` fix(onewire): same-cycle guard on echo credits
- `ee4edb9` fix(onewire): arm echo credits only on driving->released transitions
- `1a981bc` fix(onewire): expiry-aware echo credit in WriteBit/Slot handlers
- `978ef50` wipcheckpoint: onewire echo-swallow dispatch probe logging (temporary, superseded by fixes above; probe code removed in fixes)
- `ee07829` Merge md (F1 emu integration `8bfb1f2`) — main-session merge
- `9f241a5` docs(FEATURES): HP_CH2 fixed; counts PASS 111 FAIL 0
- `ff7b362` chore(hp4067): remove trace logging
- `a8a7ee6` fix(hp4067): synchronous SIG recompute on select-pin edges
- `e945921` fix(onewire): actively drive DQ HIGH on served-1 slots
- `1b896dd` fix(onewire): release previous slot pulse on WriteBit entry
- `f2a4de3` fix(cc1101): live MARCSTATE/TXBYTES/RXBYTES + WASM rebuild (sha256 `337244b5…98b`)
- `330c3be` docs: FEATURES.md

## Integrated status

- FE md integration: `07db37e3` (F1 integration `911ff11d`) merged into
  `test/uno-components` by main session. EMU md integration: `ee07829`
  (F1 emu integration `8bfb1f2`) merged into emu `test/uno-components`.
  Both merges are ancestors of current HEADs. Nothing pushed by this lane.
- **DS18B20 regression FIXED + re-verified Dec 13 (main session).**
  Emu expiry fix `0e76409` alone was insufficient (main-run J2 `FOUND:0`);
  lane stack on top (`1a981bc` expiry in handlers, `ee4edb9`
  transition-only arming, `3d8a06b` same-cycle guard, `675ffdd`
  pulse-generation guard) merged to emu md `afbe779` cured decode AND
  library-slot reads. Verified Dec 13: J2 `PRESENCE:1 FOUND:1 ADDR0:28
  TEMP:25.00 J2_OK`, I9 `DS_TEMP:25.00` standalone PASS; J2/I9/I8 PASS
  under `--max-old-space-size=256` heap cap; full isolated suite 36/38
  in-suite with I8/I9 standalone PASS (the 2 suite failures were
  host-load flakes: I9 setupCircuit 300s timeout, I8 telemetry poll miss
  under multi-lane load). **DS CLOSED.**

## Working & proven (pre-regression baseline, all with cell evidence)

- Counts at last full verification: **PASS 111 / FAIL 0 / BLOCKED 0 /
  N/A-by-silicon 7** (118 non-board). Full sweep 15/15, isolated 38/38,
  emu tests 22/22, frontend build green.
- Pushbutton sync (both types, press→LOW), ADC poll restriction +
  LDR AO numeric coercion (J12), servo telemetry priming (closed, no
  change), TB6612FNG re-verified.
- Sensor-shield stacked path (J10 ✅): board-classification bug —
  `isProgrammableBoardType` regex matched `openhw-arduino-sensor-shield`
  (`a5481528`, both classifier copies).
- T2 browser-compile (✅): deterministic browser-pack `Wire.requestFrom`
  ambiguity cured by `(int)` casts (`4ba33242`); retry-once retained
  (`73e74122`). T1/T1b casts harmonized preventively (`1eb071f8`, T1b site
  already cast by the same replace-all in `4ba33242`).
- T3 crowded SPI (✅): port-listener propagation guards
  (`cd08de37`/`9433ee64`/`3920be32`) — ST7735 CS stale-voltage whole-bus
  0xFF eliminated; probe6 ×3 + sweep passes.
- T4 crowded (✅): poll-until-stable + sketch reorder (ePaper RST vs mux
  S2 shared A2) + ADC poll cadence (`2ac38880`) + HP4067 sync recompute
  (emu `a8a7ee6`). HP_CH0/1/2 = 1023/0/675 in crowded T4.
- T14 boot hang (✅): pin-10 SoftwareSerial false-decode flooded serial
  ingress; timing-validated UART framing (`1cce1c69`). Full T14 passes.
- DS18B20 (✅ pre-merge): WriteBit release-first (`1b896dd`) + serve-1
  drive-HIGH (`e945921`) — J2 `FOUND:1 ADDR0:28 TEMP:25.00`, I9 25.00.
  Regressed by emu md union merge; **FIXED by lane stack
  `1a981bc`+`ee4edb9`+`3d8a06b`+`675ffdd` (emu md `afbe779`), re-verified
  PASS Dec 13 (J2/I9 standalone + heap-capped).**
- CC1101 (✅): live status registers JS+WASM (`f2a4de3`).
- Phase-B AVR features (✅ cells in `tests/e2e/uno-phaseb.spec.js`):
  PB1 EEPROM write timing/readback, PB2 watchdog reset loop,
  PB3 INT0/INT1/PCINT0 counts, PB4 ADC free-running (runner retrigger),
  PB5 analog comparator interrupt (runner ACSR poll + write-1-clear hook,
  ACI=bit4/ACIE=bit3), PB6 Timer1 input capture (runner ICP1 poll latch
  incl. AVRTimer internal `tcnt`/`icr`), PB7 Timer0 millis under PWM +
  Timer1 phase-correct TOP=ICR1 progression. PB4 assert bound corrected
  in sketch (pot reads 768 at value=25 wiring).
- Security audit: UART RX buffer capped 64KB (`591ba657`); remaining
  LOW recommendations in lane final report (oversized-hex error clarity,
  dynamic-code blocklist residual risk, stale TEMP-DIAG comment).

## Missing features NEXT (priority order)

1. **DS18B20 regression — FIXED + verified Dec 13 (main session).** Evidence chain:
   - Probe (state `dbgEcho`, since removed): presence release arms 2 echo
     credits; first guest WriteBit swallowed at deltaUs=491 (cntBefore=2),
     Slot swallowed (cntBefore=1) — every transaction's first slot eaten
     → 0xCC→0x66, 0xF0→0xF8 (main's `0e76409` expiry lived only in
     `consumeOwnReleaseEcho()`, handlers bypassed it). Fixed in `1a981bc`.
   - Then: slot-entry release armed credits consumed by paired Slot
     handler same-cycle → serve skipped after served-0 bits (scratchpad
     0x90→0xAA). Fixed in `3d8a06b` (same-cycle guard) + `ee4edb9`
     (arm only on driving→released transitions).
   - Then: timed backstop (+120µs) fired during slot N+2, releasing the
     current pulse and re-arming credits that ate slot N+3 (library slots
     corrupt, manual long slots fine). Generation guard in `675ffdd`.
   - Post-`675ffdd` verified Dec 13 (main session reruns on merged md):
     J2 PASS (`FOUND:1 ADDR0:28 TEMP:25.00 J2_OK`, SKIP_B0:90), I9 PASS
     (`DS_TEMP:25.00`), heap-capped (256MB) J2/I9/I8 PASS; full isolated
     36/38 in-suite + I8/I9 standalone PASS (suite failures = load flakes).
2. Phase-B leftovers:
   - Constrained-heap verification: MEASURED Dec 13 — J2/I9/I8 cells PASS
     with Chromium `--max-old-space-size=256`; sampled peak headless RSS
     ~1.06GB (includes concurrent F4-lane renderer, confounded). Isolated
     idle-worker RSS not separately measured (budget targets: idle worker
     ≤512MB, page+Uno ≤2GB peak).
   - DTR/1200bps-touch reset: not modelled in runner (no DTR path found
     in audit); needs design decision (page serial-connect hook vs
     runner API).
   - Mega variants: ICP1/comparator polls are 328P-only (guarded
     `!isMegaBoard()`); Mega pins differ (PE5 / PF2/PF3).
   - Comparator analog precision: digital-threshold fallback (0/5V) when
     no component drives the net; divider-voltage comparisons approximate.
   - ICP1 capture precision: chunk-cadence poll (≤2ms guest error), not
     cycle-exact hardware capture.
   - Timer completeness: input-capture noise-canceler (ICNC1) ignored;
     OCRx update modes beyond cell coverage.
3. Adafruit_SPITFT browser-pack mismatch: T4 browser compile fails
   `ld.lld: undefined symbol Adafruit_SPITFT::Adafruit_SPITFT(...)`
   (backend compile succeeds; markers pass via fallback). Pinpoint is
   lib-pack version drift between browser packs and backend-installed
   libs — toolchain-lane fix (pack pin), documented here; T4 has no
   compileSource assert so product behaviour is unaffected.
4. T1/T1b cast harmonization: **done** (`1eb071f8`; T1b site was already
   cast by replace-all in `4ba33242`). No remaining sites known
   (sweep-wide grep shows only `(int)` forms).

## Deferred testing

Component re-test is **deferred until the engine is mature** (user
directive). The 111-PASS baseline above is the last full verification;
do not re-run full catalog suites until main schedules a new verification
window. Targeted cells (DS J2/I9, Phase-B PB1–PB7) are the exception
while closing the DS regression.

## Exact resume steps

1. RAM gate: `free -m` avail ≥3GB (log value). Prepare
   `/tmp/opencode/uno-dsverify.sh` if wiped (it starts vite :5217,
   runs isolated J2/I9 ×2 then full isolated, kills vite).
2. Rerun dsverify against emu HEAD `675ffdd`. If J2 `TEMP:25.00` +
   I9 `DS_TEMP:25.00` pass ×2 and isolated 38/38: DS closed; update
   FEATURES.md DS line + this file, commit.
3. If still corrupt: add dispatch-level probe again (WriteBit/Slot
   take/serve decisions + guest PIN sample point via model state dbg
   fields), run J2 only, pinpoint next wrong dispatch. Candidates:
   backstop generation interplay with presence pulse (presence uses
   nested schedule, not triggerLowPulse — check its release path under
   generation guard), Slot-entry release arming during DATA serves.
4. Then: full sweep + build + emu tests re-verify; constrained-heap
   cells (PB2/PB4 under `NODE_OPTIONS=--max-old-space-size=512`-equivalent
   page context or documented runner cap) with RSS numbers.
5. Merge-prep vs md: avr-runner `visitNode` guards + chunk poll +
   comparator/capture poll vs MCP PWM work — union-check required
   (additive try/catch + poll calls; expect textual overlap only).

## Blockers

- DS18B20 regression (above) — sole FAIL-class item; blocks final
  integration sign-off for the OneWire model union.
- Host RAM crash-loops (OpenChamber GPU/Chromium OOM) — environment,
  not code; mitigated by RAM gating + per-cell RSS abort in run scripts.
- Adafruit_SPITFT browser-pack drift — toolchain lane (pack pinning),
  no Uno-lane code fix available without pack pipeline changes.
