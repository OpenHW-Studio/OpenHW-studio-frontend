import { test, expect } from '@playwright/test';

// Phase B AVR feature-audit cells (ATmega328P/Uno): timers, interrupts,
// EEPROM, watchdog, ADC modes, analog comparator, input capture.
// Each cell is a failing->passing isolated test with serial markers.

let backendCompileRequests = 0;
let lastCircuit = null;

async function boot(page, circuit) {
  lastCircuit = circuit;
  backendCompileRequests = 0;
  page.on('request', (req) => {
    if (req.url().includes('/api/compile')) backendCompileRequests += 1;
  });
  await page.addInitScript(() => {
    window.localStorage.setItem('openhw-tour-completed', 'true');
    window.localStorage.setItem('openhw.compiler.mode', 'browser');
  });
  page.on('console', (m) => { const t = m.text(); if (t.includes('PBDBG')) console.log('PBCONSOLE:', t.slice(0, 260)); });
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 120000 });
  await page.waitForTimeout(3500);
  const setup = await page.evaluate((c) => window.OpenHWE2E.setupCircuit(c), circuit);
  expect(setup.ok, JSON.stringify(setup)).toBe(true);
}

async function run(page, name, runArgs) {
  let verdict;
  try {
    verdict = await page.evaluate((a) => window.OpenHWE2E.run(a), runArgs);
  } catch (err) {
    if (!/Execution context was destroyed|navigat/i.test(String(err?.message || '')) || !lastCircuit) throw err;
    page.on('console', (m) => { const t = m.text(); if (t.includes('PBDBG')) console.log('PBCONSOLE:', t.slice(0, 260)); });
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 120000 });
    await page.waitForTimeout(3500);
    await page.evaluate((c) => window.OpenHWE2E.setupCircuit(c), lastCircuit);
    verdict = await page.evaluate((a) => window.OpenHWE2E.run(a), runArgs);
  }
  const compile = await page.evaluate(() => window.__openhwLastCompileResult || null);
  console.log(`PB_RESULT ${name} pass=${verdict.pass} compile=${compile?.compileSource}/${compile?.compilerFallback?.code || ''} backendReq=${backendCompileRequests}`);
  console.log(`PB_SERIAL ${name}: ${(verdict.serial || '').slice(0, 700).replace(/\n/g, ' | ')}`);
  await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
  await page.waitForTimeout(1200);
  return { verdict, compile };
}

const num = (s, re) => {
  const matches = [...String(s || '').matchAll(new RegExp(re, 'g'))];
  return Number(matches.at(-1)?.[1] ?? NaN);
};
const UNO = { id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 100, y: 100 };

