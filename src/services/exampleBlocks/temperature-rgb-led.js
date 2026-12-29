/**
 * Block Editor Default Code
 * Project: Temperature Indicator using RGB LED (temperature-rgb-led)
 * Level: INTERMEDIATE | Category: Basic Analog Sensors
 */

export const temperatureRgbLedBlock = {
  slug: "temperature-rgb-led",
  title: "Temperature Indicator using RGB LED",
  level: "INTERMEDIATE",
  category: "Basic Analog Sensors",
  useBlocklyCode: false,
  blocklyXml: "",
  blocklyGeneratedCode: "// Temperature Indicator using RGB LED (NTC Thermistor)\n#include <math.h>\n\nconst int NTC_PIN = A0;\nconst int LED_R = 11;\nconst int LED_G = 10;\nconst int LED_B = 9;\nconst float BETA = 3950.0;\n\nvoid setColor(int r, int g, int b) {\n  analogWrite(LED_R, r);\n  analogWrite(LED_G, g);\n  analogWrite(LED_B, b);\n}\n\nvoid setup() {\n  Serial.begin(9600);\n  pinMode(NTC_PIN, INPUT);\n  pinMode(LED_R, OUTPUT);\n  pinMode(LED_G, OUTPUT);\n  pinMode(LED_B, OUTPUT);\n}\n\nvoid loop() {\n  int analogValue = analogRead(NTC_PIN);\n  if (analogValue > 0 && analogValue < 1023) {\n    float celsius = 1.0 / (log(1.0 / (1023.0 / analogValue - 1.0)) / BETA + 1.0 / 298.15) - 273.15;\n    Serial.print(\"Temp: \");\n    Serial.print(celsius, 1);\n    Serial.print(\" C -> \");\n\n    if (celsius < 20.0) {\n      setColor(0, 0, 255); // Cold -> Blue\n      Serial.println(\"COLD (Blue)\");\n    } else if (celsius < 30.0) {\n      setColor(0, 255, 0); // Normal -> Green\n      Serial.println(\"NORMAL (Green)\");\n    } else {\n      setColor(255, 0, 0); // Hot -> Red\n      Serial.println(\"HOT (Red)\");\n    }\n  }\n  delay(500);\n}\n",
};

export default temperatureRgbLedBlock;
