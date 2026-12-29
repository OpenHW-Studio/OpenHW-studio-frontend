/**
 * Block Editor Default Code
 * Project: Up-Down Counter (up-down-counter)
 * Level: INTERMEDIATE | Category: Counters
 */

export const upDownCounterBlock = {
  slug: "up-down-counter",
  title: "Up-Down Counter",
  level: "INTERMEDIATE",
  category: "Counters",
  useBlocklyCode: false,
  blocklyXml: "",
  blocklyGeneratedCode: "// Up-Down Counter with 2 Push Buttons\n// Up Button = Pin 2, Down Button = Pin 4 (Internal Pull-Up)\nconst int UP_BTN = 2;\nconst int DOWN_BTN = 4;\n\nint count = 0;\nint lastUp = HIGH;\nint lastDown = HIGH;\n\nvoid setup() {\n  Serial.begin(9600);\n  pinMode(UP_BTN, INPUT_PULLUP);\n  pinMode(DOWN_BTN, INPUT_PULLUP);\n  Serial.println(\"Up-Down Counter Ready! Count: 0\");\n}\n\nvoid loop() {\n  int upState = digitalRead(UP_BTN);\n  int downState = digitalRead(DOWN_BTN);\n\n  if (lastUp == HIGH && upState == LOW) {\n    count++;\n    Serial.print(\"UP   -> Count: \");\n    Serial.println(count);\n    delay(30); // debounce\n  }\n\n  if (lastDown == HIGH && downState == LOW) {\n    count--;\n    Serial.print(\"DOWN -> Count: \");\n    Serial.println(count);\n    delay(30); // debounce\n  }\n\n  lastUp = upState;\n  lastDown = downState;\n  delay(10);\n}\n",
};

export default upDownCounterBlock;
