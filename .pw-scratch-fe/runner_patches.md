# FE-C round-9 runner.patch texts for B7 (src/worker/runners/stm32f4-runner.ts)

Anchors are by surrounding comment/code text (line numbers from the
2026-12-13 morning read; B7's concurrent hunk at the rtcAddrs block
shifts later lines by +7 — rebase by anchor, hunks do not overlap).

Proven engine-side shapes (node probe /tmp/opencode/fe-c/probe_regfiles.mjs
= wt .pw-scratch-fe/probe_regfiles.mjs, 16/16 PASS): FT5336 regfile seed +
i2cRegfile set/get roundtrip; MFRC522 framing-0 (VersionReg 0x92 at
0x37 via addr byte 0xB7); NRF24 framing (NOP STATUS 0x0E, R/W_REGISTER).

---

## Patch A — FT5336 touch regfile adoption + drain mirror

Rationale: ili9341-touch exposes getI2CAddress()=0x38 + ft5336Register()
(FE-C added getTouchState()/ft5336Register()/onEvent in
openhw-ili9341-touch/logic.ts). Today buildBusSpecs registers BOTH a tap
spec and a regfile sink at 0x38; the tap shadows the regfile (same class
as the DS1307 bug at the rtcAddrs block). Exclude 0x38 from tap specs,
keep the regfile sink, mirror touch state into regs 0x02..0x06 per drain.

### A1. buildBusSpecs — ftAddr exclusion (anchor: the rtcAddrs block)

After the rtcAddrs try/catch block (ends before
`withAssets.i2c = addrs.slice(0, 8)...`), add:

```ts
            // FT5336 touch (openhw-ili9341-touch at 0x38): same shadow
            // hazard as RTC — the tap spec would serve FT6206-format
            // bytes one transfer late while the regfile sits behind it.
            // The regfile is the read path; drainFt5336 mirrors the
            // component touch state into it (FT5336 register format).
            let ftAddrs: Set<number> = new Set();
            try {
                for (const inst of this.instances.values()) {
                    const t = String((inst as any)?.type || '').toLowerCase();
                    if (t === 'openhw-ili9341-touch'
                        && typeof (inst as any)?.ft5336Register === 'function') {
                        const v = this.busAddrOf(inst);
                        if (v >= 0) ftAddrs.add(v & 0x7f);
                    }
                }
            } catch { /* never breaks boot */ }
```

And change the i2c spec filter line:

```ts
            // before:
            withAssets.i2c = addrs.slice(0, 8).filter((a) => !rtcAddrs.has(a & 0x7f)).map((a) => ({
            // after:
            withAssets.i2c = addrs.slice(0, 8).filter((a) => !rtcAddrs.has(a & 0x7f) && !ftAddrs.has(a & 0x7f)).map((a) => ({
```

(same filter applies to f4I2cFine below it — unchanged semantics: fine
stepping now keys off remaining tap specs; regfile reads are
synchronous in-transfer so FT needs no fine stepping.)

### A2. sink capture (anchor: loadFirmware sink scan assigning f4Sinks)

In the scan that sets `(self as any).f4Sinks = { ltdc: ltdcSink, usb: usbSink };`
add a touch capture beside rtcMirror:

```ts
                        // FT5336 touch instance (regfile mirror source).
                        let ftTouch: any = null;
                        for (const inst of this.instances.values()) {
                            try {
                                const t = String((inst as any)?.type || '').toLowerCase();
                                if (t === 'openhw-ili9341-touch' && !ftTouch
                                    && typeof (inst as any)?.ft5336Register === 'function') ftTouch = inst;
                            } catch { /* ignore */ }
                        }
                        (self as any).f4FtTouch = ftTouch || null;
```

### A3. drainFt5336 method (anchor: immediately after drainRtc())

