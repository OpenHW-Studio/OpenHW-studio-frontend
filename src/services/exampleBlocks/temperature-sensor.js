/**
 * Block Editor Default Code
 * Project: Temperature Sensor (NTC) with Buzzer Alarm (temperature-sensor)
 * Level: BEGINNER | Category: Basic Analog Sensors
 */

export const temperatureSensorBlock = {
  slug: "temperature-sensor",
  title: "Temperature Sensor (NTC) with Buzzer Alarm",
  level: "BEGINNER",
  category: "Basic Analog Sensors",
  useBlocklyCode: false,
  blocklyXml: "",
  blocklyGeneratedCode: "// Temperature Sensor (NTC) with Buzzer Alarm\n#include <math.h>\n\nconst int NTC_PIN = A0;\nconst int BUZZER_PIN = 8;\nconst float BETA = 3950.0;\nconst float TEMP_THRESHOLD = 30.0;\n\nvoid setup() {\n  Serial.begin(9600);\n  pinMode(NTC_PIN, INPUT);\n  pinMode(BUZZER_PIN, OUTPUT);\n}\n\nvoid loop() {\n  int analogValue = analogRead(NTC_PIN);\n  if (analogValue > 0 && analogValue < 1023) {\n    float celsius = 1.0 / (log(1.0 / (1023.0 / analogValue - 1.0)) / BETA + 1.0 / 298.15) - 273.15;\n    Serial.print(\"Temperature: \");\n    Serial.print(celsius, 1);\n    Serial.println(\" C\");\n\n    if (celsius >= TEMP_THRESHOLD) {\n      tone(BUZZER_PIN, 900, 200);\n      delay(250);\n    } else {\n      noTone(BUZZER_PIN);\n    }\n  }\n  delay(300);\n}\n",
};

export default temperatureSensorBlock;
