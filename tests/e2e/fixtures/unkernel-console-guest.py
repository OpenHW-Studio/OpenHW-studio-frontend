"""Guest sketch for the unkernel Pi slot in tests/e2e/pi-terminal-io.spec.js.

unkernel boots a real Debian aarch64 guest; the Pi Console input is written
to its /dev/console.  A guest CPython process reads a line from that console
and prints a transformed reply, proving the bytes reached the MACHINE rather
than only the browser UI.
"""

out = open('/dev/console', 'w')
out.write('TIO_UNKERNEL_READY\n')
out.flush()

console = open('/dev/console', 'r')
seen = []

while True:
    line = console.readline()
    if not line:
        continue
    s = line.strip()
    if not s or s in seen:
        continue
    seen.append(s)
    out.write('GOT:' + s.upper() + ':LEN:' + str(len(s)) + '\n')
    out.flush()
