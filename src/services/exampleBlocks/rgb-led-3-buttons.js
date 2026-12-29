/**
 * Block Editor Default Code
 * Project: Control RGB LED with 3 Push Buttons (rgb-led-3-buttons)
 * Level: BEGINNER | Category: Basic Input + Control
 */

export const rgbLed3ButtonsBlock = {
  slug: "rgb-led-3-buttons",
  title: "Control RGB LED with 3 Push Buttons",
  level: "BEGINNER",
  category: "Basic Input + Control",
  useBlocklyCode: false,
  blocklyXml: "",
  blocklyGeneratedCode: "// Control RGB LED with 3 Push Buttons (Internal Pull-Up)\nconst int BTN_R = 2, BTN_G = 7, BTN_B = 4;\nconst int LED_R = 9, LED_G = 10, LED_B = 11;\n\nvoid setColor(bool r, bool g, bool b) {\n  digitalWrite(LED_R, r ? HIGH : LOW);\n  digitalWrite(LED_G, g ? HIGH : LOW);\n  digitalWrite(LED_B, b ? HIGH : LOW);\n}\n\nvoid setup() {\n  pinMode(BTN_R, INPUT_PULLUP);\n  pinMode(BTN_G, INPUT_PULLUP);\n  pinMode(BTN_B, INPUT_PULLUP);\n\n  pinMode(LED_R, OUTPUT);\n  pinMode(LED_G, OUTPUT);\n  pinMode(LED_B, OUTPUT);\n\n  setColor(false, false, false);\n}\n\nvoid loop() {\n  if (digitalRead(BTN_R) == LOW) {\n    setColor(true, false, false);\n  } else if (digitalRead(BTN_G) == LOW) {\n    setColor(false, true, false);\n  } else if (digitalRead(BTN_B) == LOW) {\n    setColor(false, false, true);\n  }\n  delay(20);\n}\n",
};

export default rgbLed3ButtonsBlock;
