// Regression tests for the Pyodide Pi analogue solver (src/engines/pyodide/src/analog.js).
// Every expected value is hand-computed. Run: npx vitest run tests/unit/pyodide-analog.test.mjs
import { describe, it, expect } from 'vitest';
import { AnalogSolver } from '../../src/engines/pyodide/src/analog.js';

const EPS = 1e-9;
function base(vdd = 3.3) {
  const s = new AnalogSolver();
  s.add('V', 'VDD_RAIL', 'VDD', 'GND', vdd);
  return s;
}
const near = (actual, expected, tol = 1e-6) => expect(Math.abs(actual - expected)).toBeLessThanOrEqual(tol);

describe('resistors / sources', () => {
  it('voltage divider 1k/1k on 3.3V -> 1.65V, rail delivers 1.65mA', () => {
    const s = base();
    s.add('R', 'R1', 'VDD', 'M', 1000);
    s.add('R', 'R2', 'M', 'GND', 1000);
    s.solve(10, 3.3);
    near(s.voltage('M'), 1.65);
    near(s.current('R1'), 0.00165);
    near(s.railCurrent(), 0.00165);
  });

  it('current source 1mA into 1k -> 1.0V', () => {
    const s = base();
    s.add('I', 'I1', 'GND', 'N', 0.001); // flows GND->N, pushing 1mA into N
    s.add('R', 'R1', 'N', 'GND', 1000);
    s.solve(10, 3.3);
    near(s.voltage('N'), 1.0);
    near(s.current('I1'), 0.001);
  });

  it('singular circuit (floating node) throws instead of inventing an answer', () => {
    const s = base();
    s.add('R', 'R1', 'A', 'B', 1000); // A-B island, no path to ground
    expect(() => s.solve(10, 3.3)).toThrow(/singular/i);
  });

  it('unknown element type and bad values are rejected', () => {
    const s = base();
    expect(() => s.add('X', 'X1', 'VDD', 'GND', 1)).toThrow(/unknown element type/);
    expect(() => s.add('R', 'R1', 'VDD', 'GND', 0)).toThrow(/positive/);
    expect(() => s.add('R', 'R2', 'VDD', 'GND', -5)).toThrow(/positive/);
  });
});

describe('RC transient (backward Euler, dt=10us)', () => {
  it('step response at t=tau is ~63.2% (analytic 1-1/e=0.6321)', () => {
    const s = base();
    s.add('V', 'VS', 'IN', 'GND', 3.3);
    s.add('R', 'R1', 'IN', 'OUT', 1000);
    s.add('C', 'C1', 'OUT', 'GND', 1e-6); // tau = 1ms
    // Backward Euler from 0: V1 = 3.3 * (dt/tau) / (1 + dt/tau) = 3.3 * 0.01/1.01
    s.solve(10, 3.3);
    near(s.voltage('OUT'), 3.3 * 0.01 / 1.01, 1e-9);
    // Run to t = 1ms (100 steps total from fresh is covered by trace below)
    const s2 = base();
    s2.add('V', 'VS', 'IN', 'GND', 3.3);
    s2.add('R', 'R1', 'IN', 'OUT', 1000);
    s2.add('C', 'C1', 'OUT', 'GND', 1e-6);
    const series = s2.trace('V:OUT', 1, 10);
    const atTau = series[series.length - 1].value;
    // BE discrete model: V_n = 3.3*(1 - (1/(1+dt/tau))^n), n=100, dt/tau=0.01 -> 1-0.6303=0.3697 -> V=2.080
    near(atTau, 3.3 * (1 - Math.pow(1 / 1.01, 100)), 1e-6);
    expect(Math.abs(atTau / 3.3 - (1 - 1 / Math.E))).toBeLessThan(0.003);
  });

  it('capacitor current during charging equals source current (companion-model regression)', () => {
    const s = base();
    s.add('V', 'VS', 'IN', 'GND', 3.3);
    s.add('R', 'R1', 'IN', 'OUT', 1000);
    s.add('C', 'C1', 'OUT', 'GND', 1e-6);
    s.solve(10, 3.3); // first step: OUT rises to 3.3*0.01/1.01
    const vOut = 3.3 * 0.01 / 1.01;
    near(s.voltage('OUT'), vOut, 1e-9);
    near(s.current('R1'), (3.3 - vOut) / 1000, 1e-9);
    // KCL at OUT: I_R1 = I_C1 exactly.
    near(s.current('C1'), s.current('R1'), 1e-12);
    expect(s.kclResidual).toBeLessThan(1e-9);
  });

  it('capacitor holds charge: accumulated charge on C1 = C*V after settling', () => {
    const s = base();
    s.add('V', 'VS', 'IN', 'GND', 3.3);
    s.add('R', 'R1', 'IN', 'OUT', 1000);
    s.add('C', 'C1', 'OUT', 'GND', 1e-6);
    for (let i = 0; i < 2000; i++) s.solve(10, 3.3); // 20ms >> tau
    near(s.voltage('OUT'), 3.3, 1e-6);
    near(s.charge('C1'), 1e-6 * 3.3, 1e-9);
  });
});

