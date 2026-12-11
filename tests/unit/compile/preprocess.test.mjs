import { describe, expect, it } from 'vitest';
import { preprocess } from '../../../src/compile/runtime/preprocess.js';

describe('preprocess prototype extraction', () => {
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
});
