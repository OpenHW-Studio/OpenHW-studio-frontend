// One-shot generator: family rows for the 38 late STM32 chips, derived
// from STM32F4_EMU_CHIPS in boards-registry.ts. Output printed to stdout
// for review + insertion; not part of the shipped tree.
import { STM32F4_EMU_CHIPS } from '../../src/worker/boards-registry.ts';

const EXISTING = new Set(['stm32f401', 'stm32f411', 'stm32f407', 'stm32f407ve', 'stm32f429']);
const V8M = new Set(['stm32u575zi', 'stm32u585ai', 'stm32h563zi', 'stm32h573', 'stm32l552ze', 'stm32l562', 'stm32n657x0']);

const rows = STM32F4_EMU_CHIPS.filter((c) => !EXISTING.has(c.chip));
const out = [];
out.push(`  // Late-chip opt-ins on stm32f4-emu (engine boards.js/CHIPS records;\n  // table-driven from STM32F4_EMU_CHIPS above). Placed before the F1\n  // rows so specific chip tokens win over generic 'stm32'/'nucleo'.`);
for (const c of rows) {
  const caps = ['digital-gpio', 'analog-adc', 'uart', 'pwm', 'i2c-target', 'spi-target'];
  if (c.ethernet) caps.push('ethernet');
  const limits = [`{ code: 'uart-tx-global-tap', detail: 'TX capture is global to usart1 regardless of port.' }`];
  if (c.ethernet) limits.push(`{ code: 'ethernet-gateway', detail: 'On-chip MAC via unified gateway (:5030); link driven up at boot.' }`);
  if (c.chip === 'stm32wb55') limits.push(`{ code: 'cm4-side-only', detail: 'FE runner boots the CM4 side via the facade single-instance create; the CM0+ radio core is not bridged in the FE runner.' }`);
  if (c.chip === 'stm32h745zi') limits.push(`{ code: 'cm7-side-only', detail: 'Dual-core chip: FE runner boots the CM7 side only; the CM4 core2 image (core2Firmware opts) is not wired in the FE runner.' }`);
  if (V8M.has(c.chip)) limits.push(`{ code: 'tz-direct-ns-default', detail: 'TrustZone direct-NS default via facade chip defaults (engine boards.js tzen:false lane); secure-boot/TF-M images needing tzen opts are not wired in the FE runner.' }`);
  const tokens = c.tokens.map((t) => `'${t}'`).join(', ');
  out.push(`  {`);
  out.push(`    family: '${c.chip}',`);
  out.push(`    match: [${tokens}],`);
  out.push(`    railVoltage: 3.3,`);
  out.push(`    engine: 'stm32f4-emu',`);
  out.push(`    runner: 'runners/stm32f4-runner.ts',`);
  out.push(`    capabilities: [${caps.map((x) => `'${x}'`).join(', ')}],`);
  out.push(`    firmware: ['arduino-sketch'],`);
  out.push(`    limits: [${limits.join(', ')}],`);
  out.push(`  },`);
}
console.log(out.join('\n'));
console.error(`rows: ${rows.length}`);
