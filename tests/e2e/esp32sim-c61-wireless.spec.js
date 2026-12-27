import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { createHash } from 'crypto';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

// ESP32-C61 wireless rows — Wi-Fi / BLE / ESP-NOW (FE lane, 2026-12-16,
// FE md 0132dd8f + pin 336e528c repin-26): FIXEDBIN live cells. BLE is
// LIVE on pin 336e528c. Wi-Fi + ESP-NOW ran LIVE on repin-27 pin
// ccdb5f69 (FE md d891d4b9, engine ModemBb 2282d560 present): both TX
// sides pass, both RX sides fail (C61 RX delivery to the guest ROM) —
// see the repin-27 live run + repin-28 RX gate below; asserts are
// unchanged. The compiled-app route stays blocked upstream; no new
// C61 firmware fixture is built in this lane (fixtures landed FE md
// 2194d366, NOTICE 0132dd8f).
//
// Filter: C61W_ONLY=probe|wifi|ble|espnow (serial, --workers=1).
//
// === FIXTURES (FE public/firmware, NOTICE esp32c61-wireless-NOTICE.txt) ===
//   esp32c61-wifi-fixture.bin    ce349533b9528bad83bceccc86c9008a5eeeb21540e7ea5aafd0501898f0705d
//   esp32c61-ble-fixture.bin     57d0158bd37694600ae861ff240a2b8cbd4e456e52b03cff7858898e77cb9edd
//   esp32c61-ble-symbols.elf     fbe2eff126de9694ed443abc2de56a5ad39bb01c449b20ab8624e61fe6691db3 (25 symbols)
//   esp32c61-espnow-fixture.bin  91d50d4091adea76724c40b4aab47242c5fef95249d37ce3b59bc7c910e48611
// Guests: engine tools/c61-{wifi,ble,espnow}/main/main.c (IDF v5.5.4).
//
// === BLE LIVE (this pin 336e528c, repin-26) ===
// NimBLE transport (esp32c61/src/ble.rs) is unaffected by ModemBb.
// Live body mirrors esp32sim-s31-ble.spec.js: board openhw-esp32c61,
// attrs {firmware: esp32c61-ble-fixture.bin, bleElfUrl:
// esp32c61-ble-symbols.elf, ble:'1', bleConnect:'connect'} (runner
// startBle installs esp32sim_ble_virtual from bleElfUrl). Guest
// tokens (tools/c61-ble/main/main.c verbatim):
//   BLE_ADV_START name=ESP32C61_BLE svc=181a , C61BLE_DONE
// Host truth (runner 'BLE host truth' JSON, s31-ble shape):
//   elfRc=0 connect='connect' connectRc=0, lines contain
//   ' advertising ', 'service=181a', 'name="ESP32C61_BLE"',
//   'connected handle=0x0001 guest=peripheral'.
// Native proof (engine, rev100 ROM, --ble --elf symbols):
//   BLE_ADV_START name=ESP32C61_BLE svc=181a -> C61BLE_DONE, engine
//   advertising line service=181a (evidence c61-wireless-fixture).
//
// === REPIN-27 GATE (Wi-Fi + ESP-NOW) ===
// Pin 336e528c (repin-26 from engine 3f88e59f) INCLUDES the C61 GDMA
// fix but NOT engine ModemBb 2282d560 (landed on engine md after
// repin-26): C61 IQ-est _new (+0x450 start -> +0x47c bit16 +
// +0x8d0 bits21:20), PWDET +0x808/+0x80c, freq-sw +0x1c/+0x28 pairs.
// In-browser Wi-Fi/ESP-NOW guests spin in phy_init on this pin, so
// both cells skip-convert (test.skip condition true while PINNED ==
// 336e528c…) with REPIN27_REASON below; live bodies are ready and
// auto-unskip when the main lane mirrors repin-27 (first pin with
// 2282d560; PINNED_WASM_SHA256 parsed live from esp32sim-chips.spec.js
// changes). Native post-fix proofs: Wi-Fi C61WIFI_WIFI_START err=0x0,
// SCAN_START err=0x0 (SCAN n=0 native no-AP), C61WIFI_DONE; ESP-NOW
// ESPNOW_INIT/CHAN/PEER err=0x0, ESPNOW_SEND_CB status=0,
// ESPNOW_TX cb_seen=1, ESPNOW_DONE (RX seen=0 native; loopback
// reinjection is FE-side via espnowLoopback).
// Wi-Fi body mirrors esp32sim-wireless-chips.spec.js C5 shape:
// gateway:'1' virtual AP (:5030, room wirechips-wifi-c61), scan-first
// then join ESP-GUEST; asserts from tools/c61-wifi/main/main.c:
// C61WIFI_WIFI_START err=0x0, SCAN_START err=0x0, SCAN n>=1,
// SCAN-SSID=ESP-GUEST, C61WIFI_GOT_IP ip=192.168.4.*, STATUS=3,
// IP=192.168.4.*, SSID=ESP-GUEST, C61WIFI_DONE.
// ESP-NOW body mirrors the S31 loopback shape (esp32sim-wireless-chips
// / s31-fixtures3): attrs espnowLoopback:'1', asserts from
// tools/c61-espnow/main/main.c: ESPNOW_SEND_CB status=0,
// ESPNOW_TX cb_seen=1 status=0, runner 'ESP-NOW loopback truth'
// injected, ESPNOW_RX len=9 first=0x43 payload=C61ESPNOW, ESPNOW_DONE.
//
// === REPIN-27 LIVE RUN 2026-12-16 (pin ccdb5f69) + REPIN-28 RX GATE ===
// On ccdb5f69 both live bodies ran and failed RX-only (full evidence
// in the LIVE RUN section below): Wi-Fi scan sees no AP (SCAN n=0,
// STATUS=6, IP=0.0.0.0) and ESP-NOW RX_WAIT seen=0 despite loopback
// injected rc=0, while every TX token passes. Both cells are now
// skip-convert gated on pin ccdb5f69 (RX_GATED below), auto-clearing
// when PINNED moves to the first repin-28 pin with C61 RX delivery.
//
// === LIVE RUN 2026-12-16 (FE md 0132dd8f, pin 336e528c repin-26) ===
// Fresh build 66s (rm -rf dist, public/version.json reverted), own
// preview :5579 strictPort, served wasm sha256 336e528cba4ce9e7… ==
// PINNED (curl-verified) + fixture shas ce349533…/57d0158b…/fbe2eff1…/
// 91d50d40… == disk, serial --workers=1, software-GL
// LIBGL_ALWAYS_SOFTWARE=1 + MESA_LOADER_DRIVER_OVERRIDE=llvmpipe +
// GALLIUM_DRIVER=llvmpipe (/usr/lib64/dri/swrast_dri.so verified),
// TMPDIR=<wt>/.tmp-vitest, backend :5000 health ok. Gates (two
// readings >=4096MiB + PSI-full-avg10 <=2; load1 reported honestly,
// launches per >=4096+PSI rule): build 5865+5233MiB PSI 0.00 load1
// 17.74/13.09; probe 8268+6218MiB PSI 0.00 load1 18.67; ble
// 4123+5089MiB PSI 0.00 load1 20.88/20.29 (a 4033MiB reading reset
// the streak first); wifi 6287+4098MiB PSI 0.00 load1 20.61; espnow
// 4530+4813MiB PSI 0.00 load1 23.05.
//   probe PASS (5.5s test; 1 passed 3 skipped 21.1s RC=0):
//     C61CHIPW_BRIDGE_PROBE shaOk=true digest=336e528c… bridge=1998720
//     cpuHz=160000000, ALL exports true, wifiRc=0 wifiStaRc=0,
//     ble={commandConnectRc:1, virtualGarbageRc:1, virtualTakeLen:0,
//     hciTakeCount:0, hciRxPushRc:1, forwardMode0Rc:0, forwarding:0},
//     espnow={take0:0, lenBadIndex:0, ptrBadIndex:0, shortFrameRc:1,
//     receiveRc:0, takeAfterReceive:0, frameLen:31}.
//   ble PASS LIVE (1.7m test; 1 passed 3 skipped 2.0m RC=0):
//     guest serial verbatim: BLE_NIMBLE_INIT err=0x0,
//     BLE_GAP_INIT rc=0 name=ESP32C61_BLE, advertising started!,
//     BLE_ADV_START name=ESP32C61_BLE svc=181a, C61BLE_DONE;
//     host truth verbatim: {"elfRc":0,"connect":"connect",
//     "connectRc":0,"lines":["[ble] t=0.227811s advertising
//     service=181a name=\"ESP32C61_BLE\"
//     data=02010603031a180d0945535033324336315f424c45020a8003190002021c00",
//     "[ble] t=0.248325s connected handle=0x0001 guest=peripheral"]};
//     served bin 57d0158b… + elf fbe2eff1… == disk (asserted in-cell);
//     RSS 317124 kB. BLE row ready for main-lane FEATURES flip.
//   wifi SKIP-convert repin-27 (5.0s test, no guest boot, RC=0):
//     C61W_WIFI_GATES {"pinned":"336e528c","repin27Gated":true,
//     "haveFixture":true,"sha":"ce349533"}; annotation verbatim in
//     REPIN27_REASON below (BLOCKED-pin repin-27 … 2282d560 …
//     phy_init … Body ready — do not assert live on 336e528c).
//   espnow SKIP-convert repin-27 (4 skipped, RC=0, no guest boot):
//     C61W_ESPNOW_GATES {"pinned":"336e528c","repin27Gated":true,
//     "haveFixture":true,"sha":"91d50d40"}; same REPIN27_REASON
//     annotation + census hits=[esp32c61-espnow-fixture.bin].
//   Wi-Fi/ESP-NOW rows stay gated until repin-27 mirrors 2282d560;
//   their live bodies above then auto-unskip (PINNED moves).
//
// === LIVE RUN 2026-12-16 (FE md d891d4b9, pin ccdb5f69 repin-27) ===
// Fresh build 61s (rm -rf dist, public/version.json reverted clean),
// own preview :5579 strictPort, served wasm sha256 ccdb5f69… == PINNED
// (curl-verified) + fixtures ce349533…/91d50d40… == disk, serial
// --workers=1, software-GL LIBGL_ALWAYS_SOFTWARE=1 +
// MESA_LOADER_DRIVER_OVERRIDE=llvmpipe + GALLIUM_DRIVER=llvmpipe
// (/usr/lib64/dri/swrast_dri.so verified), TMPDIR=<wt>/.tmp-vitest,
// backend :5000 health ok. Gateway :5030 was DOWN at spawn (curl
// exit 7 on /api/network-gateway + /api/status + /); relaunched
// detached from a fresh build of openhw-unified-gateway c0a864e
// (2026-12-13 tip; in-tree binary Oct 20 + stock Dec 8 both stale)
// to <wt>/.tmp-vitest/openhw-gw-fresh, GATEWAY_PORT=5030, log
// <wt>/.tmp-vitest/gateway.log, left running; health = HTTP 400 on
// /api/network-gateway (upgrade required, the spec convention).
// Gates (two readings >=4096MiB + PSI-full-avg10 <=2 before each heavy
// phase; load1 reported honestly, launches per >=4096+PSI rule):
// gateway build 4829+5074MiB PSI 0.03/0.01 load1 17.86/18.53; FE build
// 6918+6472MiB PSI 0.31/0.14 load1 20.46/18.45 (earlier polls 3298/
// 3696/3396MiB reset the streak); espnow 8404+6239MiB PSI 0.00 load1
// 11.10/10.86; wifi 7047+7213MiB PSI 0.00 load1 11.15/11.19.
// In-cell bridge probe (both runs, verbatim shape):
//   C61CHIPW_BRIDGE_PROBE {"shaOk":true,"digest":"ccdb5f69…",
//   "bridge":1998752,"cpuHz":160000000, ALL exports true,
//   "wifiRc":0,"wifiStaRc":0, espnow receiveRc=0 …} — served-sha
//   mismatch and phy_init spin both excluded (guests pass init).
//   espnow FAIL RX-only (1 failed 3 skipped, RC=1, 2.2m, RSS
//   309432 kB): guest verbatim ESPNOW_INIT err=0x0,
//   ESPNOW_CHAN err=0x0 chan=6, ESPNOW_RECV_CB err=0x0,
//   ESPNOW_SEND_CB_REG err=0x0, ESPNOW_PEER err=0x0,
//   ESPNOW_SEND_BEGIN, ESPNOW_SEND_CB status=0, ESPNOW_SEND err=0x0,
//   ESPNOW_TX cb_seen=1 status=0, ESPNOW_RX_WAIT seen=0,
//   ESPNOW_DONE; host truth {"state":"injected","rc":0,"frames":1,
//   "len":48,"chip":"esp32c61","missingExport":null}; verdict
//   pass=false reason "serial missing needle: ESPNOW_RX len=9
//   first=0x43" (spec line 672). TX + injection proven; the guest
//   recv callback never fires on the reinjected frame.
//   wifi FAIL RX-only (1 failed 3 skipped, RC=1, 2.2m, RSS
//   470620 kB): guest verbatim C61WIFI_WIFI_START err=0x0,
//   SCAN_START err=0x0, SCAN_GETNUM err=0x0, SCAN n=0,
//   C61WIFI_SETCFG ssid=ESP-GUEST err=0x0, C61WIFI_CONNECT
//   ssid=ESP-GUEST err=0x0, station retry/connect fail x3,
//   C61WIFI_WAIT ssid=ESP-GUEST bits=0x2, "Failed to connect to
//   SSID:ESP-GUEST", STATUS=6, IP=0.0.0.0, SSID=ESP-GUEST,
//   C61WIFI_DONE; no SCAN-SSID=ESP-GUEST, no C61WIFI_GOT_IP. Host:
//   gateway status {"room":"wirechips-wifi-c61","ip":"","up":true},
//   gateway frames {"out":0,"in":1}, boot log virtual AP
//   'ESP-GUEST'. First assert to trip is C61WIFI_START (line 546):
//   the retained serial snapshot starts mid phy-rate spam at
//   I(136)ms, so that early token fell out of the ring — secondary
//   to the substantive scan/join failure above. Verdict needle
//   C61WIFI_DONE was found (ok/pass true, reasons []).
// Pinpoint (common RX-only pattern): TX proven in both cells;
// RX undelivered in both (AP beacons -> SCAN n=0, assoc responses ->
// connect fail, reinjected ESP-NOW -> seen=0) on the chip-generic
// runner (esp32sim_wifi ssid=ESP-GUEST rc0, ethernet relay, gateway
// up in-room) — pointing at esp32c61 RX-ring consumption on this
// pin (esp32c61/src/bus.rs wifi_air_step/wifi_rx_deliver vs the ROM
// reader), i.e. engine-side, not gateway absence, not a sha/docs
// mismatch. Both cells re-gated on ccdb5f69 below (RX_GATED); live
// bodies and asserts unchanged, auto-unskip on the repin-28 pin.
// Re-gate verified same day (C61W_ONLY=wifi, gates 6342+7091MiB PSI
// 0.00 load1 12.10/10.64): RC=0, 4 skipped, C61W_WIFI_GATES
// {"pinned":"ccdb5f69","repin27Gated":false,"rxGated":true,
// "haveFixture":true,"sha":"ce349533"}.
// BLE/probe not re-run as standalone cells on this pin (probe ran
// in-cell in both live bodies above; BLE PASS stands from 6325a536).
//
// === LIVE RUN 2026-12-16 repin-28 (pin bb8199dd, RX_GATED auto-cleared) ===
// Lane agent/c61-ungate28 (same pin/build/preview as the sec-spec
// repin-28 run in esp32sim-c61-sec.spec.js: FE md 5f89fd15 + PREP
// 54e614e5 + cherry-picked repin mirror 8cfe5fbe (local 4a3d5a41),
// fresh build 44.74s RC=0, preview :5595 strictPort, served wasm
// bb8199dd… == PINNED + fixtures == disk, software-GL, TMPDIR=<wt>/
// .tmp-vitest, backend :5000 health ok). Gateway :5030 was UP the
// whole lane — sibling openhw-gw-fresh pid 697345 (HTTP 400 on
// /api/network-gateway = upgrade-required convention); never
// touched/killed, no relaunch needed. RX_GATED verified false by
// reading the spec logic (PINNED bb8199dd… !== ccdb5f69…) and in-cell
// gates logs below (rxGated:false). Memory gates (two readings
// >=4096MiB + PSI-full-avg10 <=2; load1 honest):
//   espnow 6125+6819MiB PSI 0.00 load1 12.67/14.29;
//   wifi#1 (FAIL trunc.) polls 3966/3780 reset then 5724+5776 PSI
//     0.00 load1 9.52/11.01;
//   wifi#2 (FAIL trunc.) 8587+7399 PSI 0.00 load1 7.60/6.95;
//   wifi#3 PASS 5126+4587 PSI 0.00 load1 6.25/6.19.
//   espnow PASS (1 passed 3 skipped, RC=0, 2.5m): gates
//     {"pinned":"bb8199dd","repin27Gated":false,"rxGated":false};
//     guest verbatim ESPNOW_INIT err=0x0, ESPNOW_CHAN err=0x0 chan=6,
//     ESPNOW_PEER err=0x0, ESPNOW_SEND_CB status=0,
//     ESPNOW_TX cb_seen=1 status=0,
//     ESPNOW_RX len=9 first=0x43 payload=C61ESPNOW (RX_WAIT seen=1),
//     ESPNOW_DONE; host truth {"state":"injected","rc":0,"frames":1,
//     "len":48,"chip":"esp32c61","missingExport":null} — RX delivery
//     to the guest proven on repin-28 (was seen=0 on ccdb5f69).
//   wifi PASS (1 passed 3 skipped, RC=0, 2.5m) after two harness-
//     truncation FAILs: wifi#1/#2 verdicts were already ok/pass=true
//     with SCAN n=1, SCAN-SSID=ESP-GUEST, C61WIFI_GOT_IP
//     ip=192.168.4.2, STATUS=3, C61WIFI_DONE in the retained serial;
//     sole failing assert both times was the early banner
//     C61WIFI_START (spec line 638) falling out of the 4000-byte
//     snapshot tail inside the phy-init spam burst (Node-side
//     accumulate polls ~500ms effective still missed it: 0x START/
//     NVS in a 1.9MB accumulated dump). Fix (this commit, wifi cell
//     only, asserts unchanged): runFixture accumulate mode now uses
//     an in-page 10ms snapshot poller. wifi#3 verbatim:
//     C61WIFI_START captured, C61WIFI_WIFI_START err=0x0,
//     SCAN_START err=0x0, SCAN n=1, SCAN-SSID=ESP-GUEST,
//     C61WIFI_GOT_IP ip=192.168.4.4, STATUS=3, IP=192.168.4.4,
//     SSID=ESP-GUEST, C61WIFI_DONE; verdict ok/pass=true reasons[];
//     gateway status {"room":"wirechips-wifi-c61","ip":"…","up":true}
//     (DHCP .2/.3/.4 across the three runs on the shared :5030 pool).
//     Wi-Fi scan+join+DHCP RX path proven on repin-28 (was SCAN n=0/
//     STATUS=6 on ccdb5f69). Wi-Fi and ESP-NOW rows are ready for
//     main-lane FEATURES flips per these PASSes.
//
// === HISTORICAL FIXEDBIN AUDIT (2026-12-15 probe lane, superseded by
// the fixture landing in FE md 2194d366 / NOTICE 0132dd8f above) ===
// FE public/firmware has NO C61 wireless fixture: `ls public/firmware`
// matching c61/wifi/ble/espnow yields only esp32c61_rev100_rom.elf (the
// ROM) plus other chips' bins (esp32sc-c3-ble-*, esp32sc-c6-hci-ble-*,
// esp32s31-{wifi,ble,espnow}-*). Engine esp32c61/ has NO firmware/ dir
// and no .bin at all (`find esp32c61 -iname '*.bin'` empty); its tests
// are native Rust (wifi.rs/net.rs/radio_thread.rs/zigbee_frame.rs/...).
// So no C6-style FIXEDBIN+symbols live cell can run today: the wifi/ble/
// espnow cells below bridge-probe, then skip-convert with the precise
// blocker. They un-skip when a C61 FIXEDBIN (or the compile path) lands
// and the mirrored live bodies (recipes at the bottom) are implemented.
//
// === COMPILE-PATH AUDIT (known blocked; one fresh re-probe in wifi cell) ===
// arduino-esp32 boards.txt has the hidden esp32c61 board (3.3.10 :991-992
// hide=true) but NO esp32c61-libs tool package in any published core
// (3.3.11/3.3.12/3.3.13/4.0.0, stable+dev — FQBN lane a249e3f0: backend
// :5000 job 1e32f705-ac7b-432b-8745-af09d0c84874 failed 400
// "Invalid value for 'FILENAME': Path
// '{runtime.tools.esp32c61-libs.path}/bin/bootloader_qio_80m.elf' does
// not exist"; control esp32c6 job bab31d58 done). On this md the FE
// resolver returns the sentinel unsupported:esp32c61:no-arduino-compile
// (hardwareUtils.js:121-122; BOARD_FQBN.esp32c61 deliberately absent,
// simulatorConstants.js:96-101) instead of falling back to Uno. The wifi
// live cell re-probes the explicit-FQBN backend compile ONCE per run and
// logs the stage/job/error verbatim; ble/espnow cite the same blocker.
//
// === ENGINE TRUTH BEHIND THE PROBE (pinned 5bf4cf95 wasm) ===
// Wi-Fi: esp32c61 WifiMac 802.11 MAC at 0x600A4000 + ModemBb (wifi.rs);
// SocBus::attach_wifi always Ok (soc.rs:113-116), attach_wifi_station
// (soc.rs:117ff). wasm esp32sim_wifi / esp32sim_wifi_sta return 0 on
// attach, 1 on bad spec / no-radio chip (P4 alone for _sta). C61-DELTA
// row "Wi-Fi / BLE / 802.15.4 kept": SOC_WIFI_SUPPORTED/HE, MAC v3.
// BLE: esp32c61/src/ble.rs:1 "Native NimBLE transport" — NOT Bluedroid
// VHCI like C5. enable() requires ELF symbols esp_bt_controller_init/
// _enable, hci_transport_host_callback_register, r_ble_hci_trans_buf_*,
// ble_transport_to_ll_{cmd,acl}_impl and esp_app_desc.idf_ver v5.5.x
// (ble.rs enable(); soc.rs:79). Without hooks, ble_virtual_command
// errors "BLE requires --ble and the application ELF" (ble.rs:142) ->
// wasm rc 1; HCI push without forwarding errors -> rc 1 (peer.rs
// push_hci). No guest ELF exists for C61, so esp32sim_ble_virtual can
// only be probed negatively (garbage ELF -> rc 1) in this lane.
// ESP-NOW: SocBus take/receive_espnow_frames delegate to the shared
// StationLink (soc.rs:148-152; native proof soc.rs:390-404). wasm
// esp32sim_espnow_receive refuses len outside 28..=1518 with rc 1 and
// queues a valid peer frame with rc 0; take drains guest TX (empty on
// a fresh construct).
// 802.15.4/Zigbee/Thread stay N/A for C61: SOC_IEEE802154_SUPPORTED is
// commented out in IDF v5.5.4 soc_caps.h:28 (ZB_MAC source exists) —
// not part of this lane's rows.
//
// === PROBE CELL (live-runnable now) ===
// Constructs esp32c61 bridges in-page from the served pinned wasm and
// records every wireless export + rc verbatim (C61CHIPW_PROBE log). The
// expects are the engine-contract rcs above, never loosened to fit.
//
// === HISTORICAL LIVE RUN (2026-12-15, FE md 6692d4f6, pin 5bf4cf95 repin-22, fresh
// build 38.05s rm -rf dist, own preview :5573 strictPort served sha256
// 5bf4cf9576ceaf65... verified curl-side, serial --workers=1,
// software-GL LIBGL_ALWAYS_SOFTWARE=1 + MESA_LOADER_DRIVER_OVERRIDE=
// llvmpipe + GALLIUM_DRIVER=llvmpipe (mesa /usr/lib64/dri/swrast_dri.so
// verified), TMPDIR=<wt>/.tmp-vitest; gates: build 6161+6555 MiB avail
// load1 8.24/7.37 PSI-full 0.06; probe run 6410+8382 MiB load1 7.49/6.36
// PSI 0.04; full run 5073+4372 MiB load1 10.55/11.19 PSI 0.00 — waits
// taken when siblings pushed load1 to 16.75 / MemAvailable to 1324):
//   probe PASS (5.4s in full run; also PASS probe-only 20.4s):
//     C61CHIPW_BRIDGE_PROBE shaOk=true digest=5bf4cf95... bridge=1998720
//     cpuHz=160000000, ALL exports true (wifi/wifiSta/wifiNearby/netmon,
//     bleVirtual/Command/Take/Hci*/Forward*/Nearby, espnowTake/Ptr/Len/
//     Receive, ethernetRelay), wifiRc=0 wifiStaRc=0,
//     ble={commandConnectRc:1, virtualGarbageRc:1, virtualTakeLen:0,
//     hciTakeCount:0, hciRxPushRc:1, forwardMode0Rc:0, forwarding:0},
//     espnow={take0:0, lenBadIndex:0, ptrBadIndex:0, shortFrameRc:1,
//     receiveRc:0, takeAfterReceive:0, frameLen:31}.
//   wifi/ble/espnow SKIP-convert (BLOCKED precise, full skip text in
//     test annotations): fixture censuses hits=[] for all three kinds
//     (c61All=[esp32c61_rev100_rom.elf] only); fresh compile re-probe
//     job 518b3eff-e7ae-4b52-809e-178ac2c2e640 stage=failed httpStatus=
//     400 execMs=1308 — "Invalid value for 'FILENAME': Path
//     '{runtime.tools.esp32c61-libs.path}/bin/bootloader_qio_80m.elf'
//     does not exist" (identical to FQBN-lane job 1e32f705).
//   Full run: 1 passed, 3 skipped, 0 failed (21.1s, RC=0). Per-row:
//     Wi-Fi/BLE/ESP-NOW guest-live BLOCKED upstream; engine bridge
//     seams all READY at rc0/1-contract above — rows un-skip only with
//     a C61 FIXEDBIN or esp32c61-libs + FQBN flip (recipes below).
//
// === FOLLOW-UP RECIPES (2026-12-15, now implemented as live bodies
// below: BLE live on 336e528c; Wi-Fi/ESP-NOW live-run on ccdb5f69
// 2026-12-16 with TX proven and RX re-gated on repin-28, above) ===
// Wi-Fi: scan-first-then-join STA sketch + gateway bench scenery
//   (mirror esp32sim-wireless-chips.spec.js C5 wifi cell, room
//   wirechips-wifi-c61, board openhw-esp32c61) — needs FQBN flip or a
//   C61 FIXEDBIN wifi bin; assert guest join+DHCP serial + AP stats.
// BLE: NimBLE guest (the ble.rs hook set above + IDF v5.5.x ELF) via
//   FIXEDBIN+symbols ELF (mirror esp32sc-ble.spec.js C3 shape) or a
//   compiled NimBLE sketch once libs ship; assert advertising +
//   connected lines from the virtual controller host truth. Do NOT
//   clone the C5 Bluedroid VHCI shape blindly — check the fixture's
//   symbols against ble.rs enable() first.
// ESP-NOW: espnowLoopback:'1' single-board cell (mirror the S31
//   FIXEDBIN cell in esp32sim-s31-fixtures3.spec.js / C3-C5 cells in
//   esp32sim-wireless-chips.spec.js); assert ESPNOW_SEND_CB status=0
//   guest-side + runner 'ESP-NOW loopback truth' injected host-side.
// A C61 IDF build needs the v6.1/5.5.4 tree + esp32c61-libs-equivalent
// libs; that fixture build is explicitly out of scope here.

