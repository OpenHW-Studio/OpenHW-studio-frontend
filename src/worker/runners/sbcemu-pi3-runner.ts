/**
 * sbcemu-pi3-runner.ts — Raspberry Pi 3 B on sbc-emu WASM (snapshot guest).
 *
 * Same engine/host-hook surface as the Pi 4 runner (sbcemu-runner.ts):
 * GPIO17/27 host hooks, BME280/MCP3008 via the generic I2C/SPI captures,
 * UART shell, and the gateway NIC bridge. Differences are snapshot-only:
 * the Pi3 snapshot was taken from a plain BusyBox initramfs (ttyS0
 * console), with NO SD card and NO OpenSSL — so guest HTTPS is limited
 * to BusyBox's internal TLS client in this mode (documented in
 * FEATURES.md; the native fixture guest is the HTTPS-proven path).
 * Selected by attrs.engine='sbc-emu' on openhw-pi3 (see execute.ts).
 *
 * Phase 2: the EngineAdapter is the Pi 4 one minus 'persistence'
 * (sectors=0 on restore — no SD store exists in this mode, so none is
 * declared; see Pi3SbcEmuEngineAdapter).
 */
import { SbcEmuRunner, SbcEmuEngineAdapter } from './sbcemu-runner.ts';
import { AVRRunnerOptions } from '../registries/component-registry.ts';

/** Pi 3 adapter: identical bus services, no persistence claim. */
class Pi3SbcEmuEngineAdapter extends SbcEmuEngineAdapter {
  override capabilities(): string[] {
    return super.capabilities().filter((c) => c !== 'persistence');
  }
}

export class Pi3SbcEmuRunner extends SbcEmuRunner {
  protected override makeEngineAdapter(): SbcEmuEngineAdapter {
    return new Pi3SbcEmuEngineAdapter(this);
  }

  constructor(
    hexData: string,
    componentsDef: any[],
    wiresDef: any[],
    onStateUpdate: (state: any) => void,
    options: AVRRunnerOptions & { boardType?: string } = {},
  ) {
    // boardType marker selecting the Pi3 snapshot restore path in
    // SbcEmuEngine.loadFirmware (includes 'pi3').
    super(hexData, componentsDef, wiresDef, onStateUpdate, { ...options, boardType: 'openhw-pi3sbc' });
  }
}
