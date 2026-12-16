import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { createHash } from 'crypto';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

// ESP32-C61 security rows — SHA-256, ECC, flash-encryption / secure-boot
// efuse readbacks (FE lane, 2026-12-16, FE md 6325a536 + pin 336e528c
// repin-26), plus sec2 follow-up lane (2026-12-16, FE md 61fc5c04 +
// pin ccdb5f69 repin-27 incl. E6 PSRAM 93fa06df): FIXEDBIN live cells
// for the stages proven in the current pin — SHA / ECC / flashenc /
// secboot on the v1 sec fixture, AES + PSRAM un-gated below on the v2
// sec2 fixtures (61fc5c04) — plus, from the repin-28 un-gate lane
// (2026-12-16, PREP): ETM / Sleep / SDIO cells un-gated below for
// the repin-28 pin (engine md 5dcc42d1: PMU E3/E5, ETM E4, SLC wasm
// E7, BTDM back-fill, Wi-Fi RX 64B header); live proof happens only
// once the repin-28 FE mirror lands (pin != ccdb5f69). No FEATURES
// flip here — the main lane flips rows per live PASS.
//
// Filter: C61SEC_ONLY=probe|sha|ecc|flashenc|secboot|aes|etm|psram|sleep|sdio
// (serial, --workers=1).
//
// === FIXTURE ===
// public/firmware/esp32c61-sec-fixture.bin
// sha256 00c379a7a6694f5ff42551e782d25cffc418b1f70340f9c1520c16d0c96239f4
// (424864 bytes; merged flash image: bootloader@0x0, ptable@0x8000,
// app@0x10000; NOTICE esp32c61-sec-NOTICE.txt). Guest: engine
// tools/c61-sec/main/main.c (IDF v5.5.4), native evidence
// docs/evidence/c61-sec-fixture/README.md + boot-run.log (esp32sim
// tree). Guest stage order on first boot (main.c app_main):
//   HASH (mbedtls SHA-256 "abc") -> SHA_BARE (bare block @0x60089000)
//   -> ECC_MULT bare 2*G @0x6008b000 -> ECC ECDSA sign/verify
//   -> FLASHENC efuse readback -> SECBOOT efuse readback -> ETM
//   -> PSRAM probe -> SDIO init -> SDSPI mount attempt
//   -> light sleep -> deep sleep (LAST). The v2 bins insert the AES
//   stage right after HASH (stage_aes in the same main.c; v1 binaries
//   unchanged per esp32c61-sec2-NOTICE.txt):
// sec2 lane fixtures (FE md 61fc5c04, NOTICE esp32c61-sec2-NOTICE.txt):
//   esp32c61-sec2-fixture.bin
//     sha256 cc07c39c362fe134cacf0b6c4dd6f0032af9e78c815601b4532f0ab5fe8ba6d6
//     (425600 bytes, stock SPIRAM-off build; AES stage added)
//   esp32c61-sec2-psram-fixture.bin
//     sha256 802a7fd719c5898e148dbbc669d12e3cc2e0899e253c55ccbdc3af56f16bae35
//     (434144 bytes, CONFIG_SPIRAM=y QUAD 40M; same stage order)
//   Native tokens (NOTICE + main.c stage_aes/stage_psram verbatim):
//     C61_AES err=0 ct=69c4e0d86a7b0430d8cdb78070b4c55a dec_ok=1
//       (FIPS-197 KAT asserted in-guest; software AES — C61 has no
//        AES peripheral, SOC_AES_SUPPORTED absent)
//     Found 8MB PSRAM device (IDF boot line, 8 MiB fitted)
//     C61_PSRAM size=8388608 init=1 linked=1 ptr=0x… pattern=1
//     C61_PSRAM_OK (printed iff the pattern check passed)
// On pin ccdb5f69 light sleep never returns (engine E3, PMU offsets —
// native stop is the pmu_sleep_start poll after
// C61_SLEEP_LIGHT_ARM), so the guest NEVER reaches C61SEC_DONE in
// browser either. Every early-stage live cell below therefore
// concludes on its own stage token via runFixtureEarly (poll live
// snapshot serial, stop the board the moment the needle lands) —
// never on a DONE needle, never waiting for guest end. The sleep
// hang after the secboot token was expected guest behaviour on
// ccdb5f69, not a cell failure (same needle-early pattern as the
// trailing-stage handling in esp32sim-c61-media.spec.js). The
// repin-28 sleep cell is the one exception: on a pin with E3 it
// concludes on C61SEC_DONE (guest sleep stages are last — see the
// repin-28 section below).
//
// === PIN (recorded live at runtime, never hardcoded) ===
// PINNED_WASM_SHA256 is parsed live from esp32sim-chips.spec.js
// (c61-core / c61-wireless shape) and logged as C61SEC_PIN at every
// probe. At the sec2 lane start it is
// ccdb5f69344f5f4d67624e68ca735668eac483a54bc70223d094d3b5831f7bd0
// (repin-27, engine 3960a93 incl. 93fa06df PSRAM wasm sizing) —
// verified by the live parse above at lane start. The sha/ecc/
// flashenc/secboot cells remain live on the v1 fixture; the aes and
// psram cells below are un-gated on the sec2 fixtures against this
// pin (PSRAM needs 93fa06df + the FE psramMb:'8' board attr; AES is
// guest-software, so it needs only the sec2 bin).
// NOT in pin ccdb5f69 (etm/sleep/sdio were gated on ccdb5f69; the
// repin-28 PREP lane below un-gates them for the first pin carrying
// the E3/E4/E7 fixes — engine md 5dcc42d1):
//   - HW-ECC paths: E1/E2 fix 3960a930 (ECC_MULT CONF layout +
//     ECDSA verify FSM) is the repin-27 engine base, but the v1
//     committed bin is built SW-ECC (MBEDTLS_HARDWARE_ECC=n,
//     MBEDTLS_HARDWARE_ECDSA_VERIFY=n), so the ecc cell asserts ONLY
//     the bare ECC_MULT_X=2G exact value plus the software
//     C61_ECC_SIGN_OK / C61_ECC_VERIFY_OK tokens — it deliberately
//     does NOT assert C61_ECC_KEYGEN err=0 or any other HW keygen
//     token.
//   - The E3/E4/E7 fixes below (sleep offsets / ETM numbering+
//     GPIO_EXT bindings / wasm SLC bridge C61 arm) — repin-28
//     (engine md 5dcc42d1) is their first pin; those cells are
//     un-gated in PREP below and only run live on pin != ccdb5f69.
//
// === LIVE CELL TOKENS (tools/c61-sec/main/main.c verbatim formats;
// native rev100 values in docs/evidence/c61-sec-fixture/) ===
//   sha:      C61_HASH err=0 digest=ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad
//             (canonical SHA-256("abc"), mbedtls software in this bin)
//             C61_SHA_BARE err=0 digest=ba7816bf…20015ad busy0
//             (bare SHA block mode @0x60089000 — engine HW SHA model)
//   ecc:      C61_ECC_MULT_X=7cf27b188d034f7e8a52380304b51ac3c08969e277f21b35a60b48fc47669978
//             (= 2*G secp256r1 x-coord exact; guest prints words 7..0)
//             C61_ECC_SIGN_OK, C61_ECC_VERIFY_OK (software ECDSA;
//             r/s are random per boot — tokens + err=0 only, never
//             the r0=/s0= bytes)
//   flashenc: C61_FLASHENC err=0x0 cnt=0 enabled=0 ll_cnt=0 bare_cnt=0
//             bare_parity=0 raw30=0x00000000 raw34=0x00000000 raw38=0x00000000
//             (unseeded: SPI_BOOT_CRYPT_CNT [25:23]@RD_REPEAT_DATA0
//             +0x30 reads 0 by IDF API, LL helper, and bare decode;
//             engine E5 cloned-layout helpers also read 0 unseeded —
//             seeded-agreement is NOT claimed on this pin)
//   secboot:  C61_SECBOOT err=0x0 en=0 api=0 ll=0 bare26=0 field_bit=0
//             raw34=0x00000000
//             (unseeded: SECURE_BOOT_EN bit26@+0x34 reads 0 by every
//             path; same E5 caveat as flashenc)
//   aes:      C61_AES err=0 ct=69c4e0d86a7b0430d8cdb78070b4c55a dec_ok=1
//             (exact full line, sec2 stock bin; FIPS-197 KAT ct +
//             decrypt round-trip both asserted in-guest dec_ok=1;
//             mbedtls SOFTWARE AES — no C61 AES peripheral exists)
//   psram:    C61_PSRAM size=8388608 init=1 linked=1 ptr=0x… pattern=1
//             (sec2-psram bin + board attr psramMb:'8' per the
//             esp32sc-runner.ts psramMb override / esp32sim-psram.spec.js
//             precedent; ptr varies, every other field exact)
//             C61_PSRAM_OK (guest prints iff pattern check passed)
//             Found 8MB PSRAM device (IDF boot line — logged in the
//             psram verdict when serial-visible)
//
// === REPIN-28 UN-GATED CELLS (PREP 2026-12-16; live on the first
// pin != ccdb5f69 carrying engine md 5dcc42d1) ===
// Formerly gated on ccdb5f69 (E4/E3/E7 pending). Bodies below are now
// live (census/gates JSON still logged per cell); they must only be
// run on the repin-28 pin — on ccdb5f69 etm/sleep would fail at the
// E4/E3 tokens by design (see LIVE RUN headers). Exact native tokens
// are from tools/c61-sec/main/main.c + engine evidence
// docs/evidence/c61-sec-fixture/README.md (E3/E4 resolutions):
//   etm — E4 fix (C61 ETM event numbering TG0_EVT_CNT_CMP_TIMER0=49
//     + GPIO_EXT task bindings). Native post-fix proof (engine):
//     C61_ETM_TOGGLES count=1 level=1 alarm_cb=1 +
//     C61_ETM_COUNT err=0x0 value=64 (alarm_cb=1 is the guest poll
//     exiting at the first autoreload wrap — see E4 resolution;
//     the old >=5 expectation was wrong). Body asserts that exact
//     TOGGLES line (pre-fix reads count=0 level=0 alarm_cb=1) and
//     C61_ETM_COUNT err=0x0 value=<n> (native value=64; the tick
//     count after reload is the one timing-variable field).
//   sleep — E3 fix (C61 PMU offsets CNTL0 +0x124 / CNTL2 +0x12c /
//     STATUS0 +0x144 / INT_RAW +0x160). Guest stage order (main.c
//     app_main): ... stage_sdio -> stage_sdspi -> stage_sleep_light
//     -> stage_sleep_deep (LAST); the wake boot (reset reason /
//     magic) prints C61_SLEEP_DEEP_WAKE, re-runs stage_sdio +
//     stage_sdspi, then C61SEC_DONE. Native post-fix:
//     C61_SLEEP_LIGHT err=0x0 cause=4 TIMER,
//     C61_SLEEP_DEEP_ENTER + C61_SLEEP_DEEP_ARM err=0x0,
//     C61_SLEEP_DEEP_WAKE cause=4 TIMER magic=0 reset=8, then
//     C61SEC_DONE. This is the ONLY live cell concluding on the
//     C61SEC_DONE needle (runFixtureEarly); body asserts the light
//     token, deep enter/arm, deep-wake cause=4 TIMER and DONE
//     (magic=/reset= branch fields are logged, not asserted —
//     they differ between the reset-reason and RTC-NOINIT paths).
//   sdio — INIT-LEVEL PROOF ONLY. Guest tokens pass natively
//     (SDIO6_INIT err=0x0 mode=packet queue=4 recv=256,
//     C61_SDIO_START err=0x0, C61_SDIO_DEINIT done). Body asserts
//     ONLY those init/start/deinit tokens — it makes NO
//     host-transfer / packet-echo claim (E7 wasm SLC bridge C61
//     arm is in repin-28, but host-transfer proof needs its own
//     cell; any FEATURES flip judgement for SDIO stays with the
//     main lane and must be worded init-level only).
//
// === OTHER-CHIP SEC STAGE SHAPES MIRRORED ===
// esp32sim-s31-fixtures3.spec.js secread cell asserts unseeded
// readbacks as exact substrings (FLASHENC_ENABLED=0 FLASHENC_CNT=0 …,
// SECBOOT_ENABLED=0 …); esp32-sweepc2.spec.js asserts
// FLASHENC_ENABLED=0 / SECBOOT_ENABLED=0 the same way. The C61 cells
// below follow that shape with this guest's exact token formats.
//
// === PROBE CELL (live-runnable on any pin) ===
// Served wasm sha == PINNED (live parse), esp32c61 bridge constructs
// @160MHz, lifecycle exports present, served sec-fixture sha/bytes
// == disk == 00c379a7…/424864, plus the gated-kind fixture census.
//
// === LIVE RUN 2026-12-16 (FE md 6325a536, pin 336e528c repin-26) ===
// Fresh build (rm -rf dist, vite 1m18s RC=0, public/version.json
// reverted), own preview :5587 strictPort, served wasm sha256
// 336e528c… == PINNED (curl + in-cell asserted) and served
// esp32c61-sec-fixture.bin sha256 00c379a7… == disk (curl + in-cell
// asserted), serial --workers=1 per cell + one full-spec run,
// software-GL (LIBGL_ALWAYS_SOFTWARE=1 +
// MESA_LOADER_DRIVER_OVERRIDE=llvmpipe + GALLIUM_DRIVER=llvmpipe;
// /usr/lib64/dri/swrast_dri.so + lvp_icd verified),
// TMPDIR=<wt>/.tmp-vitest, backend :5000 health ok. Memory gates
// (two readings >=4096MiB + PSI-full-avg10 <=2 per launch; load1
// reported honestly, launches per the >=4096MiB+PSI rule):
//   build 5488+4784MiB PSI 0.01/0.05 load1 18.35/19.52 (an earlier
//     poll pass read 3386/2994MiB PSI 0.00/2.01 and reset);
//   probe 6677+6749 PSI 0.11/0.06 load1 14.88/14.57;
//   sha 8249+7784 PSI 0.02/0.01 load1 17.45/17.25;
//   ecc 4678+3972 (streak reset) then 6180+6454 PSI 0.00/0.00
//     load1 17.91/17.51;
//   flashenc 5494+5111 PSI 0.23/0.15 load1 17.50/17.94;
//   secboot 4366+3487 / 3346+7103 (resets) then 6586+6309 PSI
//     0.21/0.14 load1 18.45/18.10;
//   full 8524+8265 PSI 0.00/0.00 load1 14.05/13.48.
// Per-cell filtered runs (1 passed 9 skipped each, RC=0), then a
// full-spec run (5 passed, 5 skipped, 1.3m, RC=0):
//   probe PASS: C61SEC_BRIDGE_PROBE shaOk=true digest=336e528c…
//     bridge=1998720 cpuHz=160000000, all 9 lifecycle exports true,
//     fixtureDigest=00c379a7… fixtureBytes=424864; census
//     aesHits=[] psramHits=[] secHits=[esp32c61-sec-NOTICE.txt,
//     esp32c61-sec-fixture.bin] (C61SEC_PROBE_GATES).
//   sha PASS (token found 5810ms filtered / 5095ms full): verbatim
//     C61_HASH err=0 digest=ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad
//     + C61_SHA_BARE err=0 digest=ba7816bf…20015ad busy0 — canonical
//     SHA-256("abc") by both the mbedtls and bare-block paths.
//   ecc PASS (7342ms / 5265ms): C61_ECC_MULT_X=7cf27b188d034f7e8a52380304b51ac3c08969e277f21b35a60b48fc47669978
//     exact (2*G), C61_ECC_MULT done=1 polls=1 x0=0x47669978
//     y0=0x227873d1 conf=0x00000004, software C61_ECC_SIGN err=0 +
//     C61_ECC_SIGN_OK, C61_ECC_VERIFY err=0 + C61_ECC_VERIFY_OK.
//     (C61_ECC_KEYGEN err=0 appears in serial but is NOT asserted —
//     HW keygen tokens are not claimed on this pin.)
//   flashenc PASS (7446ms / 7125ms): verbatim C61_FLASHENC err=0x0
//     cnt=0 enabled=0 ll_cnt=0 bare_cnt=0 bare_parity=0
//     raw30=0x00000000 raw34=0x00000000 raw38=0x00000000.
//   secboot PASS (5110ms / 7331ms): verbatim C61_SECBOOT err=0x0
//     en=0 api=0 ll=0 bare26=0 field_bit=0 raw34=0x00000000.
//   aes/etm/psram/sleep/sdio SKIP-convert (instant, no guest boot,
//     RC=0 in both filtered-by-omission and full runs):
//     C61SEC_AES_GATES haveFixture=false hits=[]; C61SEC_PSRAM_GATES
//     haveFixture=false hits=[]; etm/sleep/sdio gates log
//     haveSecFixture=true with the E4/E3/E7 reasons above.
// Observed downstream in the live serials (NOT asserted as passes —
// these corroborate the gated reasons in-browser on this pin):
// C61_ETM_TOGGLES count=0 level=0 alarm_cb=1, C61_PSRAM size=0
// init=0 linked=0 ptr=0x0 pattern=0, SDIO6_INIT err=0x0
// mode=packet queue=4 recv=256 + C61_SDIO_START err=0x0 +
// C61_SDIO_DEINIT done, C61_SDSPI_MOUNT err=0x103 card=0x0, then
// C61_SLEEP_LIGHT_ENTER + C61_SLEEP_LIGHT_ARM err=0x0 and the guest
// parks in the E3 poll (never C61SEC_DONE) — every live cell above
// concluded on its early token and stopped the board before that
// hang mattered. (FE snapshot serial duplicates chunks in this
// harness — substring-exact asserts are unaffected.) Flash-
// encryption / Secure Boot / SHA / bare-ECC rows are ready for
// main-lane FEATURES flips per those PASSes; AES stays gated (no
// AES·SHA·RSA flip until the aes cell live-passes).
//
// === LIVE RUN 2026-12-16 sec2 (FE md 61fc5c04, pin ccdb5f69 repin-27) ===
// Fresh build (rm -rf dist, vite built in 49.53s RC=0,
// public/version.json reverted), own preview :5591 strictPort
// (127.0.0.1, ss-checked free first), served wasm sha256
// ccdb5f69… == PINNED (live parse from esp32sim-chips.spec.js;
// curl + in-cell asserted) and served sec2 fixtures sha256
// cc07c39c…/802a7fd7… == disk (curl + in-cell asserted), serial
// --workers=1 per cell, software-GL (LIBGL_ALWAYS_SOFTWARE=1 +
// MESA_LOADER_DRIVER_OVERRIDE=llvmpipe + GALLIUM_DRIVER=llvmpipe;
// /usr/lib64/dri/swrast_dri.so + lvp_icd.x86_64.json verified),
// TMPDIR=<wt>/.tmp-vitest, backend :5000 health ok (already up).
// Memory gates (two readings >=4096MiB + PSI-full-avg10 <=2 per
// launch; load1 reported honestly, launches per >=4096MiB+PSI rule):
//   build 6362+7194MiB PSI 0.00/0.00 load1 12.10/11.32 (an initial
//     poll pass read 4039MiB and reset the streak);
//   aes 5339+6553 PSI 0.10/0.04 load1 9.68/9.63;
//   psram 7658+7682 PSI 0.00/0.00 load1 6.73/6.39;
//   sha 4780+7578 PSI 0.00/0.00 load1 5.15/5.22.
// Per-cell filtered runs (1 passed 9 skipped each, RC=0):
//   aes PASS (token found 3038ms): verbatim
//     C61_AES err=0 ct=69c4e0d86a7b0430d8cdb78070b4c55a dec_ok=1
//     — FIPS-197 KAT ct + decrypt round-trip asserted in-guest
//     (dec_ok=1), mbedtls software AES on the stock sec2 bin.
//   psram PASS (5066ms): verbatim
//     C61_PSRAM size=8388608 init=1 linked=1 ptr=0x420609bc pattern=1
//     + C61_PSRAM_OK — sec2-psram SPIRAM=y bin with board attr
//     psramMb:'8'. The IDF Found 8MB PSRAM device boot line was
//     NOT serial-visible in the browser snapshot (verdict
//     found8mbLine=null; 0 hits in dumped serial/run log) — it is
//     logged when visible, never gated on; the guest size/init/
//     linked/pattern/OK tokens above are the hard asserts.
//   sha PASS pin-regression sanity on ccdb5f69 (5122ms): verbatim
//     C61_HASH err=0 digest=ba7816bf…20015ad +
//     C61_SHA_BARE err=0 digest=ba7816bf…20015ad busy0 — canonical
//     SHA-256("abc") still exact on repin-27.
// Census in both sec2 runs: hits=[esp32c61-sec2-NOTICE.txt,
// esp32c61-sec2-fixture.bin, esp32c61-sec2-psram-fixture.bin],
// haveFixture=true. Observed downstream in the live serials (NOT
// asserted): stock-bin C61_PSRAM size=0 init=0 linked=0 pattern=0
// (SPIRAM-off by design) and C61_ETM_TOGGLES count=0 level=0
// alarm_cb=1 on ccdb5f69 too — the etm/sleep/sdio cells therefore
// stay gated untouched. AES·SHA·RSA and PSRAM-C61 rows are ready
// for main-lane FEATURES flips per these PASSes.
//
// === LIVE RUN 2026-12-16 repin-28 un-gate (pin bb8199dd) ===
// Lane agent/c61-ungate28: PREP un-gate (54e614e5) on FE md 5f89fd15,
// then polled FE md for the repin-28 mirror — appeared as 8cfe5fbe
// "wasm(esp32sim): repin bridge bb8199dd (repin-28 from engine
// 5dcc42d; C61 PMU/ETM/SLC/RX + classic BTDM)" ~3 min into polling;
// cherry-picked that one commit (local 4a3d5a41, clean). PINNED ==
// bb8199dd0d06c25435845216e0ad30440a4cbb178ec92d30b8523b41779e6a26.
// Fresh build (rm -rf dist, vite built in 44.74s RC=0,
// public/version.json reverted; disk guard df free 3.0G >= 2.5G
// before build), own preview :5595 strictPort (127.0.0.1, ss-checked
// free), served wasm sha256 bb8199dd… == PINNED + served sec/sec2
// fixtures == disk (curl + in-cell asserted), serial --workers=1 per
// cell, software-GL (LIBGL_ALWAYS_SOFTWARE=1 +
// MESA_LOADER_DRIVER_OVERRIDE=llvmpipe + GALLIUM_DRIVER=llvmpipe;
// /usr/lib64/dri/swrast_dri.so + lvp_icd.x86_64.json verified),
// TMPDIR=<wt>/.tmp-vitest, backend :5000 health ok. Memory gates
// (two readings >=4096MiB + PSI-full-avg10 <=2 per launch; load1
// reported honestly, launches per >=4096MiB+PSI rule):
//   build 9200+9031MiB PSI 0.18/0.09 load1 4.17/5.28;
//   etm#1 (FAIL, below) 5133+4686 PSI 0.13/0.08 load1 11.05/10.65;
//   etm#2 PASS 6944+6927 PSI 0.00/0.00 load1 20.16/19.27;
//   sleep (gates reset at 4600+3696, then 2805/3549 polls; pass
//     5192+5169 PSI 0.01/0.00 load1 9.32/8.15);
//   sdio 4779+6191 PSI 0.00/0.00 load1 6.38/8.45.
// Harness pinpoint (etm#1): RC=1 found=false after 241011ms, but the
// retained serial tail already showed the guest completing the whole
// fixture to C61SEC_DONE (deep-wake in tail) — snapshot serialText is
// a 4000-byte tail (dump exactly 4000 bytes) and mid-guest
// C61_ETM_TOGGLES fell out between 2s polls now that the guest no
// longer hangs in light sleep (on ccdb5f69 the hang kept early
// tokens in the tail). Fix (this commit, opt-in only): runFixtureEarly
// accumulate mode (250ms polls appending every snapshot) for
// etm/sleep/sdio only; default path and all asserts unchanged.
// Per-cell filtered runs (1 passed 9 skipped each, RC=0):
//   etm PASS (token found 6996ms, test 50.0s): verbatim
//     C61_ETM_TOGGLES count=1 level=1 alarm_cb=1 (exact assert; E4
//     routing proven — pre-fix reads count=0) +
//     C61_ETM_COUNT err=0x0 value=63 (native proof value=64; the
//     tick-after-reload field varies 63/64, matched as digits) +
//     all C61_ETM_* install tokens err=0x0.
//   sleep PASS (test 48.7s, concludes on C61SEC_DONE; guest sleep
//     stages are last in app_main — verified in main.c): verbatim
//     C61_SLEEP_LIGHT err=0x0 cause=4 TIMER,
//     C61_SLEEP_DEEP_ENTER + C61_SLEEP_DEEP_ARM err=0x0,
//     C61_SLEEP_DEEP_WAKE cause=4 TIMER magic=0 reset=8,
//     C61SEC_DONE — light TIMER wake and deep TIMER wake boot both
//     proven in-browser on repin-28 (E3). Also observed downstream
//     in the etm accumulated serial (same tokens).
//   sdio PASS INIT-LEVEL ONLY (test 50.3s): verbatim
//     SDIO6_INIT err=0x0 mode=packet queue=4 recv=256 +
//     C61_SDIO_START err=0x0 + C61_SDIO_DEINIT done. This proves
//     ONLY guest SDIO-slave init/start/deinit in-browser on
//     bb8199dd — NO host-transfer/packet-echo claim is made or
//     proven by this cell (that needs its own host-seam cell); any
//     SDIO FEATURES flip judgement is the main lane's and must be
//     worded init-level only.
// ETM and Sleep rows are ready for main-lane FEATURES flips per
// these PASSes; SDIO only as init-level proof (see above).