describe('diode (PWL: vdrop + ron)', () => {
  it('3.3V via 1k to diode (0.7V/1ohm) -> I=(3.3-0.7)/1001, Va=0.7+I*1', () => {
    const s = base();
    s.add('R', 'R1', 'VDD', 'A', 1000);
    s.add('D', 'D1', 'A', 'GND', 0, { vdrop: 0.7, ron: 1 });
    s.solve(10, 3.3);
    const iExp = (3.3 - 0.7) / 1001;
    near(s.current('D1'), iExp, 1e-9);
    near(s.voltage('A'), 0.7 + iExp * 1, 1e-7);
  });

  it('reverse-biased diode conducts nothing', () => {
    const s = base();
    s.add('R', 'R1', 'GND', 'A', 1000); // pulls A to 0
    s.add('D', 'D1', 'A', 'VDD', 0, { vdrop: 0.7, ron: 1 }); // anode A(0) < cathode VDD
    s.solve(10, 3.3);
    near(s.current('D1'), 0, 1e-12);
    near(s.voltage('A'), 0, 1e-9);
  });

  it('clamp pair (GPIO-style): 5V drive via 1k is clamped to VDD+0.3 by top diode', () => {
    const s = base();
    s.add('V', 'VS', 'DRV', 'GND', 5);
    s.add('R', 'RS', 'DRV', 'IN', 1000);
    s.add('D', 'CLHI', 'IN', 'VDD', 0, { vdrop: 0.3, ron: 1 });
    s.add('D', 'CLLO', 'GND', 'IN', 0, { vdrop: 0.3, ron: 1 });
    s.solve(10, 3.3);
    // IN = 3.6 + I*1 where I = (5 - IN)/1000 -> IN = (5 + 3.6*1) / 1.001 approx 3.596
    const iExp = (5 - 3.6) / 1001;
    near(s.voltage('IN'), 3.6 + iExp, 1e-6);
    near(s.current('CLHI'), iExp, 1e-9);
  });
});

describe('dependent sources', () => {
  it('VCVS E: gain 2 of (C-D), loaded 1k to ground', () => {
    const s = base();
    s.add('V', 'VS', 'C', 'GND', 1.0);
    s.add('E', 'E1', 'OUT', 'GND', 0, { gain: 2, c: 'C', d: 'GND' });
    s.add('R', 'R1', 'OUT', 'GND', 1000);
    s.solve(10, 3.3);
    near(s.voltage('OUT'), 2.0, 1e-9);
    near(s.current('R1'), 0.002, 1e-9);
    near(s.current('E1'), -0.002, 1e-9); // delivering source: negative a->b
  });

  it('VCCS G: pushes gain*V(C-D) from a to b', () => {
    const s = base();
    s.add('V', 'VS', 'C', 'GND', 2.0);
    s.add('G', 'G1', 'OUT', 'GND', 0, { gain: 0.001, c: 'C', d: 'GND' }); // 2mA OUT->GND
    s.add('R', 'R1', 'OUT', 'VDD', 1000);
    s.solve(10, 3.3);
    near(s.voltage('OUT'), 3.3 - 0.002 * 1000, 1e-9);
    near(s.current('G1'), 0.002, 1e-12);
  });
});

describe('switch', () => {
  it('closed switch (1mohm model 1e-3 ohm) passes current; open (1e9) blocks', () => {
    const s = base();
    s.add('SW', 'SW1', 'VDD', 'M', 1);
    s.add('R', 'R1', 'M', 'GND', 1000);
    s.solve(10, 3.3);
    near(s.voltage('M'), 3.3 * 1000 / 1000.001, 1e-6);
    s.set('SW1', 0);
    s.solve(10, 3.3);
    expect(s.voltage('M')).toBeLessThan(1e-5);
  });
});