const HERE = dirname(fileURLToPath(import.meta.url));
const PINNED_WASM_SHA256 = (() => {
  try {
    const src = readFileSync(join(HERE, 'esp32sim-chips.spec.js'), 'utf8');
    const m = /PINNED_WASM_SHA256\s*=\s*'([0-9a-f]{64})'/.exec(src);
    return m ? m[1] : '';
  } catch { return ''; }
})();

const ONLY = process.env.C61W_ONLY || '';
const on = (g) => !ONLY || ONLY === g;
const C61_FQBN = 'esp32:esp32:esp32c61';

// Repin-26 pin (FE md d5d7a358, engine 3f88e59f): includes C61 GDMA
// fix, excludes engine ModemBb 2282d560. Wi-Fi/ESP-NOW guests spin in
// phy_init on this pin; repin-27 (first pin with 2282d560) clears the
// gate because PINNED_WASM_SHA256 moves off this sha.
const PRE_REPIN27_PINNED_SHA256 = '336e528cba4ce9e7913881c7f703176ad804331d56139ae1ee030c3d457a6358';
const PIN_PREFIX8 = PINNED_WASM_SHA256.slice(0, 8);
const REPIN27_GATED = PINNED_WASM_SHA256 === PRE_REPIN27_PINNED_SHA256;
const REPIN27_REASON = `BLOCKED-pin repin-27: Wi-Fi/ESP-NOW FIXEDBIN live body is implemented below but gated on pin ${PIN_PREFIX8 || '(unparsed)'} — current pin 336e528c (repin-26 from engine 3f88e59f) predates engine ModemBb fix 2282d560 (C61 IQ-est _new +0x450 start -> +0x47c bit16 + +0x8d0 bits21:20, PWDET +0x808/+0x80c, freq-sw +0x1c/+0x28 pairs), so guests spin in phy_init in-browser. Awaiting repin-27 (first pin containing 2282d560; main lane mirrors and PINNED_WASM_SHA256 in esp32sim-chips.spec.js moves off 336e528c, which auto-clears this gate). BLE is unaffected (esp32c61 NimBLE transport) and runs live on 336e528c. Native post-fix: Wi-Fi C61WIFI_WIFI_START err=0x0 SCAN_START err=0x0 SCAN n=0 (no-AP native) C61WIFI_DONE; ESP-NOW ESPNOW_INIT/CHAN/PEER err=0x0 ESPNOW_SEND_CB status=0 ESPNOW_TX cb_seen=1 ESPNOW_DONE (RX seen=0 native; loopback reinjection FE-side). Body ready — do not assert live on 336e528c.`;