const HERE = dirname(fileURLToPath(import.meta.url));
const PINNED_WASM_SHA256 = (() => {
  try {
    const src = readFileSync(join(HERE, 'esp32sim-chips.spec.js'), 'utf8');
    const m = /PINNED_WASM_SHA256\s*=\s*'([0-9a-f]{64})'/.exec(src);
    return m ? m[1] : '';
  } catch { return ''; }
})();
const PIN_PREFIX8 = PINNED_WASM_SHA256.slice(0, 8);
// Lane-start pin (repin-26). Gated-reason text names it, but the
// gates below do NOT auto-clear on a repin: the prep bodies are
// unproven, so each gated cell keeps its explicit skip until a
// follow-up lane proves the body live.
const LANE_PIN_PREFIX8 = '336e528c';
// Sec2 follow-up lane pin (repin-27, FE md 61fc5c04): the aes/psram
// cells below un-gate against this pin (live parse must agree).
const SEC2_LANE_PIN_PREFIX8 = 'ccdb5f69';

const SEC_FIXTURE = 'esp32c61-sec-fixture.bin';
const SEC_FIXTURE_URL = '/firmware/esp32c61-sec-fixture.bin';
const SEC_FIXTURE_SHA256 = '00c379a7a6694f5ff42551e782d25cffc418b1f70340f9c1520c16d0c96239f4';
const SEC_FIXTURE_BYTES = 424864;
const SEC2_FIXTURE = 'esp32c61-sec2-fixture.bin';
const SEC2_FIXTURE_URL = '/firmware/esp32c61-sec2-fixture.bin';
const SEC2_FIXTURE_SHA256 = 'cc07c39c362fe134cacf0b6c4dd6f0032af9e78c815601b4532f0ab5fe8ba6d6';
const SEC2_FIXTURE_BYTES = 425600;
const SEC2_PSRAM_FIXTURE = 'esp32c61-sec2-psram-fixture.bin';
const SEC2_PSRAM_FIXTURE_URL = '/firmware/esp32c61-sec2-psram-fixture.bin';
const SEC2_PSRAM_FIXTURE_SHA256 = '802a7fd719c5898e148dbbc669d12e3cc2e0899e253c55ccbdc3af56f16bae35';
const SEC2_PSRAM_FIXTURE_BYTES = 434144;
const fixturePath = (name) => join(HERE, '..', '..', 'public', 'firmware', name);

