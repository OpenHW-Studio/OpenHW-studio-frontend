# unkernel asset provenance (recorded 2026-11-29)

Source: `/home/danish1075/Documents/simulator/sperte/unkernel`, commit
`d633e65e827ab38cc19128a00dedb0b4999ea019` (paravirtual I2C/SPI/PWM/ADC with
32-line GPIO, proven with Debian peripherals). The source tree was treated as
READ-ONLY: only copies of built outputs were taken.

| Mirrored file | Bytes | SHA-256 | Source |
| --- | ---: | --- | --- |
| `public/wasm/unkernel/unkernel.wasm` | 10,137,096 | `355ae495188574eb3bf50f659fb7a475ca7360948e147e3de63f5a0a5b0fa91d` | `vendor/build/bundle/unkernel.wasm` (verbatim) |
| `public/wasm/unkernel/debian.erofs` | 77,781,600 | `8956515fe8634fea95a358bf882056f46c188e501052578cfa5395d1c81f6136` | `vendor/build/distro/debian.erofs` (verbatim) |
| `public/wasm/unkernel/debian-py.kwsparse.gz` | 18,486,421 | `17d7643ee7b1e8820705fcedcbaa5f93000c24a03b8d901a4865cb20ca78ef6c` | Built here from the pinned Debian image, see below |
| `public/vendor/board-engines/unkernel/sdk/web.mjs` | 502,335 | `b4c473a9e5a3a5f97145576364eec42217f06a989fb39c62bcc02f41c9f5f9af` | SDK build (see below), from `js/web.ts` |
| `public/vendor/board-engines/unkernel/sdk/_chunks/core.mjs` | 832,033 | `abb9df995c1c3806f65e969d8d138def34f9a61aebbdd5baaa93bfc41cabfacd` | SDK build, shared core chunk |
| `public/vendor/board-engines/unkernel/sdk/virgl.mjs` | 111,371 | — | `spike/node_modules/unkernel/dist/virgl.mjs` (npm `0.2.0-261127-3b71fa5`) |
| `public/vendor/board-engines/unkernel/sdk/virgl.wasm` | 487,639 | — | same npm package |
| `public/vendor/board-engines/unkernel/sdk/_chunks/{vk-host,vk-shader}.mjs` | 410, 43 | — | SDK build |

## SDK build

The checked-in `js/` sources at `d633e65` already contain the GPIO/I2C/SPI/
PWM/ADC host imports; the published npm package predates them, so the SDK was
rebuilt from those sources into an npm-shaped `dist/` in a temporary copy
(the unkernel source tree was not modified):

```sh
# /tmp/opencode/unkernel-sdk-build, copy of js/, build.config.ts, package.json,
# tsconfig.json and vendor/build/bundle/unkernel.wasm from d633e65.
# virgl.mjs/wasm from the published npm dist satisfy the builder's GL check.
npm install obuild@0.4.45 typescript@7.0.2
npx obuild
```

`dist/web.mjs` + `_chunks/*.mjs` were copied to
`public/vendor/board-engines/unkernel/sdk/`. Node-only chunks
(`_chunks/node.mjs`, `_chunks/cli-imports.mjs`) were not copied: the web entry
does not reference them. The runner imports this entry by the package's
public subpath shape (`unkernel/web`) through `importEngine`; flipping to the
real npm package later is a URL/path swap, not a runner rewrite.

## Prepared data disk

The Debian image ships no Python. A Node-SDK harness booted the pinned
`debian.erofs` with a writable `CowDisk` over the bundled 4 GiB data-disk
template, installed `python3 python3-libgpiod python3-smbus python3-spidev`
from Debian's baked package lists over the SDK direct network backend, then
verified an unmodified `gpiod` script lit a host LED model. After `sync()` the
disk was exported with `CowDisk.exportParts()` (13,611 non-zero 4 KiB
blocks), gzipped with the SDK's `gzipBlob()`, and committed as
`debian-py.kwsparse.gz`. The browser boots it in memory-only (`mode:
'snapshot'`) data-disk mode; no IndexedDB disk is created or cleared.

The same harness re-booted the **exported template** (no network, no apt) and
confirmed `UNKERNEL_PY_HIGH` on the guest console plus `illuminated: true`
on the host LED when line 17 was driven high — the exact path the browser
runner now takes.

## Licence

Kernel bundle and both kernel patches are GPL-2.0-only (Linux derivative);
the SDK/harness and this integration code are MIT. The two kernel patches are
in `sperte/unkernel/kernel/patches/linux/0057-*` and `0058-*` against upstream
`7595a62d45ee1a2297eafa5f2ef5d0a45142d84d`.
