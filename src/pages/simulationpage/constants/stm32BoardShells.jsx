// stm32BoardShells.jsx — canvas shells for the late STM32 chips opted
// into the FE runner by the feboards lane (boards-registry
// STM32F4_EMU_CHIPS). The pre-existing boards (f401/f411/f407/f429/f103)
// have hand-drawn package shells in @openhw/emulator
// (src/components/openhw-stm32*/); those live outside this tree, so the
// late chips are registered FE-locally following the create-starter
// pattern in emulatorLoader.js: a real manifest (pins derived in
// worker/board-profiles.ts STM32_BOARD_SHELLS from the Arduino-core
// variant files) + a generic labelled board UI. The artwork is
// deliberately generic — it does not imitate a specific ST board
// silkscreen. Pin dots/labels are drawn by CanvasSceneLayer from the
// manifest pins, same as the package shells.
import React from 'react';
import { STM32_BOARD_SHELLS, stm32ShellPinIds } from '../../../worker/board-profiles.ts';

const BOUNDS_W = 140;

function pinDescription(shell, pinId) {
  if (pinId === '5V') return '5V Power In/Out';
  if (pinId.startsWith('GND')) return 'Ground';
  if (pinId.startsWith('3V3')) return '3.3V Power Out';
  if (pinId === 'SWDIO') return 'SWD Data (PA13)';
  if (pinId === 'SWCLK') return 'SWD Clock (PA14)';
  if (pinId === 'SWD_GND') return 'SWD Ground';
  const notes = ['GPIO'];
  if (shell.analogPins.includes(pinId)) notes.push('Analog In');
  if (shell.led === pinId) notes.push('Built-in LED');
  if (shell.serialTx === pinId) notes.push('Arduino Serial TX');
  if (shell.serialRx === pinId) notes.push('Arduino Serial RX');
  return notes.join(' / ');
}

export function buildStm32BoardManifest(shell) {
  const ids = stm32ShellPinIds(shell);
  const gpioCount = shell.pins.length;
  const half = Math.ceil(gpioCount / 2);
  const leftCount = 3 + half + 2; // power trio + left GPIO + GND.2/3V3.2
  const rightCount = gpioCount - half;
  const rows = Math.max(leftCount, rightCount);
  const h = rows * 15 + 20;
  const pins = ids.map((p, i) => {
    let x;
    let y;
    if (p.id === 'SWDIO' || p.id === 'SWCLK' || p.id === 'SWD_GND') {
      x = p.id === 'SWDIO' ? 45 : p.id === 'SWCLK' ? 65 : 85;
      y = h - 8;
    } else if (i < leftCount) {
      x = 15;
      y = 15 + i * 15;
    } else {
      x = 125;
      y = 15 + (i - leftCount) * 15;
    }
    return { id: p.id, x, y, type: p.type, description: pinDescription(shell, p.id) };
  });
  const ledPart = shell.led ? ` LED ${shell.led}.` : ' No LED_BUILTIN in the Arduino variant.';
  const serialPart = (shell.serialTx || shell.serialRx)
    ? ` Arduino Serial ${shell.serialTx || '?'} (TX) / ${shell.serialRx || '?'} (RX).`
    : '';
  return {
    type: shell.type,
    label: shell.label,
    group: 'Board Variants',
    description: `${shell.label} — pins from Arduino core variant (${shell.variant}).${ledPart}${serialPart}`,
    w: BOUNDS_W,
    h,
    attrs: {
      chip: { type: 'string', default: shell.chip },
      env: { type: 'string', default: '' },
      builder: { type: 'string', default: 'stm32duino' },
    },
    pins,
    sab: { slotKind: 0, fields: { i0: 'builtInLed' } },
    sim: { runtime: 'js', validation: 'inline' },
    bounds: { x: 0, y: 0, w: BOUNDS_W, h },
  };
}

function makeStm32BoardUI(shell, manifest) {
  const { w, h } = manifest.bounds;
  const midY = h / 2;
  return function Stm32BoardShellUI({ state, attrs }) {
    const ledOn = state?.builtInLed ?? false;
    return (
      <div style={{ position: 'relative', width: w, height: h }}>
        <svg viewBox={`0 0 ${w} ${h}`} width="100%" height="100%" style={{ display: 'block' }}>
          <rect x="0" y="5" width={w} height={h - 10} rx="4" fill="#1a1a2e" stroke="#0d0d1a" strokeWidth="1" />
          <rect x="1.5" y="6.5" width={w - 3} height={h - 13} rx="3" fill="none" stroke="#34345a" strokeWidth="0.5" opacity="0.8" />
          {/* MCU */}
          <rect x="35" y={midY - 42} width="70" height="84" rx="3" fill="#23233d" stroke="#45456e" strokeWidth="0.8" />
          <text x={w / 2} y={midY - 8} textAnchor="middle" fontSize="10" fill="#cfd2ff" fontFamily="monospace" fontWeight="bold">
            {shell.chip.replace('stm32', 'STM32').toUpperCase()}
          </text>
          <text x={w / 2} y={midY + 6} textAnchor="middle" fontSize="7.5" fill="#8f93c9" fontFamily="monospace">
            {shell.led ? `LED ${shell.led}` : 'no LED_BUILTIN'}
          </text>
          <text x={w / 2} y={midY + 19} textAnchor="middle" fontSize="7.5" fill="#8f93c9" fontFamily="monospace">
            {shell.serialTx ? `Serial ${shell.serialTx}/${shell.serialRx}` : ''}
          </text>
          {/* built-in LED indicator */}
          <circle cx="112" cy="24" r="5" fill={ledOn ? '#ffb020' : '#3a2b12'} stroke="#0d0d1a" strokeWidth="0.7" />
          <text x="112" y="40" textAnchor="middle" fontSize="6.5" fill="#8f93c9" fontFamily="monospace">LED</text>
        </svg>
      </div>
    );
  };
}

/**
 * Register every late-chip shell into the emulator registry slots.
 * Called from buildRegistryInto BEFORE buildCatalog so the shells land
 * in the palette's 'Board Variants' group like the package shells.
 * Existing package types win (never overwritten).
 */
export function registerStm32BoardShells(slots) {
  const { COMPONENT_REGISTRY: registry, LOCAL_PIN_DEFS: pinDefs } = slots;
  for (const shell of STM32_BOARD_SHELLS) {
    if (registry[shell.type]) continue;
    const manifest = buildStm32BoardManifest(shell);
    const entry = {
      manifest,
      UI: makeStm32BoardUI(shell, manifest),
      BOUNDS: manifest.bounds,
    };
    registry[shell.type] = entry;
    pinDefs[shell.type] = manifest.pins;
    const legacyId = shell.type.replace('openhw-', 'wokwi-');
    if (!registry[legacyId]) {
      registry[legacyId] = {
        ...entry,
        manifest: { ...manifest, type: legacyId, hiddenAlias: true },
      };
      pinDefs[legacyId] = manifest.pins;
    }
  }
}