// Native rev100 tokens (tools/c61-sec/main/main.c formats).
const SHA256_ABC = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
const HASH_LINE = `C61_HASH err=0 digest=${SHA256_ABC}`;
const SHA_BARE_LINE = `C61_SHA_BARE err=0 digest=${SHA256_ABC} busy0`;
const ECC_MULT_X = '7cf27b188d034f7e8a52380304b51ac3c08969e277f21b35a60b48fc47669978';
const ECC_MULT_X_LINE = `C61_ECC_MULT_X=${ECC_MULT_X}`;
const FLASHENC_LINE = 'C61_FLASHENC err=0x0 cnt=0 enabled=0 ll_cnt=0 bare_cnt=0 bare_parity=0 raw30=0x00000000 raw34=0x00000000 raw38=0x00000000';
const SECBOOT_LINE = 'C61_SECBOOT err=0x0 en=0 api=0 ll=0 bare26=0 field_bit=0 raw34=0x00000000';
// stage_aes printf verbatim (main.c:104-108): FIPS-197 Appendix C.1
// ct for key 000102…0f / pt 00112233…ff, dec_ok folds ct-KAT +
// decrypt round-trip, both asserted in-guest.
const AES_LINE = 'C61_AES err=0 ct=69c4e0d86a7b0430d8cdb78070b4c55a dec_ok=1';
// stage_psram printf verbatim (main.c:452-455): ptr varies per boot,
// size/init/linked/pattern exact for the 8 MiB fitted SPIRAM=y build.
const PSRAM_LINE_RE = /C61_PSRAM size=8388608 init=1 linked=1 ptr=0x[0-9a-f]+ pattern=1/;
const PSRAM_FOUND_LINE = 'Found 8MB PSRAM device';