// Repin-27 pin ccdb5f69 (FE md d891d4b9, engine ModemBb 2282d560):
// live run 2026-12-16 proves TX only — Wi-Fi SCAN n=0 / STATUS=6 /
// IP=0.0.0.0 and ESP-NOW RX_WAIT seen=0 despite injected rc=0 (see
// LIVE RUN section above). RX_GATED skip-converts both cells while
// PINNED == ccdb5f69; repin-28 (first pin with C61 RX delivery to
// the guest ROM) clears it because PINNED moves off this sha.
const C61_RX_PINNED_SHA256 = 'ccdb5f69344f5f4d67624e68ca735668eac483a54bc70223d094d3b5831f7bd0';
const RX_GATED = PINNED_WASM_SHA256 === C61_RX_PINNED_SHA256;
const RX_REASON = `BLOCKED-pin repin-28 (C61 RX delivery): live run 2026-12-16 on pin ${PIN_PREFIX8 || '(unparsed)'} (repin-27, engine ModemBb 2282d560 present, served sha verified in-cell) proves TX only: Wi-Fi C61WIFI_WIFI_START err=0x0 SCAN_START err=0x0 but SCAN n=0 (no ESP-GUEST seen), STATUS=6 IP=0.0.0.0, no C61WIFI_GOT_IP, gateway status {"room":"wirechips-wifi-c61","ip":"","up":true} frames in=1/out=0; ESP-NOW ESPNOW_SEND_CB status=0 ESPNOW_TX cb_seen=1 status=0 + runner loopback truth {"state":"injected","rc":0,"frames":1,"len":48,"chip":"esp32c61"} but ESPNOW_RX_WAIT seen=0 and no ESPNOW_RX len=9. RX-only pattern (beacons, assoc responses and the reinjected ESP-NOW frame all undelivered to the guest) on the chip-generic runner with a live :5030 gateway points at esp32c61 RX-ring consumption (bus.rs wifi_air_step/wifi_rx_deliver vs the ROM reader) on this pin. Awaiting repin-28 (first pin > ccdb5f69 with the C61 RX-delivery fix; PINNED moving off ccdb5f69 auto-clears this gate). Do not assert live on ccdb5f69.`;

