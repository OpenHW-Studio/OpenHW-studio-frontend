/**
 * Block Editor Default Code
 * Project: Up Counter (up-counter)
 * Level: INTERMEDIATE | Category: Counters
 */

export const upCounterBlock = {
  slug: "up-counter",
  title: "Up Counter",
  level: "INTERMEDIATE",
  category: "Counters",
  useBlocklyCode: false,
  blocklyXml: "",
  blocklyGeneratedCode: "// 4-Bit Binary Up Counter (0 to 15)\n// Bit 0 = Pin 10, Bit 1 = Pin 11, Bit 2 = Pin 12, Bit 3 = Pin 13\n\nint count = 0;\n\nvoid setup() {\n  Serial.begin(9600);\n  pinMode(10, OUTPUT);\n  pinMode(11, OUTPUT);\n  pinMode(12, OUTPUT);\n  pinMode(13, OUTPUT);\n}\n\nvoid loop() {\n  digitalWrite(10, (count & 1) ? HIGH : LOW); // Bit 0\n  digitalWrite(11, (count & 2) ? HIGH : LOW); // Bit 1\n  digitalWrite(12, (count & 4) ? HIGH : LOW); // Bit 2\n  digitalWrite(13, (count & 8) ? HIGH : LOW); // Bit 3\n\n  Serial.print(\"Count: \");\n  Serial.println(count);\n\n  count = (count + 1) % 16; // 0 -> 15, then wrap to 0\n  delay(1000);\n}\n",
};

export default upCounterBlock;
