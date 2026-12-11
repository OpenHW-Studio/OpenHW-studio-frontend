// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { preprocess } from '../../../src/compile/runtime/preprocess.js';

const wrap = (source) => preprocess([{ name: 'esp1.ino', source }]).source;

describe('sketch preprocessor brace tracking', () => {
  it('tracks braces on a `void setup(){ Serial...;` line (brace + semicolon)', () => {
    // Regression: the declaration-flush branch used to `continue` without
    // counting braces, so the setup body was misread as top-level code and
    // clang failed with "a type specifier is required for all declarations".
    const out = wrap([
      'int sp[4]={16,17,18,19};',
      'void setup(){ Serial.begin(115200);',
      ' for(int i=0;i<4;i++) pinMode(sp[i],OUTPUT);',
      ' Serial.println("RDY"); }',
      'void loop(){ delay(25); }',
      '',
    ].join('\n'));
    expect(out).toContain('for(int i=0;i<4;i++) pinMode(sp[i],OUTPUT);');
    expect(out).not.toContain('for(int i=0;i<4;i++);');
    // No prototype may be emitted for statements inside setup.
    const header = out.split('#line')[0];
    expect(header).not.toContain('pinMode');
  });

  it('does not greedily swallow the first body statement into a prototype', () => {
    // Regression: params `([\s\S]*)` matched across `){ for(...){` and
    // emitted `void loop(){ for(int s=0;s<4;s++);` as the prototype.
    const out = wrap([
      'void setup(){ Serial.begin(115200); }',
      'void loop(){ for(int s=0;s<4;s++){ delay(25); } }',
      '',
    ].join('\n'));
    const header = out.split('#line')[0];
    const protos = header.split('\n').filter((l) => /^void (setup|loop)\(/.test(l));
    expect(protos.length).toBeGreaterThan(0);
    for (const p of protos) expect(p).toMatch(/^void (setup|loop)\(\);$/);
    expect(header).not.toContain('for(');
    expect(out).toContain('void loop(){ for(int s=0;s<4;s++){ delay(25); } }');
  });

  it('still prototypes plain multi-statement signatures and defaults', () => {
    const out = wrap([
      'int helper(int x = 3) { return x + 1; }',
      'void setup(){ Serial.begin(115200); }',
      'void loop(){ Serial.println(helper()); }',
      '',
    ].join('\n'));
    expect(out).toContain('int helper(int x = 3);');
    expect(out).toContain('helper()');
  });

  it('does not swallow single-line function bodies containing for loops', () => {
    const sketch = [
      'long rdHX(int dt, int sck) { unsigned long t0 = millis(); for (int i = 0; i < 24; i++) { digitalWrite(sck, HIGH); } return 0; }',
      'void chk(const char *n, int c) { Serial.print(n); for (int i = 0; i < 2; i++) { Serial.print(c); } }',
      'void setup() { Serial.begin(9600); }',
      'void loop() { delay(1000); }',
    ].join('\n');
    const out = preprocess([{ name: 'bp1.ino', source: sketch }]);
    const header = out.source.split('#line')[0];
    expect(header).toContain('long rdHX(int dt, int sck);');
    expect(header).toContain('void chk(const char *n, int c);');
    expect(header).not.toContain('for (int i = 0; i < 24; i++);');
    // Definitions survive verbatim in the body.
    expect(out.source).toContain('for (int i = 0; i < 24; i++) { digitalWrite(sck, HIGH); }');
  });

  it('still handles multi-line signatures, defaults, const and fn pointers', () => {
    const multi = preprocess([{ name: 's.ino', source: 'int compute(int a,\n int b) {\n return a + b;\n}\nvoid setup(){}\nvoid loop(){}\n' }]);
    expect(multi.source.split('#line')[0]).toContain('int compute(int a, int b);');
    const defaults = preprocess([{ name: 's.ino', source: 'int f(int x = 5) { return x; }\nvoid setup(){}\nvoid loop(){}\n' }]);
    expect(defaults.source.split('#line')[0]).toContain('int f(int x = 5);');
    expect(defaults.source).toContain('int f(int x) {');
    const fnPtr = preprocess([{ name: 's.ino', source: 'void apply(int (*cb)(int), int v) { cb(v); }\nvoid setup(){}\nvoid loop(){}\n' }]);
    expect(fnPtr.source.split('#line')[0]).toContain('void apply(int (*cb)(int), int v);');
  });
})