const WIFI_FIXTURE = 'esp32c61-wifi-fixture.bin';
const WIFI_FIXTURE_SHA256 = 'ce349533b9528bad83bceccc86c9008a5eeeb21540e7ea5aafd0501898f0705d';
const BLE_FIXTURE = 'esp32c61-ble-fixture.bin';
const BLE_FIXTURE_SHA256 = '57d0158bd37694600ae861ff240a2b8cbd4e456e52b03cff7858898e77cb9edd';
const BLE_ELF = 'esp32c61-ble-symbols.elf';
const BLE_ELF_SHA256 = 'fbe2eff126de9694ed443abc2de56a5ad39bb01c449b20ab8624e61fe6691db3';
const ESPNOW_FIXTURE = 'esp32c61-espnow-fixture.bin';
const ESPNOW_FIXTURE_SHA256 = '91d50d4091adea76724c40b4aab47242c5fef95249d37ce3b59bc7c910e48611';
const GW_URL = 'ws://127.0.0.1:5030/api/network-gateway';
const fixturePath = (name) => join(HERE, '..', '..', 'public', 'firmware', name);

let workerLines = [];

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

function truthLine(needle) {
  const line = workerLines.find((l) => l.includes(needle));
  if (!line) return null;
  try { return JSON.parse(line.slice(line.indexOf('{'))); } catch { return null; }
}