const ONLY = process.env.C61SEC_ONLY || '';
const on = (g) => !ONLY || ONLY === g;

function dumpSerial(name, serial) {
  try {
    fs.mkdirSync('.tmp-vitest/logs', { recursive: true });
    fs.writeFileSync(`.tmp-vitest/logs/${name}`, String(serial || ''));
  } catch { /* diagnostics only */ }
}

// Chromium tree VmRSS (kB) from /proc — CDP ProcessMemory underreports.
function chromiumVmRssKb() {
  let sum = 0;
  try {
    for (const n of readdirSync('/proc')) {
      if (!/^\d+$/.test(n)) continue;
      try {
        if (!readFileSync(`/proc/${n}/cmdline`, 'utf8').includes('chromiumdev_profile')) continue;
        const mm = /VmRSS:\s+(\d+) kB/.exec(readFileSync(`/proc/${n}/status`, 'utf8'));
        if (mm) sum += Number(mm[1]);
      } catch { /* raced exit */ }
    }
  } catch { /* /proc unavailable */ }
  return sum;
}

// Node-side FIXEDBIN census: FE public/firmware entries naming both
// c61 and a kind regex (either order in the filename).
function fixtureCensus(kindRe, tag) {
  const dir = join(HERE, '..', '..', 'public', 'firmware');
  let names = [];
  try { names = readdirSync(dir); } catch { /* missing dir reads as none */ }
  const hits = names.filter((n) => /c61/i.test(n) && kindRe.test(n));
  console.log(`C61SEC_FIXTURE_${tag}`, JSON.stringify({ dir, hits, c61All: names.filter((n) => /c61/i.test(n)) }));
  return hits;
}

