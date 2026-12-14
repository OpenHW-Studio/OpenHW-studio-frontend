#!/usr/bin/env python3
"""Bumble central driving the Pico engine's host-side GATT DB over raw H4.

Handles (owner engine DB): 0x0011 read-only "Pico-emu", 0x0012 read/write.
Markers: CENTRAL_PEER, CENTRAL_READ1, CENTRAL_WRITE, CENTRAL_READ2, CENTRAL_DONE.
"""
import asyncio
import os
import sys

from bumble.device import Device, DeviceConfiguration, Peer
from bumble.hci import Address
from bumble.transport import open_transport

# Defaults are the engine's static DB (the original external-GATT cell).
# A guest-DB cell points these at a characteristic registered through the
# guest-DB bridge, proving Bumble is NOT reading the hardcoded table.
H_READ = int(os.environ.get('GATT_READ_HANDLE', '0x0011'), 0)
H_WRITE = int(os.environ.get('GATT_WRITE_HANDLE', '0x0012'), 0)
WRITE_VALUE = bytes.fromhex(os.environ.get('GATT_WRITE_VALUE', 'AABBCCDD'))


def hx(data):
    return bytes(data).hex()


async def main():
    async with await open_transport('tcp-client:127.0.0.1:9545') as (src, sink):
        device = Device.from_config_with_hci(
            DeviceConfiguration(name='BumbleCentral', address=Address('F0:F1:F2:F3:F4:F5')),
            src, sink,
        )
        await device.power_on()

        loop = asyncio.get_running_loop()
        found = loop.create_future()

        def on_report(report):
            if not found.done():
                found.set_result((report.address, hx(getattr(report, 'data', b''))))

        device.host.on('advertising_report', on_report)
        try:
            await device.stop_scanning()
        except Exception:
            pass
        await device.start_scanning()
        try:
            address, adv = await asyncio.wait_for(found, timeout=25)
        except asyncio.TimeoutError:
            try:
                await device.stop_scanning()
            except Exception:
                pass
            print('CENTRAL_FAIL: no advertisement within 25s', flush=True)
            return 1
        await device.stop_scanning()
        print(f'CENTRAL_PEER:{address}', flush=True)
        print(f'CENTRAL_ADV:{adv}', flush=True)

        connection = await device.connect(address)
        peer = Peer(connection)
        print('CENTRAL_CONNECTED', flush=True)
        read1 = await peer.read_value(H_READ)
        print(f'CENTRAL_READ1:{hx(read1)}', flush=True)
        await peer.write_value(H_WRITE, WRITE_VALUE, with_response=True)
        print(f'CENTRAL_WRITE:{hx(WRITE_VALUE)}', flush=True)
        read2 = await peer.read_value(H_WRITE)
        print(f'CENTRAL_READ2:{hx(read2)}', flush=True)
        print('CENTRAL_DONE', flush=True)
        await connection.disconnect()
        return 0


if __name__ == '__main__':
    code = 1
    try:
        code = asyncio.run(main())
    except Exception as exc:  # surface exact failure to the cell
        print(f'CENTRAL_FAIL:{type(exc).__name__}:{exc}', flush=True)
    sys.exit(code)
