#!/usr/bin/env python3
"""Independent Bumble scanner for the Pico BLE advertising cell.

Attaches to the SECOND virtual controller linked by
`bumble.apps.controllers` (tcp-server:127.0.0.1:9545) and prints each LE
advertising report's data as hex. The cell greps for the guest's "BARM"
payload (42 41 52 4d), so the truth is external-controller observation,
not a guest serial claim.

Usage: python3 tests/e2e/fixtures/bumble_scan.py
"""
import asyncio
import sys

from bumble.device import Device, DeviceConfiguration
from bumble.hci import Address
from bumble.transport import open_transport

SCAN_SECONDS = float(sys.argv[1]) if len(sys.argv) > 1 else 12.0


def hx(data):
    return bytes(data).hex()


async def main():
    async with await open_transport('tcp-client:127.0.0.1:9545') as (src, sink):
        device = Device.from_config_with_hci(
            DeviceConfiguration(name='BumbleScanner', address=Address('F1:F2:F3:F4:F5:F6')),
            src, sink,
        )
        await device.power_on()

        def on_report(report):
            data = hx(getattr(report, 'data', b''))
            print(f'ADV {report.address} {data}', flush=True)

        device.host.on('advertising_report', on_report)
        await device.start_scanning()
        print('SCANNER-READY', flush=True)
        await asyncio.sleep(SCAN_SECONDS)
        await device.stop_scanning()
        return 0


if __name__ == '__main__':
    code = 1
    try:
        code = asyncio.run(main())
    except Exception as exc:
        print(f'SCANNER_FAIL:{type(exc).__name__}:{exc}', flush=True)
    sys.exit(code)