async function setupPage(page) {
  page.on('pageerror', (e) => console.log('C61SEC_PAGEERROR:', String(e.message || e).slice(0, 400)));
  page.on('console', (m) => {
    const t = m.text();
    if (/Esp32ScRunner|esp32sim|slavereg|dcset|Error|error|abort|Aborted/i.test(t)) {
      console.log('C61SEC_CONSOLE:', t.slice(0, 400));
    }
  });
  await page.route('**/api/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/compile')) return route.continue();
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });
  await page.addInitScript(() => window.localStorage.setItem('openhw-tour-completed', 'true'));
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 30000 });
  await page.waitForTimeout(3000);
}

async function stopPage(page) {
  await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
  await page.waitForTimeout(1500);
}

// In-page bridge probe of the served pinned wasm (c61-core shape):
// sha256 == PINNED (parsed live from esp32sim-chips.spec.js),
// esp32sim_new_bridge('esp32c61') constructs @160MHz, lifecycle
// exports present, and the served sec-fixture digest/bytes match
// the in-tree bin (00c379a7… / 424864).
async function probeBridge(page) {
  const probe = await page.evaluate(async (expectedSha) => {
    const bytes = new Uint8Array(await (await fetch('/wasm/esp32sim-bridge.wasm')).arrayBuffer());
    const d = await crypto.subtle.digest('SHA-256', bytes);
    const digest = Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, '0')).join('');
    const { instance } = await WebAssembly.instantiate(bytes, {
      env: { host_jit_compile: () => 0, host_jit_release: () => {}, host_log: () => {} },
    });
    const w = instance.exports;
    const mem = () => new Uint8Array(w.memory.buffer);
    const exportNames = [
      'esp32sim_alloc', 'esp32sim_free', 'esp32sim_new_bridge',
      'esp32sim_cpu_hz', 'esp32sim_load', 'esp32sim_boot',
      'esp32sim_run', 'esp32sim_out_take', 'esp32sim_delete',
    ];
    const exportsPresent = {};
    for (const n of exportNames) exportsPresent[n] = typeof w[n] === 'function';
    const buf = new TextEncoder().encode('esp32c61');
    const p = w.esp32sim_alloc(buf.length);
    let emu = 0;
    try {
      mem().set(buf, p);
      emu = Number(w.esp32sim_new_bridge(p, buf.length, 4, 0)) || 0;
    } finally { w.esp32sim_free(p, buf.length); }
    const fixtureBytes = new Uint8Array(await (await fetch('/firmware/esp32c61-sec-fixture.bin')).arrayBuffer());
    const fd = await crypto.subtle.digest('SHA-256', fixtureBytes);
    const fixtureDigest = Array.from(new Uint8Array(fd)).map((b) => b.toString(16).padStart(2, '0')).join('');
    const out = {
      digest,
      shaOk: digest === expectedSha,
      bridge: emu || null,
      cpuHz: emu ? Number(w.esp32sim_cpu_hz(emu)) || 0 : 0,
      exportsPresent,
      fixtureDigest,
      fixtureBytes: fixtureBytes.length,
    };
    if (emu && typeof w.esp32sim_delete === 'function') {
      try { w.esp32sim_delete(emu); } catch { /* probe cleanup */ }
    }
    return out;
  }, PINNED_WASM_SHA256);
  console.log('C61SEC_PIN', JSON.stringify({
    pinned: PINNED_WASM_SHA256, prefix8: PIN_PREFIX8, lanePinPrefix8: LANE_PIN_PREFIX8,
  }));
  console.log('C61SEC_BRIDGE_PROBE', JSON.stringify(probe));
  expect(PINNED_WASM_SHA256, 'PINNED_WASM_SHA256 parse from esp32sim-chips.spec.js').toMatch(/^[0-9a-f]{64}$/);
  expect(probe.shaOk, 'served wasm sha256 != PINNED (live parse from esp32sim-chips.spec.js)').toBe(true);
  expect(probe.bridge, 'esp32sim_new_bridge(esp32c61) null — pin predates the C61 factory arms').toBeTruthy();
  expect(probe.cpuHz).toBe(160000000);
  for (const [name, present] of Object.entries(probe.exportsPresent)) {
    expect(present, `bridge export ${name} missing on pinned wasm`).toBe(true);
  }
  expect(probe.fixtureDigest, 'served sec-fixture sha256 != 00c379a7… (FE committed bin)').toBe(SEC_FIXTURE_SHA256);
  expect(probe.fixtureBytes).toBe(SEC_FIXTURE_BYTES);
  return probe;
}

// Served fixture sha must equal disk sha (c61-wireless shape).
async function assertServedFixture(page, name, expectedSha) {
  const diskPath = fixturePath(name);
  const served = await page.evaluate(async (n) => {
    const bytes = new Uint8Array(await (await fetch(`/firmware/${n}`)).arrayBuffer());
    const d = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, '0')).join('');
  }, name);
  const disk = createHash('sha256').update(readFileSync(diskPath)).digest('hex');
  console.log('C61SEC_FIXTURE_SHA', JSON.stringify({ name, served, disk, expected: expectedSha }));
  expect(served, `${name} served sha != disk sha`).toBe(disk);
  expect(served, `${name} sha != pinned fixture sha`).toBe(expectedSha);
}