async function gatewayUp() {
  try {
    await fetch('http://127.0.0.1:5030/api/network-gateway', { signal: AbortSignal.timeout(3000) });
    return true;
  } catch { return false; }
}

async function setupPage(page) {
  workerLines = [];
  page.on('pageerror', (e) => console.log('C61W_PAGEERROR:', String(e.message || e).slice(0, 400)));
  page.on('console', (m) => {
    const t = m.text();
    if (/Esp32ScRunner|esp32sim|Error|error|abort|Aborted/i.test(t)) {
      workerLines.push(t);
      console.log('C61W_CONSOLE:', t.slice(0, 600));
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

// FIXEDBIN board run (esp32sim-c61-media runFixture shape).
async function runFixture(page, circuit, needle, opts = {}) {
  const setup = await page.evaluate((c) => window.OpenHWE2E.setupCircuit(c), circuit);
  expect(setup.ok).toBe(true);
  const { accumulate = false, ...runOpts } = opts;
  if (!accumulate) {
    const verdict = await page.evaluate((o) => window.OpenHWE2E.run(o), {
      forMs: 120000, serialNeedle: needle, telemetryMode: 'detail', ...runOpts,
    });
    const snapSerial = String((await page.evaluate(() => window.OpenHWE2E.snapshot()))?.serialText || '');
    return { verdict, serial: snapSerial + String(verdict.serial || '') };
  }
  // accumulate (wifi cell only, repin-28): snapshot serialText is a
  // 4000-byte tail, so the guest's first token C61WIFI_START falls
  // out before the run resolves (proven live on repin-27 and again
  // on repin-28: verdict ok/pass with SCAN n=1/GOT_IP/DONE in the
  // tail, sole failing assert the truncated early C61WIFI_START at
  // spec line 638). Kick the run unawaited and poll-accumulate
  // snapshots every 250ms until it resolves; asserts unchanged.
  // Default path above is unchanged for ble/espnow.
  const forMs = runOpts.forMs || 120000;
  // In-page 10ms snapshot poller: Node-side polls (~500ms effective
  // under load, two evaluates per iteration) still miss tokens
  // emitted inside the >4000-char phy-init burst between polls
  // (proven: accumulated dump had 0x C61WIFI_START/NVS while
  // WIFI_START-onwards were captured). In-page interval polls the
  // runner snapshot without round-trips.
  await page.evaluate(() => {
    window.__c61wAcc = [];
    window.__c61wTimer = setInterval(() => {
      try {
        const s = String(window.OpenHWE2E.snapshot()?.serialText || '');
        if (s) window.__c61wAcc.push(s);
      } catch { /* snapshot raced */ }
    }, 10);
  });
  await page.evaluate((o) => {
    window.__c61wDone = false;
    window.__c61wRun = window.OpenHWE2E.run(o).then((v) => { window.__c61wDone = true; return v; });
  }, { forMs: 120000, serialNeedle: needle, telemetryMode: 'detail', ...runOpts });
  const t0 = Date.now();
  while (Date.now() - t0 < forMs + 60000) {
    const done = await page.evaluate(() => window.__c61wDone === true).catch(() => false);
    if (done) break;
    await page.waitForTimeout(250);
  }
  const verdict = await page.evaluate(() => window.__c61wRun);
  const serial = await page.evaluate(() => {
    clearInterval(window.__c61wTimer);
    return (window.__c61wAcc || []).join('\n');
  }).catch(() => '');
  const snapSerial = String((await page.evaluate(() => window.OpenHWE2E.snapshot()))?.serialText || '');
  return { verdict, serial: `${serial}\n${snapSerial}${String(verdict.serial || '')}` };
}

async function stopPage(page) {
  await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
  await page.waitForTimeout(1500);
}

// Served fixture sha must equal disk sha (s31-ble shape); returns verdict logs.
async function assertServedFixture(page, name, expectedSha) {
  const diskPath = fixturePath(name);
  const served = await page.evaluate(async (n) => {
    const bytes = new Uint8Array(await (await fetch(`/firmware/${n}`)).arrayBuffer());
    const d = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, '0')).join('');
  }, name);
  const disk = createHash('sha256').update(readFileSync(diskPath)).digest('hex');
  console.log('C61W_FIXTURE_SHA', JSON.stringify({ name, served, disk, expected: expectedSha }));
  expect(served, `${name} served sha != disk sha`).toBe(disk);
  expect(served, `${name} sha != pinned fixture sha`).toBe(expectedSha);
}

// In-page wireless bridge probe on fresh esp32c61 constructs (one per
// subsystem so attaches never interfere): served-wasm sha, export
// census, Wi-Fi AP + STA attach rcs, BLE negative rcs (command/garbage
// ELF/HCI push before any virtual controller), ESP-NOW take/receive
// rcs on the native synthetic frame from esp32c61/src/soc.rs tests.
async function bridgeProbe(page) {
  const r = await page.evaluate(async () => {
    const bytes = new Uint8Array(await (await fetch('/wasm/esp32sim-bridge.wasm')).arrayBuffer());
    const d = await crypto.subtle.digest('SHA-256', bytes);
    const digest = Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, '0')).join('');
    const { instance } = await WebAssembly.instantiate(bytes, {
      env: { host_jit_compile: () => 0, host_jit_release: () => {}, host_log: () => {} },
    });
    const w = instance.exports;
    const mem = () => new Uint8Array(w.memory.buffer);
    const withText = (s, f) => {
      const buf = new TextEncoder().encode(s);
      const p = w.esp32sim_alloc(buf.length);
      try { mem().set(buf, p); return f(p, buf.length); } finally { w.esp32sim_free(p, buf.length); }
    };
    const withBytes = (buf, f) => {
      const p = w.esp32sim_alloc(buf.length);
      try { mem().set(buf, p); return f(p, buf.length); } finally { w.esp32sim_free(p, buf.length); }
    };
    const has = (n) => typeof w[n] === 'function';
    const names = Object.keys(w);
    const out = {
      digest,
      exports: {
        wifi: has('esp32sim_wifi'), wifiSta: has('esp32sim_wifi_sta'),
        wifiNearby: has('esp32sim_wifi_nearby'), netmon: has('esp32sim_netmon'),
        bleVirtual: has('esp32sim_ble_virtual'), bleVirtualCommand: has('esp32sim_ble_virtual_command'),
        bleVirtualTake: has('esp32sim_ble_virtual_take'), blePtr: has('esp32sim_ble_ptr'),
        bleHciTake: has('esp32sim_ble_hci_take'), bleHciPtr: has('esp32sim_ble_hci_ptr'),
        bleHciLen: has('esp32sim_ble_hci_len'), bleHciRxPush: has('esp32sim_ble_hci_rx_push'),
        bleForwardMode: has('esp32sim_ble_forward_mode'), bleForwarding: has('esp32sim_ble_forwarding'),
        bleNearby: has('esp32sim_ble_nearby'),
        espnowTake: has('esp32sim_espnow_take'), espnowPtr: has('esp32sim_espnow_ptr'),
        espnowLen: has('esp32sim_espnow_len'), espnowReceive: has('esp32sim_espnow_receive'),
        ethernetRelay: has('esp32sim_ethernet_relay'),
      },
      bleExports: names.filter((n) => n.startsWith('esp32sim_ble')).sort(),
      bridge: null, cpuHz: 0,
      wifiRc: null, wifiStaRc: null,
      ble: null, espnow: null,
    };
    const newBridge = () => Number(withText('esp32c61', (p, n) => w.esp32sim_new_bridge(p, n, 4, 0))) || 0;
    const del = (emu) => { if (emu && typeof w.esp32sim_delete === 'function') { try { w.esp32sim_delete(emu); } catch { /* probe cleanup */ } } };

    // Wi-Fi AP attach on a fresh construct (attach_wifi always Ok on C61).
    let emu = newBridge();
    out.bridge = emu || null;
    if (emu) {
      out.cpuHz = Number(w.esp32sim_cpu_hz(emu)) || 0;
      if (out.exports.wifi) out.wifiRc = Number(withText('ssid=C61WPROBE', (p, n) => w.esp32sim_wifi(emu, p, n)));
      del(emu);
    }
    // Wi-Fi STA attach (virtual station joining the guest's own AP).
    emu = newBridge();
    if (emu) {
      if (out.exports.wifiSta) out.wifiStaRc = Number(withText('ssid=C61WPROBE', (p, n) => w.esp32sim_wifi_sta(emu, p, n)));
      del(emu);
    }
    // BLE negatives on a fresh construct with no virtual controller:
    // command -> rc1 (ble.rs:142 hooks-empty error), garbage ELF -> rc1
    // (elf parse refuses), takes -> 0 queued, HCI push -> rc1
    // (forwarding not enabled), forward-mode 0 -> rc0 (remembered).
    emu = newBridge();
    if (emu) {
      const ble = {};
      if (out.exports.bleVirtualCommand) ble.commandConnectRc = Number(withText('connect', (p, n) => w.esp32sim_ble_virtual_command(emu, p, n)));
      if (out.exports.bleVirtual) ble.virtualGarbageRc = Number(withBytes(new TextEncoder().encode('not-an-elf-c61wireless-probe'), (p, n) => w.esp32sim_ble_virtual(emu, p, n)));
      if (out.exports.bleVirtualTake) ble.virtualTakeLen = Number(w.esp32sim_ble_virtual_take(emu)) || 0;
      if (out.exports.bleHciTake) ble.hciTakeCount = Number(w.esp32sim_ble_hci_take(emu)) || 0;
      if (out.exports.bleHciRxPush) ble.hciRxPushRc = Number(withBytes(new Uint8Array([1, 0, 0, 3, 0, 0, 0]), (p, n) => w.esp32sim_ble_hci_rx_push(emu, p, n)));
      if (out.exports.bleForwardMode) ble.forwardMode0Rc = Number(w.esp32sim_ble_forward_mode(emu, 0));
      if (out.exports.bleForwarding) ble.forwarding = Number(w.esp32sim_ble_forwarding(emu)) || 0;
      out.ble = ble;
      del(emu);
    }
    // ESP-NOW on a fresh construct: take empty, bad-index ptr/len,
    // short frame refused (wasm 28..=1518 gate), valid peer frame from
    // esp32c61/src/soc.rs native test queued rc0, TX take still 0.
    emu = newBridge();
    if (emu) {
      const espnow = {};
      if (out.exports.espnowTake) espnow.take0 = Number(w.esp32sim_espnow_take(emu)) || 0;
      if (out.exports.espnowLen) espnow.lenBadIndex = Number(w.esp32sim_espnow_len(emu, 0)) || 0;
      if (out.exports.espnowPtr) espnow.ptrBadIndex = Number(w.esp32sim_espnow_ptr(emu, 0)) || 0;
      if (out.exports.espnowReceive) espnow.shortFrameRc = Number(withBytes(new Uint8Array(10), (p, n) => w.esp32sim_espnow_receive(emu, p, n)));
      const frame = [0xd0, 0x00, 0x00, 0x00,
        2, 3, 4, 5, 6, 8, 2, 3, 4, 5, 6, 7, 2, 3, 4, 5, 6, 7,
        0x10, 0x00, 0x7f, 0x18, 0xfe, 0x34, 0x01, 0x68, 0x69];
      if (out.exports.espnowReceive) espnow.receiveRc = Number(withBytes(new Uint8Array(frame), (p, n) => w.esp32sim_espnow_receive(emu, p, n)));
      if (out.exports.espnowTake) espnow.takeAfterReceive = Number(w.esp32sim_espnow_take(emu)) || 0;
      espnow.frameLen = frame.length;
      out.espnow = espnow;
      del(emu);
    }
    return out;
  });
  console.log('C61CHIPW_BRIDGE_PROBE', JSON.stringify({
    shaOk: r.digest === PINNED_WASM_SHA256, digest: r.digest, bridge: r.bridge, cpuHz: r.cpuHz,
    exports: r.exports, bleExports: r.bleExports,
    wifiRc: r.wifiRc, wifiStaRc: r.wifiStaRc, ble: r.ble, espnow: r.espnow,
  }).slice(0, 2400));
  expect(PINNED_WASM_SHA256, 'PINNED_WASM_SHA256 parse from esp32sim-chips.spec.js').toMatch(/^[0-9a-f]{64}$/);
  expect(r.digest).toBe(PINNED_WASM_SHA256);
  return r;
}