describe('NPN BJT (beta=10, VbeOn=0.7, rbe=100, VceSat=0.2, rce=5)', () => {
  function bjt(rb, rc) {
    const s = base();
    s.add('V', 'VB', 'VB', 'GND', 3.3);
    s.add('R', 'RB', 'VB', 'B', rb);
    s.add('R', 'RC', 'VDD', 'C', rc);
    s.add('Q', 'Q1', 'C', 'GND', 10, { beta: 10, vbeOn: 0.7, rbe: 100, vceSat: 0.2, rce: 5, c: 'B' });
    s.solve(10, 3.3);
    return s;
  }

  it('active mode: Ib=(3.3-0.7)/(Rb+100), Ic=beta*Ib, Vc=3.3-Ic*Rc>=VceSat region', () => {
    const s = bjt(10000, 1000);
    const ib = (3.3 - 0.7) / 10100;
    expect(s.get('Q1').state).toBe('active');
    near(s.current('Q1:B'), ib, 1e-9);
    near(s.current('Q1:C'), 10 * ib, 1e-9);
    near(s.voltage('B'), 0.7 + ib * 100, 1e-7);
    near(s.voltage('C'), 3.3 - 10 * ib * 1000, 1e-7);
    expect(s.kclResidual).toBeLessThan(1e-9);
  });

  it('saturation: collector loop Vc=VceSat+Ic*rce and base loop B=C+Vbe(on)+Ib*rbe both hold', () => {
    const s = bjt(1000, 1000);
    expect(s.get('Q1').state).toBe('sat');
    const ic = s.current('Q1:C');
    const ib = s.current('Q1:B');
    // Collector loop: Ic = (3.3 - Vc)/Rc and Vc = VceSat + Ic*rce (emitter-referenced)
    near(ic, (3.3 - s.voltage('C')) / 1000, 1e-9);
    near(s.voltage('C'), 0.2 + ic * 5, 1e-7);
    // Base loop: Ib = (3.3 - Vb)/Rb and Vb - Ve = Vbe(on) + Ib*rbe (Ve=GND here)
    near(ib, (3.3 - s.voltage('B')) / 1000, 1e-9);
    near(s.voltage('B'), 0.7 + ib * 100, 1e-7);
    // Saturation means forced beta < available beta: beta*Ib would exceed Ic
    expect(10 * ib).toBeGreaterThan(ic);
    expect(s.kclResidual).toBeLessThan(1e-9);
  });

  it('cutoff when base source is 0V', () => {
    const s = base();
    s.add('R', 'RB', 'GND', 'B', 10000);
    s.add('R', 'RC', 'VDD', 'C', 1000);
    s.add('Q', 'Q1', 'C', 'GND', 10, { beta: 10, vbeOn: 0.7, rbe: 100, vceSat: 0.2, rce: 5, c: 'B' });
    s.solve(10, 3.3);
    expect(s.get('Q1').state).toBe('off');
    near(s.current('Q1:C'), 0, 1e-12);
    near(s.voltage('C'), 3.3, 1e-9);
  });
});

describe('solver invariants', () => {
  it('KCL residual ~0 and charge integrates element currents', () => {
    const s = base();
    s.add('R', 'R1', 'VDD', 'M', 1000);
    s.add('R', 'R2', 'M', 'GND', 2200);
    s.add('C', 'C1', 'M', 'GND', 1e-6);
    for (let i = 0; i < 3000; i++) s.solve(10, 3.3); // 30ms >> tau=2.2ms
    expect(s.kclResidual).toBeLessThan(1e-9);
    // settled: M = 3.3*2200/3200
    near(s.voltage('M'), 3.3 * 2200 / 3200, 1e-9);
    near(s.charge('C1'), 1e-6 * (3.3 * 2200 / 3200), 1e-9);
  });

  it('remove() drops the element from subsequent solves', () => {
    const s = base();
    s.add('R', 'R1', 'VDD', 'M', 1000);
    s.add('R', 'R2', 'M', 'GND', 1000);
    s.solve(10, 3.3);
    near(s.voltage('M'), 1.65);
    s.remove('R2');
    s.add('R', 'R2', 'M', 'GND', 3000);
    s.solve(10, 3.3);
    near(s.voltage('M'), 3.3 * 3000 / 4000);
  });

  it('trace returns monotonic step response to 3.3V', () => {
    const s = base();
    s.add('V', 'VS', 'IN', 'GND', 3.3);
    s.add('R', 'R1', 'IN', 'OUT', 1000);
    s.add('C', 'C1', 'OUT', 'GND', 1e-6);
    const series = s.trace('V:OUT', 10, 10); // 10ms, dt=10us (10*tau settles)
    expect(series.length).toBe(1001);
    for (let i = 1; i < series.length; i++) {
      expect(series[i].value).toBeGreaterThanOrEqual(series[i - 1].value - 1e-12);
    }
    near(series[series.length - 1].value, 3.3, 0.01);
  });
});