// FIXEDBIN board run concluding on an EARLY stage token (not guest
// end): kick the standard OpenHWE2E.run (its forMs budget + needle
// are the harness contract), but poll the live snapshot serial and
// return the moment `needle` lands; the caller then stops the board
// (dispose). This is what lets a cell resolve from tokens already
// seen while the guest later hangs in the E3 light-sleep poll —
// the needle is a stage token, never C61SEC_DONE for early stages.
// The kick's own promise is left unawaited (it resolves harmlessly
// at its budget on a stopped/finished page; each test gets a fresh
// page from beforeEach).
async function runFixtureEarly(page, circuit, needle, { deadlineMs = 240000, accumulate = false, pollMs = 2000 } = {}) {
  const setup = await page.evaluate((c) => window.OpenHWE2E.setupCircuit(c), circuit);
  expect(setup.ok).toBe(true);
  await page.evaluate((o) => { window.__c61secRun = window.OpenHWE2E.run(o); }, {
    forMs: deadlineMs, serialNeedle: needle, telemetryMode: 'detail',
  });
  const t0 = Date.now();
  let serial = '';
  let found = false;
  while (Date.now() - t0 < deadlineMs) {
    const snap = await page.evaluate(() => window.OpenHWE2E.snapshot()).catch(() => null);
    const snapSerial = String(snap?.serialText || '');
    // accumulate (repin-28 etm/sleep/sdio only): snapshot serialText
    // is a 4000-byte tail. On ccdb5f69 the guest hung in light sleep
    // so early tokens stayed in that tail; on repin-28 the guest now
    // runs to C61SEC_DONE and mid-guest tokens (ETM) and pre-reboot
    // tokens (sleep LIGHT) fall out of the tail between 2s polls
    // (proven live: etm run reached DONE with DEEP_WAKE in tail but
    // no ETM line ever observed; dump was exactly 4000 bytes). Fast
    // polls + appending every snapshot retains those tokens;
    // asserts are unchanged substring checks (duplicated chunks in
    // the accumulator are harmless). Default path is unchanged for
    // every other cell.
    serial = accumulate ? `${serial}\n${snapSerial}` : snapSerial;
    if (serial.includes(needle)) { found = true; break; }
    await page.waitForTimeout(pollMs);
  }
  if (found) {
    await page.waitForTimeout(1000);
    const snap = await page.evaluate(() => window.OpenHWE2E.snapshot()).catch(() => null);
    const snapSerial = String(snap?.serialText || '');
    serial = accumulate ? `${serial}\n${snapSerial}` : (snapSerial || serial);
  }
  return { found, elapsedMs: Date.now() - t0, serial };
}

function secCircuit(fixtureUrl, extraAttrs = {}) {
  return {
    components: [{
      id: 'board1', type: 'openhw-esp32c61', x: 100, y: 100,
      attrs: { firmware: fixtureUrl, ...extraAttrs },
    }],
    wires: [],
    code: '// fixed IDF firmware (FIXEDBIN esp32c61 sec fixture)',
  };
}

function secLines(serial) {
  return String(serial || '').split('\n').filter((l) => l.includes('C61_') || l.includes('SDIO6_'));
}

// ---- Repin-28 un-gate (PREP 2026-12-16) ----
// The former ETM_REASON (E4 pending) / SLEEP_REASON (E3 pending) /
// SDIO_REASON (E7 pending) skip constants are removed: those fixes
// are in engine md 5dcc42d1 (repin-28), so the etm/sleep/sdio cells
// below run live on the first pin != ccdb5f69. Do NOT run them on
// ccdb5f69 — the old blocked reasons are in git history + the
// LIVE RUN headers below.

