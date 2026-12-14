# esp32sc guest-AP fixture

Smallest firmware for the dedicated guest-AP e2e
(`tests/e2e/esp32sc-guestap-gateway.spec.js`): the classic ESP32 guest runs
**its own** SoftAP (`WiFi.softAP`, WPA2, ch 6) with the ESP-IDF default AP
netif `192.168.4.1` — its own DHCP server included — and serves an HTTP
marker on `:80` (`guestap.ino`, exact sketch compiled by the spec through
the normal browser compile pipeline; no prebuilt binary is committed).

## Topology under test

```
guest firmware (esp32sim, classic ESP32)
  WiFi.softAP("OPENHW-GUESTAP") + WebServer :80        [the AP under test]
        ^ 802.11 (engine air: beacon/auth/assoc/WPA2)
engine virtual station  esp32sim_wifi_sta("ssid=OPENHW-GUESTAP,psk=guestap-pass,mac=02:53:54:41:00:01")
  + esp32sim_ethernet_relay(1)                         [station does NO DHCP/ARP itself]
        |  Ethernet frames (station-MAC sourced)
runner GatewayLink  (esp32sc-runner.ts, board attrs gateway:1 + gatewayUrl + wifiSta, NO ssid: no built-in AP)
        |  ws://<openhw-gw>/api/network-gateway?sessionId=<room>  (binary Ethernet, text BOARD_IP/PORT_FORWARD)
openhw-unified-gateway room hub  <->  host peer in the spec (second WS client in the same room)
  host peer acts as the joined station's host: DHCP client (DISCOVER/REQUEST as
  the station MAC), ARP responder for the lease, raw TCP client -> HTTP marker.
```

Engine contract: `sperte/esp32sim/docs/wasm.md` "Reaching the firmware's own
access point" (guest-AP relay mode; the gateway/host is the DHCP client).
Runner: `src/worker/runners/esp32sc-runner.ts` `startGateway()` — the
`wifiSta` branch calls `esp32sim_wifi_sta` instead of the built-in-AP
`esp32sim_wifi` ("gateway stays DHCP client"),

## Proven run (2026-12-08, prod preview :4183 + stock gateway :5030)

`guestap-e2e-5` room, 1 passed (2.8m):

- Guest serial: `GUESTAP-START` → `AP-IP=192.168.4.1` → `GUESTAP-READY` →
  `GUESTAP-JOINED mac=02:53:54:41:00:01 aid=1` → repeated `GUESTAP-HTTP /`,
  `GUESTAP-STATUS stations=1` (virtual station joined the guest AP and the
  guest HTTP server answered, dozens of times).
- Host peer: DHCP lease `192.168.4.2` (OFFER/ACK Ethernet source +
  option-54 server `192.168.4.1` — source MAC `5a:94:ef:e4:0c:dd`, i.e.
  **gateway-served**, see caveat below), guest ARP for the lease from the
  AP MAC `24:6f:28:00:0a:02`, SYN-ACK + data + FIN from `192.168.4.1:80`,
  final: `HTTP/1.0 200 OK` with body exactly `guestap-marker-7f3a`.
- The same SYN copies also reach the gateway VN (which owns `.1`):
  gVisor RSTs (gateway MAC) are broadcast to the room and echoed by the
  runner into the guest, so most attempts die on a guest RST (69 of 70
  attempts in the proven run) — the peer ignores gateway-MAC RSTs,
  retransmits the same attempt, and completes when its ACK+GET lands
  before the echoed RST. A gateway-side yield for claimed guest-AP rooms
  (skip VN feed + DHCP intercept once `apOwner` is set) would remove
  this poison path; that is gateway-lane work, not a runner bug — no
  runner change was needed for this cell.

## Gateway behaviour this cell pins (evidence, 2026-12-08)

Recorded/checked against `openhw-unified-gateway` (`hub.go`/`dhcp.go`):

- The hub **intercepts UDP/67** (`handleDHCP`) and answers as DHCP
  *server*; it never originates a DHCP client DISCOVER. In a guest-AP room
  that means a host-peer DISCOVER is answered by the gateway
  (`192.168.4.2+`, server `192.168.4.1`, gateway MAC `5a:94:ef:e4:0c:dd`),
  not forwarded to the guest AP's DHCPS — see the spec header for how the
  cell distinguishes the two lease sources from frame evidence
  (offer/ACK Ethernet source) and what remains for the gateway lane
  (yield DHCP on a claimed guest-AP room, `Room.apOwner`).
- ARP for `192.168.4.1` is yielded to a room member claiming `.1`
  (`ClaimAPOwner`); DHCP interception is not yielded the same way.

Run it (serial, prod preview — never dev HMR):

```sh
# gateway (::5030 default; override with GUESTAP_GATEWAY_URL)
GATEWAY_PORT=5030 ~/.cache/guestap/openhw-gw-stock &    # built from openhw-unified-gateway

cd OpenHW-studio-frontend
npm run build
# VITE_API_BASE_URL is REQUIRED: vite.config derives the /api proxy target
# from it and otherwise falls back to http://localhost:5001, while the
# backend listens on :5000 — with the fallback every /api/compile/async
# dies ECONNREFUSED in the preview log and the guest never boots (zero
# serial). Verify with: curl -s localhost:4183/api/health
VITE_API_BASE_URL=http://127.0.0.1:5000 npx vite preview --port 4183 --host 127.0.0.1 &
curl -s localhost:5000/api/health   # backend (compile) must be up too
curl -s localhost:4183/api/health   # ... and reachable through the preview proxy

export TMPDIR=$PWD/.tmp-vitest TEMP=$PWD/.tmp-vitest TMP=$PWD/.tmp-vitest
SC_BASE_URL=http://127.0.0.1:4183 npx playwright test \
  --config tests/e2e/esp32sc-playwright.config.js \
  tests/e2e/esp32sc-guestap-gateway.spec.js --workers=1
```
