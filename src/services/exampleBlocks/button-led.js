/**
 * Block Editor Default Code
 * Project: Control LED with Push Button (button-led)
 * Level: BEGINNER | Category: Basic Input + Control
 */

export const buttonLedBlock = {
  slug: "button-led",
  title: "Control LED with Push Button",
  level: "BEGINNER",
  category: "Basic Input + Control",
  useBlocklyCode: false,
  blocklyXml: "",
  blocklyGeneratedCode: "// Control LED with Push Button (Click to Toggle)\n\nconst int BTN_PIN = 2;\nconst int LED_PIN = 13;\n\nbool ledState = false;\nint lastBtnState = HIGH;\n\nvoid setup() {\n  pinMode(BTN_PIN, INPUT_PULLUP);\n  pinMode(LED_PIN, OUTPUT);\n  digitalWrite(LED_PIN, LOW);\n}\n\nvoid loop() {\n  int btnState = digitalRead(BTN_PIN);\n\n  if (lastBtnState == HIGH && btnState == LOW) {\n    ledState = !ledState;\n    digitalWrite(LED_PIN, ledState ? HIGH : LOW);\n    delay(50); // debounce\n  }\n\n  lastBtnState = btnState;\n  delay(10);\n}\n",
};

export default buttonLedBlock;
