"""Guest sketch for Pi-terminal-IO e2e (Pyodide Pi 3 / rp4a / Pi 5).

The host Pi Console input reaches the guest through SERIAL_INPUT ->
runner.serialRx -> rpi_sim UART RX.  This sketch proves the guest actually
read those bytes: rpi_poll() drains the UART and prints a transformed line
(uppercased payload + measured length) that cannot come from the UI echo.
"""

from rpi_sim import uart as uartmod

U = uartmod.UART()
U.configure(fifo_depth=256)
print('TIO_UART_READY')

seen = []


def rpi_poll():
    data = U.read(256)
    if not data:
        return
    for raw in str(data).splitlines():
        s = raw.strip()
        if not s or s in seen:
            continue
        seen.append(s)
        print('GOT:' + s.upper() + ':LEN:' + str(len(s)))