test.describe('esp32sim C61 security (probe + SHA/ECC/flashenc/secboot/AES/PSRAM live on sec2/pin ccdb5f69; ETM/sleep/SDIO un-gated PREP for repin-28)', () => {
  test.setTimeout(420000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  test('probe: served sha == PINNED (live), esp32c61 @160MHz, sec-fixture sha 00c379a7 census', async ({ page }) => {
    test.skip(!on('probe'), 'C61SEC_ONLY filter');
    console.log('C61SEC_PIN', JSON.stringify({
      pinned: PINNED_WASM_SHA256, prefix8: PIN_PREFIX8, lanePinPrefix8: LANE_PIN_PREFIX8,
    }));
    await probeBridge(page);
    // Gated-kind census (logged every probe so a surprise fixture
    // landing is visible in evidence even though cells stay gated).
    const aesHits = fixtureCensus(/sec2|aes/i, 'AES');
    const psramHits = fixtureCensus(/psram|sec2/i, 'PSRAM');
    const secHits = fixtureCensus(/sec/i, 'SEC');
    console.log('C61SEC_PROBE_GATES', JSON.stringify({
      pinned: PIN_PREFIX8, secFixture: SEC_FIXTURE,
      haveSecFixture: existsSync(fixturePath(SEC_FIXTURE)),
      aesHits, psramHits, secHits,
    }));
    console.log('C61SEC_RSS_KB', chromiumVmRssKb());
  });

  test('sha: mbedtls C61_HASH + bare C61_SHA_BARE canonical digest ba7816bf exact (early-token conclude)', async ({ page }) => {
    test.skip(!on('sha'), 'C61SEC_ONLY filter');
    await probeBridge(page);
    await assertServedFixture(page, SEC_FIXTURE, SEC_FIXTURE_SHA256);
    const { found, elapsedMs, serial } = await runFixtureEarly(
      page, secCircuit(SEC_FIXTURE_URL), SHA_BARE_LINE, { deadlineMs: 180000 });
    dumpSerial('c61sec-sha-serial.txt', serial);
    console.log('C61SEC_SHA_VERDICT', JSON.stringify({
      found, elapsedMs, needle: SHA_BARE_LINE, lines: secLines(serial), tail: serial.slice(-1500),
    }));
    console.log('C61SEC_RSS_KB', chromiumVmRssKb());
    expect(found, `sha token not seen within deadline; tail: ${serial.slice(-800)}`).toBe(true);
    // Both stages, exact canonical digest (main.c printf formats).
    expect(serial).toContain(HASH_LINE);
    expect(serial).toContain(SHA_BARE_LINE);
    await stopPage(page);
  });

  test('ecc: bare ECC_MULT_X == 2G exact + software SIGN_OK/VERIFY_OK (no HW keygen assert on this pin)', async ({ page }) => {
    test.skip(!on('ecc'), 'C61SEC_ONLY filter');
    await probeBridge(page);
    await assertServedFixture(page, SEC_FIXTURE, SEC_FIXTURE_SHA256);
    // Conclude on VERIFY_OK (last of the asserted tokens; MULT_X and
    // SIGN_OK precede it within the same snapshot tail). Guest then
    // continues to FLASHENC/SECBOOT/ETM/.../sleep-hang — not waited on.
    const { found, elapsedMs, serial } = await runFixtureEarly(
      page, secCircuit(SEC_FIXTURE_URL), 'C61_ECC_VERIFY_OK', { deadlineMs: 240000 });
    dumpSerial('c61sec-ecc-serial.txt', serial);
    console.log('C61SEC_ECC_VERDICT', JSON.stringify({
      found, elapsedMs, lines: secLines(serial), tail: serial.slice(-1500),
    }));
    console.log('C61SEC_RSS_KB', chromiumVmRssKb());
    expect(found, `ecc token not seen within deadline; tail: ${serial.slice(-800)}`).toBe(true);
    // Bare ECC_MULT point multiplication: 2*G x-coord exact.
    expect(serial).toContain(ECC_MULT_X_LINE);
    expect(serial).toMatch(/C61_ECC_MULT done=1 polls=\d+ x0=0x[0-9a-f]{8} y0=0x[0-9a-f]{8} conf=0x[0-9a-f]{8}/);
    // Software ECDSA (committed bin: MBEDTLS_HARDWARE_ECC=n,
    // MBEDTLS_HARDWARE_ECDSA_VERIFY=n). Tokens only — r/s bytes are
    // random per boot and are never asserted. HW keygen tokens are
    // deliberately NOT asserted on pin 336e528c (E1/E2 fix 3960a930
    // not in pin): no C61_ECC_KEYGEN err=0 expectation here.
    expect(serial).toContain('C61_ECC_SIGN err=0');
    expect(serial).toContain('C61_ECC_SIGN_OK');
    expect(serial).toContain('C61_ECC_VERIFY err=0');
    expect(serial).toContain('C61_ECC_VERIFY_OK');
    await stopPage(page);
  });

  test('flashenc: unseeded efuse readback C61_FLASHENC cnt=0 enabled=0 (all paths agree)', async ({ page }) => {
    test.skip(!on('flashenc'), 'C61SEC_ONLY filter');
    await probeBridge(page);
    await assertServedFixture(page, SEC_FIXTURE, SEC_FIXTURE_SHA256);
    const { found, elapsedMs, serial } = await runFixtureEarly(
      page, secCircuit(SEC_FIXTURE_URL), FLASHENC_LINE, { deadlineMs: 240000 });
    dumpSerial('c61sec-flashenc-serial.txt', serial);
    console.log('C61SEC_FLASHENC_VERDICT', JSON.stringify({
      found, elapsedMs, lines: secLines(serial), tail: serial.slice(-1200),
    }));
    console.log('C61SEC_RSS_KB', chromiumVmRssKb());
    expect(found, `flashenc token not seen within deadline; tail: ${serial.slice(-800)}`).toBe(true);
    // Exact line: IDF API cnt/enabled + LL helper + guest bare decode
    // of SPI_BOOT_CRYPT_CNT [25:23]@+0x30 all read the unseeded 0
    // (S31 secread-cell shape, C61 token format). Seeded agreement
    // would need E5 fixed first — not claimed here.
    expect(serial).toContain(FLASHENC_LINE);
    await stopPage(page);
  });

  test('secboot: unseeded efuse readback C61_SECBOOT en=0 (all paths agree)', async ({ page }) => {
    test.skip(!on('secboot'), 'C61SEC_ONLY filter');
    await probeBridge(page);
    await assertServedFixture(page, SEC_FIXTURE, SEC_FIXTURE_SHA256);
    const { found, elapsedMs, serial } = await runFixtureEarly(
      page, secCircuit(SEC_FIXTURE_URL), SECBOOT_LINE, { deadlineMs: 240000 });
    dumpSerial('c61sec-secboot-serial.txt', serial);
    console.log('C61SEC_SECBOOT_VERDICT', JSON.stringify({
      found, elapsedMs, lines: secLines(serial), tail: serial.slice(-1200),
    }));
    console.log('C61SEC_RSS_KB', chromiumVmRssKb());
    expect(found, `secboot token not seen within deadline; tail: ${serial.slice(-800)}`).toBe(true);
    // Exact line: IDF API en + LL helper + bare bit26@+0x34 + field
    // bit all read the unseeded 0 (S31 secread-cell shape).
    expect(serial).toContain(SECBOOT_LINE);
    await stopPage(page);
  });

  test('aes: sec2 AES FIPS-197 KAT exact ct + dec_ok=1 (software AES, early-token conclude)', async ({ page }) => {
    test.skip(!on('aes'), 'C61SEC_ONLY filter');
    // Census logging kept from the gated era (hits now expected to
    // include the sec2 bins landed at FE md 61fc5c04).
    const hits = fixtureCensus(/sec2|aes/i, 'AES');
    console.log('C61SEC_AES_GATES', JSON.stringify({
      pinned: PIN_PREFIX8, sec2LanePinPrefix8: SEC2_LANE_PIN_PREFIX8,
      haveFixture: existsSync(fixturePath(SEC2_FIXTURE)), hits,
      fixture: SEC2_FIXTURE, fixtureSha256: SEC2_FIXTURE_SHA256, fixtureBytes: SEC2_FIXTURE_BYTES,
    }));
    await probeBridge(page);
    await assertServedFixture(page, SEC2_FIXTURE, SEC2_FIXTURE_SHA256);
    // Conclude on the exact full AES line (2nd stage, right after
    // HASH, in the sec2 guest). Software mbedtls AES only — C61 has
    // no AES peripheral (SOC_AES_SUPPORTED absent), so this asserts
    // the guest's FIPS-197 KAT + decrypt round-trip, never HW AES.
    const { found, elapsedMs, serial } = await runFixtureEarly(
      page, secCircuit(SEC2_FIXTURE_URL), AES_LINE, { deadlineMs: 240000 });
    dumpSerial('c61sec-aes-serial.txt', serial);
    console.log('C61SEC_AES_VERDICT', JSON.stringify({
      found, elapsedMs, needle: AES_LINE, lines: secLines(serial), tail: serial.slice(-1200),
    }));
    console.log('C61SEC_RSS_KB', chromiumVmRssKb());
    expect(found, `aes token not seen within deadline; tail: ${serial.slice(-800)}`).toBe(true);
    // Exact line: err=0, FIPS-197 Appendix C.1 ct, dec_ok=1 (ct KAT
    // and round-trip both folded in-guest). Never loosened.
    expect(serial).toContain(AES_LINE);
    await stopPage(page);
  });

  test('etm: GPTimer alarm -> GPIO20 toggles (un-gated PREP for repin-28 / E4)', async ({ page }) => {
    test.skip(!on('etm'), 'C61SEC_ONLY filter');
    const hits = fixtureCensus(/sec/i, 'SEC');
    console.log('C61SEC_ETM_GATES', JSON.stringify({
      pinned: PIN_PREFIX8, haveSecFixture: hits.includes(SEC_FIXTURE), hits,
    }));
    // ---- Live body (un-gated PREP for repin-28: E4 fix + repin;
    // run only on pin != ccdb5f69 — on ccdb5f69 this reads
    // count=0 level=0 alarm_cb=1 by design. The sec fixture itself
    // is already present, so this stage needs no new bin) ----
    await probeBridge(page);
    await assertServedFixture(page, SEC_FIXTURE, SEC_FIXTURE_SHA256);
    const { found, elapsedMs, serial } = await runFixtureEarly(
      page, secCircuit(SEC_FIXTURE_URL), 'C61_ETM_TOGGLES', { deadlineMs: 240000, accumulate: true, pollMs: 250 });
    dumpSerial('c61sec-etm-serial.txt', serial);
    console.log('C61SEC_ETM_VERDICT', JSON.stringify({
      found, elapsedMs, lines: secLines(serial), tail: serial.slice(-1500),
    }));
    expect(found, `etm token not seen within deadline; tail: ${serial.slice(-800)}`).toBe(true);
    for (const tok of ['C61_ETM_CHAN err=0x0', 'C61_ETM_TASK err=0x0', 'C61_ETM_TIMER err=0x0',
      'C61_ETM_EVENT err=0x0', 'C61_ETM_CONNECT err=0x0', 'C61_ETM_ENABLE err=0x0',
      'C61_ETM_ALARMCFG err=0x0', 'C61_ETM_TIMERSTART err=0x0']) {
      expect(serial, `etm install token missing: ${tok}`).toContain(tok);
    }
    // Routing proof (pre-fix native fault: count=0 level=0
    // alarm_cb=1). Post-fix engine native proof is exactly
    // C61_ETM_TOGGLES count=1 level=1 alarm_cb=1 — the guest
    // busy-poll exits at the first autoreload wrap (see E4
    // resolution in engine c61-sec evidence), so exactly one
    // toggle/alarm is the proven outcome, NOT ~10. Asserted exact.
    expect(serial).toContain('C61_ETM_TOGGLES count=1 level=1 alarm_cb=1');
    // Native post-fix: C61_ETM_COUNT err=0x0 value=64 (ticks after
    // reload; the one timing-variable field — 63 seen in v2-stock
    // native logs — so value is matched as digits, err exact).
    expect(serial).toMatch(/C61_ETM_COUNT err=0x0 value=\d+/);
    await stopPage(page);
  });

  test('psram: SPIRAM=y sec2 guest reports sized+patterned PSRAM 8MiB (psramMb=8, early-token conclude)', async ({ page }) => {
    test.skip(!on('psram'), 'C61SEC_ONLY filter');
    // Census logging kept from the gated era (hits now expected to
    // include the sec2-psram bin landed at FE md 61fc5c04).
    const hits = fixtureCensus(/psram|sec2/i, 'PSRAM');
    console.log('C61SEC_PSRAM_GATES', JSON.stringify({
      pinned: PIN_PREFIX8, sec2LanePinPrefix8: SEC2_LANE_PIN_PREFIX8,
      haveFixture: existsSync(fixturePath(SEC2_PSRAM_FIXTURE)), hits,
      fixture: SEC2_PSRAM_FIXTURE, fixtureSha256: SEC2_PSRAM_FIXTURE_SHA256,
      fixtureBytes: SEC2_PSRAM_FIXTURE_BYTES,
      boardAttrs: { psramMb: '8' },
    }));
    await probeBridge(page);
    await assertServedFixture(page, SEC2_PSRAM_FIXTURE, SEC2_PSRAM_FIXTURE_SHA256);
    // psramMb:'8' board attr per the esp32sc-runner.ts psramMb
    // override (0..16) and the esp32sim-psram.spec.js precedent; the
    // runner passes it to esp32sim_new_bridge for esp32c61 (cfg
    // default 0). FIXEDBIN firmware needs no compile-time fqbnOpts
    // (that knob only steers sketch compilation in psram.spec.js).
    // Conclude on C61_PSRAM_OK (printed by stage_psram iff the
    // SPIRAM pattern check passed, right after the size line).
    const { found, elapsedMs, serial } = await runFixtureEarly(
      page, secCircuit(SEC2_PSRAM_FIXTURE_URL, { psramMb: '8' }), 'C61_PSRAM_OK', { deadlineMs: 240000 });
    dumpSerial('c61sec-psram-serial.txt', serial);
    const foundLine = String(serial).split('\n').find((l) => l.includes(PSRAM_FOUND_LINE)) || null;
    console.log('C61SEC_PSRAM_VERDICT', JSON.stringify({
      found, elapsedMs, found8mbLine: foundLine, lines: secLines(serial), tail: serial.slice(-1500),
    }));
    console.log('C61SEC_RSS_KB', chromiumVmRssKb());
    expect(found, `psram token not seen within deadline; tail: ${serial.slice(-800)}`).toBe(true);
    // Native fixed shape (SPIRAM=y, 8 MiB fitted): exact size/init/
    // linked/pattern (ptr varies per boot — the only wildcard).
    // Never the SPIRAM-off size=0/init=0/linked=0 token. The IDF
    // Found-8MB boot line is logged above when serial-visible; the
    // guest C61_PSRAM line + OK are the hard asserts.
    expect(serial).toMatch(PSRAM_LINE_RE);
    expect(serial).toContain('C61_PSRAM_OK');
    await stopPage(page);
  });

  test('sleep: light TIMER wake + deep TIMER wake boot to C61SEC_DONE (un-gated PREP for repin-28 / E3)', async ({ page }) => {
    test.skip(!on('sleep'), 'C61SEC_ONLY filter');
    const hits = fixtureCensus(/sec/i, 'SEC');
    console.log('C61SEC_SLEEP_GATES', JSON.stringify({
      pinned: PIN_PREFIX8, haveSecFixture: hits.includes(SEC_FIXTURE), hits,
    }));
    // ---- Live body (un-gated PREP for repin-28: E3 fix + repin;
    // run only on pin != ccdb5f69. Guest order verified in main.c
    // app_main: stage_sleep_light then stage_sleep_deep are LAST on
    // the first boot; on a fixed engine light sleep returns, deep
    // sleep reboots, and the wake boot prints C61_SLEEP_DEEP_WAKE +
    // SDIO/SDSPI stages + C61SEC_DONE — so this cell concludes on
    // C61SEC_DONE via runFixtureEarly. This is the ONLY live cell
    // allowed a DONE needle — every other cell concludes on its
    // early token) ----
    await probeBridge(page);
    await assertServedFixture(page, SEC_FIXTURE, SEC_FIXTURE_SHA256);
    const { found, elapsedMs, serial } = await runFixtureEarly(
      page, secCircuit(SEC_FIXTURE_URL), 'C61SEC_DONE', { deadlineMs: 300000, accumulate: true, pollMs: 250 });
    dumpSerial('c61sec-sleep-serial.txt', serial);
    console.log('C61SEC_SLEEP_VERDICT', JSON.stringify({
      found, elapsedMs, lines: secLines(serial), tail: serial.slice(-2000),
    }));
    expect(found, `sleep DONE token not seen within deadline; tail: ${serial.slice(-800)}`).toBe(true);
    // Native post-fix tokens verbatim (main.c stage_sleep_light/
    // stage_sleep_deep + wake boot; cause 4 = ESP_SLEEP_WAKEUP_TIMER):
    //   C61_SLEEP_LIGHT err=0x0 cause=4 TIMER
    //   C61_SLEEP_DEEP_ENTER / C61_SLEEP_DEEP_ARM err=0x0
    //   C61_SLEEP_DEEP_WAKE cause=4 TIMER magic=0 reset=8 (native;
    //   magic/reset branch fields logged in verdict lines, not
    //   asserted — they differ by wake path)
    expect(serial).toContain('C61_SLEEP_LIGHT_ENTER');
    expect(serial).toContain('C61_SLEEP_LIGHT_ARM err=0x0');
    expect(serial).toMatch(/C61_SLEEP_LIGHT err=0x0 cause=4 TIMER/);
    expect(serial).toContain('C61_SLEEP_DEEP_ENTER');
    expect(serial).toContain('C61_SLEEP_DEEP_ARM err=0x0');
    expect(serial).toMatch(/C61_SLEEP_DEEP_WAKE cause=4 TIMER/);
    expect(serial).toContain('C61SEC_DONE');
    await stopPage(page);
  });

  test('sdio: guest SDIO-slave init/start/deinit tokens only — NO host-transfer claim (un-gated PREP for repin-28 / E7, init-level only)', async ({ page }) => {
    test.skip(!on('sdio'), 'C61SEC_ONLY filter');
    const hits = fixtureCensus(/sec/i, 'SEC');
    console.log('C61SEC_SDIO_GATES', JSON.stringify({
      pinned: PIN_PREFIX8, haveSecFixture: hits.includes(SEC_FIXTURE), hits,
    }));
    // ---- Live body (un-gated PREP for repin-28: E7 fix + repin;
    // INIT-LEVEL SCOPE ONLY — asserts ONLY the guest
    // init/start/deinit tokens below. Packet echo / host transfer
    // needs its own cell + FE host-seam proof and is NOT asserted
    // here; do not word any PASS from this cell as SDIO host
    // transfer — a FEATURES flip judgement, if any, is the main
    // lane's and must be init-level only) ----
    await probeBridge(page);
    await assertServedFixture(page, SEC_FIXTURE, SEC_FIXTURE_SHA256);
    const { found, elapsedMs, serial } = await runFixtureEarly(
      page, secCircuit(SEC_FIXTURE_URL), 'C61_SDIO_DEINIT done', { deadlineMs: 240000, accumulate: true, pollMs: 250 });
    dumpSerial('c61sec-sdio-serial.txt', serial);
    console.log('C61SEC_SDIO_VERDICT', JSON.stringify({
      found, elapsedMs, lines: secLines(serial).filter((l) => l.includes('SDIO')), tail: serial.slice(-1500),
    }));
    expect(found, `sdio token not seen within deadline; tail: ${serial.slice(-800)}`).toBe(true);
    // Guest tokens verbatim (tools/c61-sec/main/main.c stage_sdio;
    // note the INIT line has no C61_ prefix).
    expect(serial).toContain('SDIO6_INIT err=0x0 mode=packet queue=4 recv=256');
    expect(serial).toContain('C61_SDIO_START err=0x0');
    expect(serial).toContain('C61_SDIO_DEINIT done');
    await stopPage(page);
  });
});