test.describe('Uno Phase-B AVR features', () => {
  test.setTimeout(300000);

  test('PB1 EEPROM write timing + readback', async ({ page }) => {
    await boot(page, {
      components: [UNO],
      wires: [],
      code: [
        '#include <avr/io.h>',
        'void setup(){Serial.begin(9600);Serial.println("PB1_READY");',
        'EEAR=10;EEDR=0xA5;EECR=(1<<EEMPE);EECR|=(1<<EEPE);',
        'Serial.print("EEPE_BUSY:");Serial.println((EECR&(1<<EEPE))?1:0);',
        'while(EECR&(1<<EEPE)){}',
        'EEAR=10;EECR|=(1<<EERE);while(EECR&(1<<EEPE)){}',
        'Serial.print("EE_READ:");Serial.println(EEDR,HEX);',
        'if(EEDR==0xA5)Serial.println("PB1_OK");}',
        'void loop(){delay(3000);}',
      ].join('\n'),
    });
    const { verdict } = await run(page, 'PB1', { forMs: 9000, serialNeedle: 'PB1_READY', telemetryMode: 'detail' });
    expect(verdict.pass).toBe(true);
    expect(verdict.serial).toContain('PB1_OK');
  });

  test('PB2 watchdog reset loop', async ({ page }) => {
    await boot(page, {
      components: [UNO],
      wires: [],
      code: [
        '#include <avr/wdt.h>',
        'void setup(){Serial.begin(9600);Serial.println("PB2_BOOT");wdt_enable(WDTO_15MS);}',
        'void loop(){delay(2000);}',
      ].join('\n'),
    });
    const { verdict } = await run(page, 'PB2', { forMs: 8000, serialNeedle: 'PB2_BOOT', telemetryMode: 'detail' });
    expect(verdict.pass).toBe(true);
    const boots = (String(verdict.serial || '').match(/PB2_BOOT/g) || []).length;
    console.log('PB2 boots:', boots);
    expect(boots).toBeGreaterThanOrEqual(3);
  });

  test('PB3 INT0 falling + INT1 rising + PCINT0 counts', async ({ page }) => {
    await boot(page, {
      components: [UNO],
      wires: [],
      code: [
        'volatile int c0=0,c1=0,cp=0;',
        'void onInt0(){c0++;}',
        'void onInt1(){c1++;}',
        'ISR(PCINT0_vect){cp++;}',
        'void setup(){Serial.begin(9600);Serial.println("PB3_READY");',
        'pinMode(2,OUTPUT);pinMode(3,OUTPUT);pinMode(8,OUTPUT);',
        'attachInterrupt(digitalPinToInterrupt(2),onInt0,FALLING);',
        'attachInterrupt(digitalPinToInterrupt(3),onInt1,RISING);',
        'PCICR|=(1<<PCIE0);PCMSK0|=(1<<PCINT0);sei();}',
        'void loop(){digitalWrite(2,HIGH);digitalWrite(3,LOW);digitalWrite(8,HIGH);delay(50);',
        'digitalWrite(2,LOW);digitalWrite(3,HIGH);digitalWrite(8,LOW);delay(50);',
        'Serial.print("C0:");Serial.print(c0);Serial.print(" C1:");Serial.print(c1);Serial.print(" CP:");Serial.println(cp);}',
      ].join('\n'),
    });
    const { verdict } = await run(page, 'PB3', { forMs: 6000, serialNeedle: 'PB3_READY', telemetryMode: 'detail' });
    expect(verdict.pass).toBe(true);
    expect(num(verdict.serial, 'C0:(\\d+)')).toBeGreaterThan(5);
    expect(num(verdict.serial, 'C1:(\\d+)')).toBeGreaterThan(5);
    expect(num(verdict.serial, 'CP:(\\d+)')).toBeGreaterThan(10);
  });

  test('PB4 ADC free-running retrigger', async ({ page }) => {
    await boot(page, {
      components: [
        UNO,
        { id: 'pot1', type: 'openhw-potentiometer', attrs: { value: '25' }, x: 400, y: 100 },
      ],
      wires: [
        { from: 'uno1:5V', to: 'pot1:1' }, { from: 'uno1:gnd_1', to: 'pot1:2' }, { from: 'pot1:SIG', to: 'uno1:A0' },
      ],
      code: [
        'void setup(){Serial.begin(9600);Serial.println("PB4_READY");',
        'ADMUX=0x40;ADCSRA=0xE6;delay(50);}',
        'void loop(){static int n=0;unsigned long t0=millis();while(!(ADCSRA&0x10)){if(millis()-t0>200){Serial.println("FREE_TIMEOUT");delay(3000);return;}}',
        'ADCSRA|=0x10;int v=ADC;Serial.print("FREE_ADC:");Serial.println(v);',
        'if(++n>=4){if(v>650&&v<880)Serial.println("PB4_OK");delay(3000);}}',
      ].join('\n'),
    });
    const { verdict } = await run(page, 'PB4', { forMs: 10000, serialNeedle: 'PB4_READY', telemetryMode: 'detail' });
    expect(verdict.pass).toBe(true);
    expect(verdict.serial).toContain('PB4_OK');
    expect(verdict.serial).not.toContain('FREE_TIMEOUT');
  });

  test('PB5 analog comparator falling-output interrupt', async ({ page }) => {
    await boot(page, {
      components: [UNO],
      wires: [
        { from: 'uno1:gnd_1', to: 'uno1:7' },
      ],
      code: [
        'volatile int cmp=0;',
        'ISR(ANALOG_COMP_vect){cmp++;}',
        'void setup(){Serial.begin(9600);Serial.println("PB5_READY");',
        'pinMode(6,OUTPUT);pinMode(7,INPUT);sei();',
        'ACSR=(1<<ACIE)|2;}', // ACIE + ACIS=10 (falling output edge)
        'void loop(){for(int i=0;i<3;i++){digitalWrite(6,LOW);delay(80);digitalWrite(6,HIGH);delay(80);}',
        'Serial.print("CMP:");Serial.println(cmp);',
        'if(cmp>=2)Serial.println("PB5_OK");delay(2000);}',
      ].join('\n'),
    });
    const { verdict } = await run(page, 'PB5', { forMs: 10000, serialNeedle: 'PB5_READY', telemetryMode: 'detail' });
    expect(verdict.pass).toBe(true);
    expect(num(verdict.serial, 'CMP:(\\d+)')).toBeGreaterThanOrEqual(2);
    expect(verdict.serial).toContain('PB5_OK');
  });

  test('PB6 Timer1 input capture on pin5 button edges', async ({ page }) => {
    await boot(page, {
      components: [
        UNO,
        { id: 'btn1', type: 'openhw-pushbutton-6mm', attrs: {}, x: 450, y: 120 },
      ],
      wires: [
        { from: 'uno1:5', to: 'btn1:1A' }, { from: 'uno1:gnd_1', to: 'btn1:2A' },
      ],
      code: [
        'volatile unsigned int cap1=0,cap2=0;volatile int caps=0;',
        'ISR(TIMER1_CAPT_vect){unsigned int v=ICR1;if(caps==0)cap1=v;else if(caps==1)cap2=v;caps++;}',
        'void setup(){Serial.begin(9600);Serial.println("PB6_READY");pinMode(5,INPUT_PULLUP);',
        'TCCR1A=0;TCCR1B=(1<<ICES1)|(1<<CS11)|(1<<CS10);TIMSK1=(1<<ICIE1);sei();}',
        'void loop(){Serial.print("CAPS:");Serial.print(caps);Serial.print(" C1:");Serial.print(cap1);Serial.print(" C2:");Serial.println(cap2);',
        'if(caps>=2&&cap2>cap1)Serial.println("PB6_OK");delay(700);}',
      ].join('\n'),
    });
    const { verdict } = await run(page, 'PB6', {
      forMs: 14000, serialNeedle: 'PB6_READY', telemetryMode: 'detail',
      events: [
        { compId: 'btn1', afterMs: 3000, event: 'press' },
        { compId: 'btn1', afterMs: 5000, event: 'release' },
        { compId: 'btn1', afterMs: 8000, event: 'press' },
        { compId: 'btn1', afterMs: 10000, event: 'release' },
      ],
    });
    expect(verdict.pass).toBe(true);
    const capsAll = [...String(verdict.serial || '').matchAll(/CAPS:(\d+) C1:(\d+) C2:(\d+)/g)];
    const lastCap = capsAll[capsAll.length - 1];
    expect(Number(lastCap?.[1] || 0)).toBeGreaterThanOrEqual(2);
    expect(Number(lastCap?.[3] || 0)).toBeGreaterThan(Number(lastCap?.[2] || 0));
    expect(verdict.serial).toContain('PB6_OK');
  });

  test('PB7 Timer0 millis under PWM + Timer1 phase-correct TOP=ICR1', async ({ page }) => {
    await boot(page, {
      components: [UNO],
      wires: [],
      code: [
        'void setup(){Serial.begin(9600);Serial.println("PB7_READY");',
        'analogWrite(6,128);',
        'TCCR1A=0x82;TCCR1B=0x0A;ICR1=20000;OCR1A=10000;',
        'delay(100);unsigned long t0=millis();unsigned int a=TCNT1;delay(100);',
        'unsigned long dt=millis()-t0;unsigned int b=TCNT1;',
        'Serial.print("MILLIS_DT:");Serial.println(dt);',
        'Serial.print("TCNT:");Serial.print(a);Serial.print("-");Serial.println(b);',
        'if(dt>70&&dt<160)Serial.println("PB7_OK");}',
        'void loop(){delay(3000);}',
      ].join('\n'),
    });
    const { verdict } = await run(page, 'PB7', { forMs: 9000, serialNeedle: 'PB7_READY', telemetryMode: 'detail' });
    expect(verdict.pass).toBe(true);
    expect(num(verdict.serial, 'MILLIS_DT:(\\d+)')).toBeGreaterThan(70);
    expect(num(verdict.serial, 'MILLIS_DT:(\\d+)')).toBeLessThan(160);
    expect(verdict.serial).toContain('PB7_OK');
  });
});
