# Provenance and licences — sbc-emu / rp4b bytes

- **sbc-emu WASM and emulator source** — BSD 3-Clause. Copyright (c) the
  sbc-emu authors. The local bridge commit `7ea9187` is additive and keeps this licence. `LICENSE` and `THIRD-PARTY-LICENSES` in the pinned owner
  checkout `sperte/sbc-emu` at `a881bf5`. Third-party code linked into the
  binary (`miniz_oxide`, `adler2`) is used under its MIT licence, whose full
  notices are in `THIRD-PARTY-LICENSES`; crates inherited from esp32sim
  (`riscv-rv32/`, `espressif/`) keep their MIT/Apache-2.0 notices. Trademark
  notice: Raspberry Pi is a trademark of Raspberry Pi Ltd; sbc-emu is not
  affiliated with or endorsed by it.
- **Guest kernel (`vmlinuz-6.18.50+rpt-rpi-v8`) and kernel modules** — GPL-2.0,
  from `linux-image-6.18.50+rpt-rpi-v8_6.18.50-1+rpt1_arm64.deb`
  (archive.raspberrypi.org), sha256
  `8d44827fea22875e0f801252bdbc0f541c03144e970caafa3115bf485ff3c4bd`.
- **BusyBox** — GPL-2.0, static binary from Alpine Linux v3.20
  `busybox-static-1.36.1-r31.apk`, sha256
  `1d8e7a7fc2ed69bdb8eb7be9d962489c21a0f75b72d8a325437c8a09d4cfac70`.
- **Snapshot** — a machine image produced with the above GPL binaries by the
  BSD-3 sbc-emu CLI; it contains their code in guest RAM. It is redistributed
  with this front end under the same terms as those binaries; no separate
  proprietary firmware or vendor OS image is included.
- **No operating-system image is bundled.** The bundle holds only the snapshot
  and the WASM; no Raspberry Pi OS SD card, no vendor firmware blob.

The byte-for-byte identical copies in `src/engines/sbc-emu/`,
`public/vendor/board-engines/sbc-emu/` and `public/wasm/sbc-emu/` are the
repo-pinned deploy artifact (see `docs/engine-bytes.md`). Refreshing them is a
deliberate change that updates all three copies together.