// Node-side FIXEDBIN census: FE public/firmware entries naming both
// c61 and the wireless kind (either order).
function fixtureCensus(kind) {
  const dir = join(HERE, '..', '..', 'public', 'firmware');
  let names = [];
  try { names = readdirSync(dir); } catch { /* missing dir reads as none */ }
  const hits = names.filter((n) => /c61/i.test(n) && new RegExp(kind, 'i').test(n));
  console.log(`C61W_FIXTURE_${kind.toUpperCase()}`, JSON.stringify({ dir, hits, c61All: names.filter((n) => /c61/i.test(n)) }));
  return hits;
}

const fixtureBlocker = (kind, name, sha) =>
  `BLOCKED-fixture: C61 ${kind} FIXEDBIN ${name} (sha256 ${sha}) absent from FE public/firmware (census above); BLE also needs ${BLE_ELF} (${BLE_ELF_SHA256}) for the runner bleElfUrl install. Fixtures landed FE md 2194d366 / NOTICE 0132dd8f — restore the pair under public/firmware to un-skip.`;

test.describe('esp32sim C61 wireless (probe + Wi-Fi/BLE/ESP-NOW live-gated)', () => {
  test.setTimeout(360000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  test('probe: esp32c61 constructs @160MHz; wifi/ble/espnow exports + rcs verbatim on pinned bridge', async ({ page }) => {
    test.skip(!on('probe'), 'C61W_ONLY filter');
    const r = await bridgeProbe(page);
    expect(r.bridge, 'esp32sim_new_bridge(esp32c61) null — pin predates the C61 factory arms').toBeTruthy();
    expect(r.cpuHz).toBe(160000000);
    // Export census (engine-contract names, wasm/src/{s3,ble,espnow}.rs).
    for (const [k, v] of Object.entries(r.exports)) expect(v, `bridge export ${k} missing on pinned wasm`).toBe(true);
    // Wi-Fi: AP attach + virtual-STA attach both rc0 on a C61 construct.
    expect(r.wifiRc, 'esp32sim_wifi(ssid=C61WPROBE) on esp32c61').toBe(0);
    expect(r.wifiStaRc, 'esp32sim_wifi_sta(ssid=C61WPROBE) on esp32c61').toBe(0);
    // BLE negatives on a fresh construct with no controller installed
    // (the positive live path is the ble cell below, FIXEDBIN+symbols).
    expect(r.ble, 'ble probe section ran').toBeTruthy();
    expect(r.ble.commandConnectRc, 'ble_virtual_command(connect) without controller ELF').toBe(1);
    expect(r.ble.virtualGarbageRc, 'ble_virtual(garbage ELF)').toBe(1);
    expect(r.ble.virtualTakeLen, 'ble_virtual_take with nothing queued').toBe(0);
    expect(r.ble.hciTakeCount, 'ble_hci_take with forwarding off').toBe(0);
    expect(r.ble.hciRxPushRc, 'ble_hci_rx_push without forwarding').toBe(1);
    expect(r.ble.forwardMode0Rc, 'ble_forward_mode(0) remembered pre-boot').toBe(0);
    expect(r.ble.forwarding, 'ble_forwarding after mode 0').toBe(0);
    expect(r.bleExports).toContain('esp32sim_ble_virtual');
    expect(r.bleExports).toContain('esp32sim_ble_virtual_command');
    expect(r.bleExports).toContain('esp32sim_ble_virtual_take');
    expect(r.bleExports).toContain('esp32sim_ble_hci_rx_push');
    // ESP-NOW: empty TX take, short frame refused, valid peer queued.
    expect(r.espnow, 'espnow probe section ran').toBeTruthy();
    expect(r.espnow.take0, 'espnow_take on fresh construct').toBe(0);
    expect(r.espnow.lenBadIndex, 'espnow_len(0) with nothing taken').toBe(0);
    expect(r.espnow.ptrBadIndex, 'espnow_ptr(0) with nothing taken').toBe(0);
    expect(r.espnow.shortFrameRc, 'espnow_receive(10-byte frame) below the 28-byte wasm gate').toBe(1);
    expect(r.espnow.receiveRc, 'espnow_receive(valid ESP-NOW action frame)').toBe(0);
    expect(r.espnow.takeAfterReceive, 'espnow_take after peer receive (no guest TX)').toBe(0);
  });

  test('wifi: guest STA scan+join via gateway virtual AP (FIXEDBIN live PASS on repin-28 / C61 RX delivery)', async ({ page }) => {
    test.skip(!on('wifi'), 'C61W_ONLY filter');
    const hits = fixtureCensus('wifi');
    console.log('C61W_WIFI_GATES', JSON.stringify({
      pinned: PINNED_WASM_SHA256.slice(0, 8), repin27Gated: REPIN27_GATED, rxGated: RX_GATED,
      haveFixture: existsSync(fixturePath(WIFI_FIXTURE)), fixture: WIFI_FIXTURE, sha: WIFI_FIXTURE_SHA256.slice(0, 8),
    }));
    // Repin-27 gate: on pin 336e528c guests spin in phy_init (no
    // ModemBb 2282d560) — skip-convert instantly, no guest boot.
    test.skip(REPIN27_GATED, `${REPIN27_REASON} Fixture census hits=[${hits.join(', ')}]. Live body below mirrors esp32sim-wireless-chips.spec.js C5 (gateway:'1', room wirechips-wifi-c61, scan-first then join ESP-GUEST).`);
    // Repin-28 gate: on pin ccdb5f69 the TX side passes but RX
    // delivery to the guest fails (SCAN n=0, STATUS=6 — LIVE RUN
    // header above) — skip-convert instantly, no guest boot.
    test.skip(RX_GATED, `${RX_REASON} Fixture census hits=[${hits.join(', ')}]. Live body below mirrors esp32sim-wireless-chips.spec.js C5 (gateway:'1', room wirechips-wifi-c61, scan-first then join ESP-GUEST).`);
    // ---- Live body (runs once repin-28 mirrors the C61 RX fix) ----
    const r = await bridgeProbe(page);
    expect(r.bridge).toBeTruthy();
    expect(r.wifiRc).toBe(0);
    expect(r.wifiStaRc).toBe(0);
    test.skip(!hits.includes(WIFI_FIXTURE), fixtureBlocker('wifi', WIFI_FIXTURE, WIFI_FIXTURE_SHA256));
    test.skip(!(await gatewayUp()),
      'C61WIFI-SKIP unified gateway unreachable at ws://127.0.0.1:5030/api/network-gateway: virtual AP/gateway scenery absent');
    await assertServedFixture(page, WIFI_FIXTURE, WIFI_FIXTURE_SHA256);
    const { verdict, serial } = await runFixture(page, {
      components: [{
        id: 'board1', type: 'openhw-esp32c61', x: 100, y: 100,
        attrs: {
          firmware: `/firmware/${WIFI_FIXTURE}`,
          gateway: '1', gatewayUrl: GW_URL, room: 'wirechips-wifi-c61',
          macAddress: '24:6F:28:61:00:01',
        },
      }],
      wires: [],
      code: '// fixed IDF v5.5.4 C61 Wi-Fi STA firmware (FIXEDBIN)',
    }, 'C61WIFI_DONE', { forMs: 120000, accumulate: true });
    dumpSerial('c61wireless-wifi-serial.txt', serial);
    const scanLine = serial.match(/SCAN n=-?\d+/)?.[0] || null;
    const ssidLines = [...serial.matchAll(/SCAN-SSID=[^\r\n]*/g)].map((m) => m[0]);
    const ipLine = serial.match(/IP=192\.168\.4\.\d+/)?.[0] || null;
    console.log('C61W_WIFI_VERDICT', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
      scanLine, ssidLines, ipLine, tail: serial.slice(-1500),
    }));
    console.log('C61W_WIFI_GW_TRUTH', JSON.stringify(truthLine('gateway status')));
    console.log('C61W_WIFI_RSS_KB', chromiumVmRssKb());
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    // Guest tokens verbatim (tools/c61-wifi/main/main.c).
    expect(serial).toContain('C61WIFI_START');
    expect(serial).toContain('C61WIFI_WIFI_START err=0x0');
    expect(serial).toContain('SCAN_START err=0x0');
    const scanN = Number(scanLine?.match(/SCAN n=(-?\d+)/)?.[1]);
    expect(Number.isFinite(scanN), 'SCAN n= parse').toBe(true);
    expect(scanN, 'SCAN n= incl gateway ESP-GUEST AP').toBeGreaterThanOrEqual(1);
    expect(serial).toContain('SCAN-SSID=ESP-GUEST');
    expect(serial).toContain('C61WIFI_GOT_IP ip=192.168.4.');
    expect(serial).toContain('STATUS=3');
    expect(ipLine, 'IP=192.168.4.x via gateway DHCP').not.toBeNull();
    expect(serial).toContain('SSID=ESP-GUEST');
    expect(serial).toContain('C61WIFI_DONE');
    await stopPage(page);
  });

  test('ble: NimBLE guest advertises + virtual peer connects on openhw-esp32c61 (FIXEDBIN live)', async ({ page }) => {
    test.skip(!on('ble'), 'C61W_ONLY filter');
    const hits = fixtureCensus('ble');
    const haveBin = existsSync(fixturePath(BLE_FIXTURE));
    const haveElf = existsSync(fixturePath(BLE_ELF));
    console.log('C61W_BLE_GATES', JSON.stringify({
      pinned: PINNED_WASM_SHA256.slice(0, 8), haveBin, haveElf,
      fixture: BLE_FIXTURE, elf: BLE_ELF, hits,
    }));
    test.skip(!haveBin || !haveElf, fixtureBlocker('ble', BLE_FIXTURE, BLE_FIXTURE_SHA256));
    // BLE (esp32c61/src/ble.rs NimBLE transport) is unaffected by
    // ModemBb — no repin-27 gate here; runs live on pin 336e528c.
    const r = await bridgeProbe(page);
    expect(r.bridge).toBeTruthy();
    expect(r.exports.bleVirtual).toBe(true);
    expect(r.exports.bleVirtualCommand).toBe(true);
    // Served fixture pair must be the in-tree copies (s31-ble shape).
    await assertServedFixture(page, BLE_FIXTURE, BLE_FIXTURE_SHA256);
    await assertServedFixture(page, BLE_ELF, BLE_ELF_SHA256);
    const { verdict, serial } = await runFixture(page, {
      components: [{
        id: 'board1', type: 'openhw-esp32c61', x: 100, y: 100,
        attrs: {
          firmware: `/firmware/${BLE_FIXTURE}`,
          bleElfUrl: `/firmware/${BLE_ELF}`,
          ble: '1', bleConnect: 'connect',
          macAddress: '24:6F:28:61:00:02',
        },
      }],
      wires: [],
      code: '// fixed IDF v5.5.4 C61 NimBLE GATT-server firmware (FIXEDBIN)',
    }, 'C61BLE_DONE', { forMs: 90000 });
    dumpSerial('c61wireless-ble-serial.txt', serial);
    console.log('C61W_BLE_VERDICT', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
      serial: serial.slice(-2500),
    }));
    console.log('C61W_BLE_RSS_KB', chromiumVmRssKb());
    const truth = truthLine('BLE host truth');
    console.log('C61W_BLE_HOST', JSON.stringify(truth));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    // Guest tokens verbatim (tools/c61-ble/main/main.c).
    expect(serial).toContain('BLE_ADV_START name=ESP32C61_BLE svc=181a');
    expect(serial).toContain('C61BLE_DONE');
    // Host truth: virtual controller advertising + peer connect.
    expect(truth, "runner 'BLE host truth' line missing (elfRc/connectRc never published)").not.toBeNull();
    expect(truth.elfRc).toBe(0);
    expect(truth.connect).toBe('connect');
    expect(truth.connectRc).toBe(0);
    const lines = (truth.lines || []).map(String).join('\n');
    expect(lines).toContain(' advertising ');
    expect(lines).toContain('service=181a');
    expect(lines).toContain('name="ESP32C61_BLE"');
    expect(lines).toContain('connected handle=0x0001 guest=peripheral');
    await stopPage(page);
  });

  test('espnow: guest TX/RX via espnowLoopback (FIXEDBIN live PASS on repin-28 / C61 RX delivery)', async ({ page }) => {
    test.skip(!on('espnow'), 'C61W_ONLY filter');
    const hits = fixtureCensus('espnow');
    console.log('C61W_ESPNOW_GATES', JSON.stringify({
      pinned: PINNED_WASM_SHA256.slice(0, 8), repin27Gated: REPIN27_GATED, rxGated: RX_GATED,
      haveFixture: existsSync(fixturePath(ESPNOW_FIXTURE)), fixture: ESPNOW_FIXTURE, sha: ESPNOW_FIXTURE_SHA256.slice(0, 8),
    }));
    // Repin-27 gate: same phy_init spin as Wi-Fi on pin 336e528c —
    // skip-convert instantly, no guest boot.
    test.skip(REPIN27_GATED, `${REPIN27_REASON} Fixture census hits=[${hits.join(', ')}]. Live body below mirrors the S31 loopback shape (espnowLoopback:'1', SEND_CB/TX serial + runner loopback truth injected).`);
    // Repin-28 gate: on pin ccdb5f69 TX + loopback injection pass
    // but the guest recv callback never fires (RX_WAIT seen=0 —
    // LIVE RUN header above) — skip-convert, no guest boot.
    test.skip(RX_GATED, `${RX_REASON} Fixture census hits=[${hits.join(', ')}]. Live body below mirrors the S31 loopback shape (espnowLoopback:'1', SEND_CB/TX serial + runner loopback truth injected).`);
    // ---- Live body (runs once repin-28 mirrors the C61 RX fix) ----
    const r = await bridgeProbe(page);
    expect(r.bridge).toBeTruthy();
    expect(r.espnow.receiveRc).toBe(0);
    test.skip(!hits.includes(ESPNOW_FIXTURE), fixtureBlocker('espnow', ESPNOW_FIXTURE, ESPNOW_FIXTURE_SHA256));
    await assertServedFixture(page, ESPNOW_FIXTURE, ESPNOW_FIXTURE_SHA256);
    const { verdict, serial } = await runFixture(page, {
      components: [{
        id: 'board1', type: 'openhw-esp32c61', x: 100, y: 100,
        attrs: {
          firmware: `/firmware/${ESPNOW_FIXTURE}`,
          espnowLoopback: '1',
          macAddress: '24:6F:28:61:00:03',
        },
      }],
      wires: [],
      code: '// fixed IDF v5.5.4 C61 ESP-NOW firmware (FIXEDBIN)',
    }, 'ESPNOW_RX len=9 first=0x43', { forMs: 120000 });
    dumpSerial('c61wireless-espnow-serial.txt', serial);
    const tagged = [...serial.matchAll(/ESPNOW_(?:INIT|CHAN|PEER|SEND_CB|SEND|TX|RX|DONE)[^\r\n]*/g)].map((m) => m[0]);
    console.log('C61W_ESPNOW_VERDICT', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons, lines: tagged, tail: serial.slice(-1500),
    }));
    console.log('C61W_ESPNOW_RSS_KB', chromiumVmRssKb());
    const truth = truthLine('ESP-NOW loopback truth');
    console.log('C61W_ESPNOW_TRUTH', JSON.stringify(truth));
    expect(verdict.ok).toBe(true);
    // TX side first (S31-cell discipline): guest tokens verbatim
    // from tools/c61-espnow/main/main.c.
    expect(serial).toContain('ESPNOW_INIT err=0x0');
    expect(serial).toContain('ESPNOW_CHAN err=0x0');
    expect(serial).toContain('ESPNOW_PEER err=0x0');
    expect(serial).toContain('ESPNOW_SEND_CB status=0');
    expect(serial).toContain('ESPNOW_SEND err=0x0');
    expect(serial).toContain('ESPNOW_TX cb_seen=1 status=0');
    expect(serial).toContain('ESPNOW_DONE');
    // Runner seam: guest TX frame drained and reinjected rc=0.
    expect(truth, "runner 'ESP-NOW loopback truth' line missing").not.toBeNull();
    expect(truth.state).toBe('injected');
    expect(truth.rc).toBe(0);
    expect(truth.frames).toBeGreaterThanOrEqual(1);
    expect(truth.len).toBeGreaterThanOrEqual(28);
    // RX side: guest recv callback fired on the reinjected frame.
    expect(verdict.pass).toBe(true);
    expect(serial).toContain('ESPNOW_RX len=9 first=0x43 payload=C61ESPNOW');
    await stopPage(page);
  });
});
