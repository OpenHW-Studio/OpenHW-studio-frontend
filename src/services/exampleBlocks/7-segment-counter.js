/**
 * Block Editor Default Code
 * Project: 7-Segment Display Counter (7-segment-counter)
 * Level: INTERMEDIATE | Category: Counters
 */

export const num7SegmentCounterBlock = {
  slug: "7-segment-counter",
  title: "7-Segment Display Counter",
  level: "INTERMEDIATE",
  category: "Counters",
  useBlocklyCode: false,
  blocklyXml: "",
  blocklyGeneratedCode: "// 7-Segment Display Counter (0 to 9)\n// Pins: A=2, B=3, C=4, D=5, E=6, F=7, G=8 (Common Cathode)\nconst int segPins[7] = {2, 3, 4, 5, 6, 7, 8};\n\nconst byte digits[10][7] = {\n  {1,1,1,1,1,1,0}, // 0\n  {0,1,1,0,0,0,0}, // 1\n  {1,1,0,1,1,0,1}, // 2\n  {1,1,1,1,0,0,1}, // 3\n  {0,1,1,0,0,1,1}, // 4\n  {1,0,1,1,0,1,1}, // 5\n  {1,0,1,1,1,1,1}, // 6\n  {1,1,1,0,0,0,0}, // 7\n  {1,1,1,1,1,1,1}, // 8\n  {1,1,1,1,0,1,1}  // 9\n};\n\nvoid setup() {\n  Serial.begin(9600);\n  for (int i = 0; i < 7; i++) {\n    pinMode(segPins[i], OUTPUT);\n  }\n}\n\nvoid loop() {\n  for (int d = 0; d < 10; d++) {\n    for (int s = 0; s < 7; s++) {\n      digitalWrite(segPins[s], digits[d][s] ? HIGH : LOW);\n    }\n    Serial.print(\"Count: \");\n    Serial.println(d);\n    delay(1000);\n  }\n}\n",
};

export default num7SegmentCounterBlock;
