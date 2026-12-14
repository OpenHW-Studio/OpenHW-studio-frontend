# Interactive Pi Console (per-board terminal)

The **Console → Pi Console (`<family>`)** tabs in the simulator are interactive
guest terminals, not just serial-log viewers.

## How to use

1. Place one or more Pi boards (`openhw-pi3`, `openhw-rp4a` / legacy
   `openhw-pi4`, `openhw-pi5`, `openhw-rp4b`) on the canvas.
2. Open the Console and select the board's tab. Each tab shows only that
   board's guest serial lines (`[rx]` from the guest, `[tx]` typed by the host).
3. Type into the input row at the bottom of the tab and click **Send** or press
   **Enter**. The line is delivered with a trailing `\n`.

The input is board-scoped: the payload goes out as the app's existing
`SERIAL_INPUT` worker message with `targetBoardId` set to that tab's board id.
No second protocol was added; `simulation.worker.ts` routes it to
`runner.serialRx(...)` (in single-board mode, or via `SERIAL_STR` in a board
worker), and every Pi runner already implements `injectUartByte`.

## Engine behaviour

| Board / engine | Interactive? | What the guest sees |
| --- | --- | --- |
| `rp4a` / `pi3` / `pi5` — Pyodide | yes | bytes injected into the `rpi_sim` UART RX FIFO; a sketch's `rpi_poll()` can `UART().read()` / `readline()` them. Configure a large enough `fifo_depth` for long lines. |
| `rp4b` — sbc-emu Linux | yes | bytes injected into the emulated BCM UART; the resumed BusyBox shell accepts commands such as `echo TEXT > /dev/ttyAMA0`. |
| Pi slot with `attrs.engine='unkernel'` | yes | bytes written to the real Linux guest console (`vm.write` → hvc0). A guest process can `open('/dev/console', 'r')` and read a line; writes to `/dev/console` appear in the tab. |

There is no output-only Pi engine today. If a future engine cannot accept
input, keep its tab read-only and say so explicitly in the empty state rather
than accepting keystrokes that go nowhere.

## Proof

`tests/e2e/pi-console.spec.js` (run with `--workers=1`) covers:

- the five original read-only cells (pin-hover regression + one guest needle
  per family);
- rp4a: a guest `rpi_poll()` prints the injected line back;
- rp4b: `echo` typed into the BusyBox shell prints the guest reply;
- unkernel: a guest Python process reads the typed line from `/dev/console`
  and writes it back;
- two Pi tabs: a `Worker.prototype.postMessage` spy proves each Send emits
  exactly one `SERIAL_INPUT` message with the correct `targetBoardId`, and the
  board-tagged TX rows never leak between tabs.

Multi-board *guest execution* of two Pyodide boards at once remains an engine
limitation (board-worker Pyodide import error); the per-board input targeting
cell therefore asserts the wire protocol rather than two simultaneous boots.

## Guest-delivery proof (`tests/e2e/pi-terminal-io.spec.js`, `--workers=1`)

This spec goes beyond the UI echo: every cell types a **unique mixed-case
marker** into `pi-console-input`, and asserts a needle the **guest** produces
after reading those bytes. Guest sources are shared fixtures in
`tests/e2e/fixtures/`.

| Board / engine | Marker typed | Guest needle asserted | Input method |
| --- | --- | --- | --- |
| rp4a Pyodide | `TioRp4a_mIkEd_7319` | `GOT:TIORP4A_MIKED_7319:LEN:18` | Send button |
| pi3 Pyodide | `TioPi3_mIkEd_8426` | `GOT:TIOPI3_MIKED_8426:LEN:17` | Enter key |
| pi5 Pyodide | `TioPi5_mIkEd_9537` | `GOT:TIOPI5_MIKED_9537:LEN:17` | Send button |
| rp4b sbc-emu Linux | `TioRp4b_mIkEd_6644` (after `read x; echo GOT:$x`) | `GOT:TioRp4b_mIkEd_6644` | Send + Enter |
| unkernel Pi slot | `TioUnk_mIkEd_1177` | `GOT:TIOUNK_MIKED_1177:LEN:17` | Send button |

- Pyodide boards: `fixtures/pi-uart-guest.py` drains `rpi_sim.UART().read(256)` in
  `rpi_poll()` and prints `GOT:<uppercased line>:LEN:<byte count>`. Uppercasing
  and length are computed inside the guest, so a `[tx]` UI echo cannot satisfy
  the assertion.
- rp4b: the shell's `read` consumes the second typed line and `echo` prints
  `GOT:$x` from the emulated machine; assertions require an `[RX]` line and
  reject any line containing `echo `.
- unkernel: `fixtures/unkernel-console-guest.py` runs inside Debian and reads
  `/dev/console` with `readline()`, then writes the transformed reply there.
- Cross-tab isolation: after the guest prints its needle, a second Pi tab is
  added while the run is live; the transformed needle is absent there and still
  present in the originating tab. Assertions filter on `[RX]`, so host-side
  `[tx]` echoes are never mistaken for guest output.
- Two-board cell: two Pi tabs are live in the same run with distinct markers
  (`TIO_ISO_PI1_2266` via Send, `TIO_ISO_PI2_3377` via Enter). A
  `Worker.prototype.postMessage` spy proves exactly two `SERIAL_INPUT` messages
  with `targetBoardId` `pi1` / `pi2`, and each tab's TX rows contain only its
  own marker. Zero console/page errors after filtering only the documented
  UI-owned warnings (`SimulationConsole.jsx` PalettePreviewGuard SVG props,
  unique-key, `ERR_NAME_NOT_RESOLVED`, Monaco init).

### Known product bug (reported, not patched here)

Starting two Pi boards together forces multi-board mode, where
`src/worker/simulation.worker.ts:1473-1475` creates one `board.worker.ts` per
board. In that mode the second board fails:

- rp4b + rp4a or rp4b + rp4b: browser console shows
  `[Worker] board worker piB error: error`, posted by
  `simulation.worker.ts:1481-1484`; no guest serial output appears in either
  tab and `run()` reports `no serial output captured`.
- two Pyodide boards: page error
  `ImportError: cannot import name 'window' from 'js' (unknown location)`
  raised from `src/engines/pyodide/py/rpi_sim/_bridge.py:3` inside the board
  worker; board `rpi_poll()` never runs.

Likely areas for the owning agent: nested-worker module/Pyodide `window`
global (`src/worker/board.worker.ts:163-273`), rp4b wasm/snapshot boot
(`src/worker/runners/sbcemu-runner.ts:89-137`, routed at
`src/worker/execute.ts:65-67`), and the generic error relay at
`board.worker.ts:270-272` which discards the original stack. The terminal-IO
spec therefore boots one guest at a time and proves two-board isolation at
the routing layer; simultaneous two-board *guest execution* is not claimed.