```ts
    /** JS→native FT5336 touch mirror (see buildBusSpecs ftAddrs):
     *  the guest reads the engine regfile at 0x38 synchronously, so
     *  push the component touch image (TD_STATUS 0x02, TOUCH1
     *  XH/XL/YH/YL 0x03..0x06 — FocalTech FT5336 register map) into
     *  regs 0x02..0x06 whenever it changes. Idle cost: one property
     *  read when no touch instance is cached. */
    private drainFt5336(): void {
        try {
            const inst = (this as any).f4FtTouch;
            if (!inst || typeof inst.ft5336Register !== 'function') return;
            const mcu = (this as any).mcu;
            if (!mcu || typeof mcu.regfileSet !== 'function') return;
            const vals: number[] = [];
            for (let r = 0x02; r <= 0x06; r++) {
                vals.push(Number(inst.ft5336Register(r)) & 0xff);
            }
            const key = vals.join(',');
            if ((this as any).f4FtKey === key) return;
            (this as any).f4FtKey = key;
            for (let i = 0; i < vals.length; i++) {
                try { mcu.regfileSet('I2C1', 0x02 + i, vals[i]); } catch { /* ignore */ }
            }
        } catch { /* mirror never breaks the drain */ }
    }
```

### A4. drain call (anchor: drainUartOut, right after the drainRtc() call)

```ts
                try { (self as any).drainFt5336(); } catch { /* mirror never breaks the drain */ }
```

Note: regfileSet on the facade is regfileSet(peripheral, offset, value)
(stm32f4.js) — peripheral must match the sink registration ('I2C1').
f4I2cFine stays false for FT-only boards (regfile is synchronous) —
correct: coarse steps no longer quantize FT reads.

---

## Patch B — NRF24L01 + MFRC522 SpiRegFile adoption (engine synchronous devices)

