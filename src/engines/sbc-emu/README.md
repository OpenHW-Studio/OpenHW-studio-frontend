# sbc-emu engine mirror (rp4b)

Pinned bytes used by `src/worker/runners/sbcemu-runner.ts` (Pi 4 B **rp4b**, the
opt-in Linux mode). These are the only engine bytes for this board; the runner
fetches them by URL (`/vendor/board-engines/sbc-emu/…`, `/wasm/sbc-emu/…`) and
never imports engine source, so the local owner folder stays out of the build.

| file | sha256 | bytes | mirrors |
|---|---|---|---|
| `sbc-emu.wasm` | `fc8b9e2e6473bc3e7a6d755cd1632f5cf2b213b39717b1c5d96bd719ad61597e` | 6,636,729 | `public/vendor/board-engines/sbc-emu/sbc-emu.wasm` |
| `rp4b-periph.snap` | `0d1ed8cda697cde3a4ba80349d5b9533343a2dd8b27a383a3affcdc3a2c00aa5` | 15,288,417 | `public/wasm/sbc-emu/rp4b-periph.snap` |
| `rp4b-sd.img` | `bdc820191c83f93afaf7479a42e05496aa9964464f785c72f807fb60573c5df0` | 33,554,432 | `public/wasm/sbc-emu/rp4b-sd.img` |

The wasm comes from the sbc-emu public demo site
(`https://joakimeriksson.github.io/sbc-emu/wasm/sbc-emu.wasm`), built from the
owner checkout `sperte/sbc-emu` pinned at `a881bf5`. Its C ABI and host hooks
are defined in `wasm/src/lib.rs` of that checkout; `web/worker.js` there is the
reference host. The four imports the runner supplies are `sbc_disk_read`,
`sbc_jit_compile`, `sbc_jit_reset` and `sbc_host_now_ms`.

`rp4b-periph.snap` was produced locally with the pinned sbc-emu CLI (same
checkout) so the guest has the IIO drivers that the public `hello.snap` lacks:

1. `kernel8.img` from Raspberry Pi firmware `1.20260915` failed to load apt
   modules (`vermagic` mismatch), so the snapshot instead boots the matching
   `vmlinuz-6.18.50+rpt-rpi-v8` from `linux-image-6.18.50+rpt-rpi-v8_6.18.50-1+rpt1_arm64.deb`
   (`archive.raspberrypi.org/debian`, sha256 `8d44827fea22875e0f801252bdbc0f541c03144e970caafa3115bf485ff3c4bd`).
2. `bin/busybox.static` from Alpine `v3.20/main/aarch64/busybox-static-1.36.1-r31.apk`
   (sha256 `1d8e7a7fc2ed69bdb8eb7be9d962489c21a0f75b72d8a325437c8a09d4cfac70`).
3. A custom newc initramfs that `insmod`s, in dependency order,
   `industrialio`, `kfifo_buf`, `industrialio-triggered-buffer`, `regmap-i2c`,
   `regmap-spi`, `i2c-bcm2835`, `i2c-dev`, `spi-bcm2835`, `bmp280`,
   `bmp280-i2c` and `mcp320x` from that deb, then starts a shell on `ttyAMA0`.
4. `sbc-emu run --sd rp4b-sd.img --kernel Image-rpt --initrd rp4b-initramfs.cpio
   --shell serial --ram-mb 512 --smp 1 --no-display --net local --no-bluetooth`
   with a script that waits for `RP4B_DRIVERS_READY`, verifies both IIO devices,
   and saves the machine (14 MiB). `rp4b-sd.img` is a 32 MiB FAT image with a
   single `HELLO.TXT` containing `RP4B_SD_OK`, made with `mformat`/`mcopy`. The
   runner restores with `sbc_smp(1)`, `ram_mb=512` and
   `sectors = image.length / 512` — the same options used to take the snapshot.

Because the snapshot is resumed, the guest starts at its shell prompt; there
is no 160 s cold boot. The SD image is served by `sbc_disk_read` from the
repo-pinned bytes; guest writes go to sbc-emu's in-memory overlay. The C ABI
has no export for that overlay and no snapshot-save call, so guest state does
**not** survive a worker restart (see `docs/sbc-emu-rp4b.md`).

See `PROVENANCE.md` for licence details and `docs/sbc-emu-rp4b.md` for the
integration contract and measured performance.
