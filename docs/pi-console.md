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
