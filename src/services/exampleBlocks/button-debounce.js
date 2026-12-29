/**
 * Block Editor Default Code
 * Project: Button Debounce (button-debounce)
 * Level: BEGINNER | Category: Basic Input + Control
 */

export const buttonDebounceBlock = {
  slug: "button-debounce",
  title: "Button Debounce",
  level: "BEGINNER",
  category: "Basic Input + Control",
  useBlocklyCode: false,
  blocklyXml: "",
  blocklyGeneratedCode: "// Button Debounce (with Internal Pull-Up)\nconst int BTN_PIN = 2;\nconst int LED_PIN = 13;\n\nint ledState = LOW;\nint lastReading = HIGH;\nint buttonState = HIGH;\nunsigned long lastDebounceTime = 0;\nconst unsigned long debounceDelay = 30;\n\nvoid setup() {\n  pinMode(BTN_PIN, INPUT_PULLUP);\n  pinMode(LED_PIN, OUTPUT);\n  digitalWrite(LED_PIN, ledState);\n}\n\nvoid loop() {\n  int reading = digitalRead(BTN_PIN);\n\n  if (reading != lastReading) {\n    lastDebounceTime = millis();\n  }\n\n  if ((millis() - lastDebounceTime) > debounceDelay) {\n    if (reading != buttonState) {\n      buttonState = reading;\n      if (buttonState == LOW) {\n        ledState = !ledState;\n        digitalWrite(LED_PIN, ledState);\n      }\n    }\n  }\n\n  lastReading = reading;\n}\n",
};

export default buttonDebounceBlock;