Rationale mirrors spi_sd: JS tap replies land one transfer late inside a
coarse step; the engine SpiRegFile (ext_devices.spiRegfiles) answers
in-transfer. Bridge still feeds the JS models (telemetry); MISO replies
are suppressed on the regfile CS windows only when the export is
confirmed live (old-bundle fallback = today's JS path, never a hang).

### B1. device attach (anchor: buildBusSpecs, right after the SD attach block / before the buzzer block)

```ts
        // NRF24L01 / MFRC522 register files (engine synchronous SPI
        // devices, ext_devices.spiRegfiles): the JS tap round-trip is
        // one transfer late for register readbacks inside one coarse
        // step, so wire answers come from the model (same pattern as
        // spi_sd above). CS pin resolved per instance from its net
        // (MFRC522 CS is named SDA — getCSPinName(); NRF24 CSN).
        // Peripheral is SPI1: the runner taps SPI1 only, devices are
        // separated by CS pin (components spi3-readback wiring:
        // MFRC PA4, NRF PB13).
        let rfCsPins: Set<string> = new Set();
        try {
            const rfInitMfrc = new Array(128).fill(0); rfInitMfrc[0x37] = 0x92; // VersionReg v2
            const rfInitNrf = [0x08, 0x3F, 0x03, 0x03, 0x03, 0x02, 0x0E, 0x0E];
            for (const inst of this.instances.values()) {
                const t = String((inst as any)?.type || '').toLowerCase();
                const isNrf = t === 'openhw-nrf24l01';
                const isMfrc = t === 'openhw-mfrc522' || t === 'wokwi-mfrc522';
                if (!isNrf && !isMfrc) continue;
                let rfCs: string | null = null;
                try {
                    const pins: string[] = [];
                    try {
                        const p = (inst as any)?.pins;
                        if (p && typeof p === 'object') pins.push(...Object.keys(p));
                    } catch { /* ignore */ }
                    const cands = pins.filter((p) => isMfrc
                        ? /^(SDA|CS|CSN|NSS|SS|STE)$/i.test(String(p || '').trim())
                        : /^(CSN|CS|NSS|SS|STE)$/i.test(String(p || '').trim()));
                    for (const cp of [...cands, isMfrc ? 'SDA' : 'CSN']) {
                        try {
                            const net = (this as any).pinToNet?.get?.(`${(inst as any)?.id}:${cp}`);
                            if (net === undefined) continue;
                            for (const [node, netId] of (this as any).pinToNet) {
                                if (netId !== net) continue;
                                const sep = node.indexOf(':');
                                if (sep < 0) continue;
                                if (node.slice(0, sep) !== this.boardId) continue;
                                rfCs = node.slice(sep + 1).toUpperCase();
                                break;
                            }
                        } catch { /* ignore */ }
                        if (rfCs) break;
                    }
                } catch { /* discovery never breaks boot */ }
                const ext = (withAssets.ext_devices && typeof withAssets.ext_devices === 'object')
                    ? withAssets.ext_devices : {};
                ext.spiRegfiles = [...(ext.spiRegfiles || []), isNrf
                    ? { peripheral: 'SPI1', cs: rfCs, size: 32, init: rfInitNrf, status: 0, framing: 'nrf24' }
                    : { peripheral: 'SPI1', cs: rfCs, size: 128, init: rfInitMfrc, status: 0, framing: 0 }];
                withAssets.ext_devices = ext;
                if (rfCs) rfCsPins.add(rfCs);
                (this as any).f4RfWanted = true;
            }
        } catch { /* rf attach never breaks boot */ }
```

### B2. export confirm (anchor: loadFirmware sdModelLive confirm block)

After the sdModelLive try/catch add:

```ts
                try {
                    (self as any).f4RfLive =
                        typeof (bindingsMod as any)?.add_spi_regfile === 'function';
                } catch { try { (self as any).f4RfLive = false; } catch { /* ignore */ } }
```

### B3. per-CS reply suppression (anchor: withAssets.spi spec creation at `hasSpi`)

Replace the spec map's onByte with a per-csPin wrapper:

```ts
            withAssets.spi = (csPins.length ? csPins.slice(0, 8) : [null]).map((csPin) => ({
                peripheral: 'SPI1',
                ...(csPin ? { cs: csPin } : {}),
                onTransfer: spiHandlers.onTransfer,
                onByte: (ch: string, byte: number, respond: (b: number) => void) => {
                    // Register-file-owned CS window (NRF24/MFRC522):
                    // the engine device answers synchronously
                    // in-transfer; a JS respond() would land one
                    // transfer late and poison the next readback
                    // (spi_sd pattern). Gated on confirmed attach
                    // (f4RfLive) + a discovered regfile CS pin —
                    // unconfirmed keeps the legacy JS path.
                    if ((self as any).f4RfLive === true && (self as any).f4RfWanted === true
                        && csPin && rfCsPins.has(csPin)) {
                        try { br.exchange(Number(byte) & 0xff, 0); } catch { /* ignore */ }
                        try { (self as any).f4SpiHot = 4; } catch { /* ignore */ }
                        return;
                    }
                    spiHandlers.onByte(ch, byte, respond);
                },
            }));
```

Caveat: if CS discovery fails (rfCs null → engine device always
selected, cs:null), suppression cannot be scoped per-window; the JS
bridge then still replies and may double-feed. Keep cs discovery
fail-soft as written (device attaches, replies unsuppressed) — matches
the spi_sd cs:null precedent comment.

---

## Patch C — USB HID / MSC host branches (runner inline host machine)

Context: there is no usbhost.js in the FE tree; the page-side host
machine is the drainUartOut USB switch in this runner (port of the
engine site/usbhost.js CDC sequence). This patch branches AFTER the
config-descriptor take: CDC guests (class 1/2 interfaces, the shipped
67-byte config) keep the byte-exact existing flow; HID (class 3) and
MSC (class 8) guests enter new phases. No HID/MSC guest firmware exists
in FE/engine today (only usb_cdc_test), so guest markers below
('USB hid done' / 'USB msc done') are the contract the future guest
firmware must print — phases are otherwise complete and self-checking
on wire bytes (descriptor lengths, CSW signature/status).

### C1. helpers (anchor: beside `const HELLO = ...` / `const WORLD = ...`)

```ts
                        const hexOf = (a: number[]) => a.map((v) => (v & 0xff).toString(16).padStart(2, '0')).join('');
                        // MSC BOT CBW (31B): 'USBC' sig, LE tag/len, flags, LUN0, CDB.
                        const cbw = (tag: number, len: number, flags: number, cdb: number[]) => {
                            const b = new Array(31).fill(0);
                            b[0] = 0x55; b[1] = 0x53; b[2] = 0x42; b[3] = 0x43;
                            b[4] = tag & 0xff; b[5] = (tag >> 8) & 0xff; b[6] = (tag >> 16) & 0xff; b[7] = (tag >> 24) & 0xff;
                            b[8] = len & 0xff; b[9] = (len >> 8) & 0xff; b[10] = (len >> 16) & 0xff; b[11] = (len >> 24) & 0xff;
                            b[12] = flags; b[14] = cdb.length;
                            for (let i = 0; i < cdb.length; i++) b[15 + i] = cdb[i] & 0xff;
                            return b;
                        };
                        const cswOk = (r: any) => Array.isArray(r) && r.length === 13
                            && r[0] === 0x55 && r[1] === 0x53 && r[2] === 0x42 && r[3] === 0x53 && r[12] === 0;
```

### C2. takeCfg class parse + branch (anchor: case 'takeCfg')

Replace:
```ts
                                    const total = (r[2] | (r[3] << 8)) >>> 0;
                                    if (r[1] !== 2 || total !== 67 || r.length !== 67 || r[4] !== 2) fail('bad config desc');
                                    else { outZlp(0); st.phase = 'setupLang'; st.waits = 0; }
```
with:
```ts
                                    const total = (r[2] | (r[3] << 8)) >>> 0;
                                    // Interface walk: first interface class +
                                    // EP map drive the class branch below.
                                    // CDC guests keep the exact asserts/flow.
                                    let usbClass = 0, intInEp = 1, bulkInEp = 1, bulkOutEp = 1;
                                    for (let o = 9; o + 6 < r.length;) {
                                        const bl = r[o] >>> 0, bt = r[o + 1] >>> 0;
                                        if (!bl) break;
                                        if (bt === 4) { usbClass = r[o + 5] >>> 0; st.hidIface = r[o + 2] >>> 0; }
                                        if (bt === 5) {
                                            const a = r[o + 2] >>> 0, ty = (r[o + 3] & 3) >>> 0;
                                            if (a & 0x80) { if (ty === 3) intInEp = a & 0x0f; else if (ty === 2) bulkInEp = a & 0x0f; }
                                            else if (ty === 2) bulkOutEp = a & 0x0f;
                                        }
                                        o += bl;
                                    }
                                    st.usbClass = usbClass; st.intInEp = intInEp;
                                    st.bulkInEp = bulkInEp; st.bulkOutEp = bulkOutEp; st.iface = st.hidIface || 0;
                                    if (usbClass === 3) { outZlp(0); st.phase = 'setupHidDesc'; st.waits = 0; }
                                    else if (usbClass === 8) { outZlp(0); st.phase = 'setupAddr'; st.waits = 0; }
                                    else if (r[1] !== 2 || total !== 67 || r.length !== 67 || r[4] !== 2) fail('bad config desc');
                                    else { outZlp(0); st.phase = 'setupLang'; st.waits = 0; }
```

### C3. takeCfg1 divergence (anchor: case 'takeCfg1')

Replace `else { st.phase = 'setupLine'; st.waits = 0; }` with:
```ts
                                    else {
                                        st.phase = st.usbClass === 3 ? 'setupHidProto'
                                            : st.usbClass === 8 ? 'mscCbwInq' : 'setupLine';
                                        st.waits = 0;
                                    }
```

### C4. new phases (anchor: insert before `case 'waitDone':`)

```ts
                            case 'setupHidDesc':
                                // GET_DESCRIPTOR(Report): bm 0x81, wValue 0x2200|iface.
                                try { mcu.usbInjectSetup([0x81, 0x06, 0x00, 0x22, st.iface & 0xff, (st.iface >> 8) & 0xff, 0xFF, 0x00]); } catch { fail('setup inject'); break; }
                                st.phase = 'takeHidDesc'; st.waits = 0;
                                break;
                            case 'takeHidDesc': {
                                const r = takeIn(0);
                                if (r === 'STALL') fail('STALL on HID report desc');
                                else if (Array.isArray(r)) {
                                    if (r.length < 2) fail('bad HID report desc');
                                    else { st.hidDescLen = r.length; say('USB_HID:DESC ' + r.length); outZlp(0); st.phase = 'setupAddr'; st.waits = 0; }
                                } else if (bump()) fail('HID report desc timeout');
                                break;
                            }
                            case 'setupHidProto':
                                // SET_PROTOCOL(report=1): class req 0x21/0x0B.
                                try { mcu.usbInjectSetup([0x21, 0x0B, 0x01, 0x00, st.iface & 0xff, (st.iface >> 8) & 0xff, 0x00, 0x00]); } catch { fail('setup inject'); break; }
                                st.phase = 'takeHidProto'; st.waits = 0;
                                break;
                            case 'takeHidProto': {
                                const r = takeIn(0);
                                if (Array.isArray(r)) {
                                    if (r.length !== 0) fail('SET_PROTOCOL should ZLP');
                                    else { st.phase = 'setupHidIdle'; st.waits = 0; }
                                } else if (bump()) fail('SET_PROTOCOL timeout');
                                break;
                            }
                            case 'setupHidIdle':
                                // SET_IDLE(duration=0): class req 0x21/0x0A.
                                try { mcu.usbInjectSetup([0x21, 0x0A, 0x00, 0x00, st.iface & 0xff, (st.iface >> 8) & 0xff, 0x00, 0x00]); } catch { fail('setup inject'); break; }
                                st.phase = 'takeHidIdle'; st.waits = 0;
                                break;
                            case 'takeHidIdle': {
                                const r = takeIn(0);
                                if (Array.isArray(r)) {
                                    if (r.length !== 0) fail('SET_IDLE should ZLP');
                                    else { st.phase = 'hidPoll'; st.waits = 0; }
                                } else if (bump()) fail('SET_IDLE timeout');
                                break;
                            }
                            case 'hidPoll': {
                                const r = takeIn(Number(st.intInEp) || 1);
                                if (r === 'STALL') fail('STALL on HID int EP');
                                else if (Array.isArray(r) && r.length > 0) {
                                    st.rx = Number(st.rx || 0) + r.length;
                                    st.echo = hexOf(r);
                                    say('USB_HID:RPT ' + st.echo);
                                    if (uart.includes('USB hid done')) { say('USB_HOST:PASS'); st.phase = 'done'; break; }
                                    st.waits = 0;
                                } else if (uart.includes('USB hid done') && Number(st.rx) > 0) { say('USB_HOST:PASS'); st.phase = 'done'; }
                                else if (bump()) fail('no HID report');
                                break;
                            }
                            case 'mscCbwInq':
                                // INQUIRY: CBW tag1, 36B IN, CDB 12 00 00 00 24 00.
                                try { mcu.usbInjectOut(Number(st.bulkOutEp) || 2, cbw(1, 36, 0x80, [0x12, 0, 0, 0, 36, 0])); } catch { fail('cbw inject'); break; }
                                st.phase = 'mscInqData'; st.waits = 0;
                                break;
                            case 'mscInqData': {
                                const r = takeIn(Number(st.bulkInEp) || 1);
                                if (r === 'STALL') fail('STALL on MSC inquiry data');
                                else if (Array.isArray(r)) {
                                    if (r.length < 16) fail('bad INQUIRY data');
                                    else { st.echo = hexOf(r.slice(8, 16)); st.phase = 'mscInqCsw'; st.waits = 0; }
                                } else if (bump()) fail('INQUIRY data timeout');
                                break;
                            }
                            case 'mscInqCsw': {
                                const r = takeIn(Number(st.bulkInEp) || 1);
                                if (cswOk(r)) { st.phase = 'mscCbwCap'; st.waits = 0; }
                                else if (Array.isArray(r)) fail('bad INQUIRY CSW');
                                else if (bump()) fail('INQUIRY CSW timeout');
                                break;
                            }
                            case 'mscCbwCap':
                                // READ CAPACITY(10): tag2, 8B IN, CDB 25 00...
                                try { mcu.usbInjectOut(Number(st.bulkOutEp) || 2, cbw(2, 8, 0x80, [0x25, 0, 0, 0, 0, 0])); } catch { fail('cbw inject'); break; }
                                st.phase = 'mscCapData'; st.waits = 0;
                                break;
                            case 'mscCapData': {
                                const r = takeIn(Number(st.bulkInEp) || 1);
                                if (r === 'STALL') fail('STALL on MSC capacity data');
                                else if (Array.isArray(r)) {
                                    if (r.length < 8) fail('bad capacity data');
                                    else { st.blocks = (((r[0] << 24) | (r[1] << 16) | (r[2] << 8) | r[3]) >>> 0) + 1; st.phase = 'mscCapCsw'; st.waits = 0; }
                                } else if (bump()) fail('capacity data timeout');
                                break;
                            }
                            case 'mscCapCsw': {
                                const r = takeIn(Number(st.bulkInEp) || 1);
                                if (cswOk(r)) { st.phase = 'mscCbwRead'; st.waits = 0; }
                                else if (Array.isArray(r)) fail('bad capacity CSW');
                                else if (bump()) fail('capacity CSW timeout');
                                break;
                            }
                            case 'mscCbwRead':
                                // READ(10) LBA0 x1 block: tag3, 512B IN.
                                try { mcu.usbInjectOut(Number(st.bulkOutEp) || 2, cbw(3, 512, 0x80, [0x28, 0, 0, 0, 0, 0, 0, 1, 0, 0])); } catch { fail('cbw inject'); break; }
                                st.phase = 'mscReadData'; st.waits = 0;
                                break;
                            case 'mscReadData': {
                                const r = takeIn(Number(st.bulkInEp) || 1);
                                if (r === 'STALL') fail('STALL on MSC read data');
                                else if (Array.isArray(r)) {
                                    if (r.length < 512) fail('short READ data');
                                    else { st.echo = hexOf(r.slice(0, 8)); st.phase = 'mscReadCsw'; st.waits = 0; }
                                } else if (bump()) fail('READ data timeout');
                                break;
                            }
                            case 'mscReadCsw': {
                                const r = takeIn(Number(st.bulkInEp) || 1);
                                if (cswOk(r)) { say('USB_MSC:PASS inq+capacity+read10'); st.phase = 'waitMscDone'; st.waits = 0; }
                                else if (Array.isArray(r)) fail('bad READ CSW');
                                else if (bump()) fail('READ CSW timeout');
                                break;
                            }
                            case 'waitMscDone':
                                if (uart.includes('USB msc done')) { say('USB_HOST:PASS'); st.phase = 'done'; }
                                else if (bump()) fail('no USB msc done');
                                break;
```

Note: MSC/HID guests must also survive setupAddr/takeAddr + setupCfg1/takeCfg1
(existing phases, unchanged). HID skips setupLang/setupStall (CDC-firmware
specific probes) by branching setupHidDesc→setupAddr directly; MSC likewise
goes takeCfg→setupAddr. The drain-loop break conditions (phase unchanged /
dead / justOut) already handle the new phases: multi-packet MSC data phases
that complete in one drain advance via the 24-iteration loop like CDC echo.

Also update the block header comment (line ~1721) first line:
`// USB OTG_FS host (CDC cell):` → `// USB OTG_FS host (CDC/HID/MSC cells):`
