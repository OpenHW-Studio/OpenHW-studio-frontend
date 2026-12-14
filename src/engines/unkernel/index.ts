/**
 * unkernel engine mirror — repo-pinned asset locations and host-hook types.
 *
 * The runnable bytes are NOT bundled by Vite: they are served from the
 * committed mirrors under public/ and loaded at runtime by
 * src/worker/runners/unkernel-runner.ts via importEngine('unkernel/web', …).
 * This module is the single place the runner reads those paths from, so the
 * flip to npm package imports is a URL swap here plus the importEngine case.
 */
export const UNKERNEL_ASSETS = {
  /** Built web SDK entry (same export shapes as the npm `unkernel/web` package). */
  sdk: '/vendor/board-engines/unkernel/sdk/web.mjs',
  /** Patched UP kernel bundle (Debian boots a distro image attached as a disk). */
  kernel: '/wasm/unkernel/unkernel.wasm',
  /** Debian 13.7 aarch64 root image (read-only erofs labelled kwroot). */
  distro: '/wasm/unkernel/debian.erofs',
  /** Prepared data disk: CPython 3.13 + python3-libgpiod/smbus/spidev in the overlay. */
  dataTemplate: '/wasm/unkernel/debian-py.kwsparse.gz',
} as const;

/** The five paravirtual host hooks the kernel patch set calls synchronously. */
export interface UnkernelHostHooks {
  gpio: { set(line: number, value: number): number; get?(line: number): number };
  i2c?: { xfer(addr: number, rw: number, command: number, data: Uint8Array): number };
  spi?: { xfer(bus: number, cs: number, tx: Uint8Array): Uint8Array };
  pwm?: { set(channel: number, frequencyHz: number, dutyPermille: number): number };
  adc?: { read(channel: number): number };
}
