/**
 * Block Editor Default Code
 * Project: Smart Home Automation System (smart-home-automation)
 * Level: ADVANCED | Category: IoT Systems
 */

export const smartHomeAutomationBlock = {
  slug: "smart-home-automation",
  title: "Smart Home Automation System",
  level: "ADVANCED",
  category: "IoT Systems",
  useBlocklyCode: false,
  blocklyXml: "",
  blocklyGeneratedCode: `// Smart Home Automation System
// Controls Smart Light (Pin 2), Fan Motor via L293D (IN1=Pin 8, IN2=Pin 7, EN=Pin 9 PWM), and Alarm Buzzer (Pin 5)

const int LIGHT_PIN  = 2;
const int FAN_IN1    = 8;
const int FAN_IN2    = 7;
const int FAN_EN_PWM = 9;
const int BUZZER_PIN = 5;

void setup() {
  Serial.begin(9600);
  pinMode(LIGHT_PIN, OUTPUT);
  pinMode(FAN_IN1, OUTPUT);
  pinMode(FAN_IN2, OUTPUT);
  pinMode(FAN_EN_PWM, OUTPUT);
  pinMode(BUZZER_PIN, OUTPUT);
  Serial.println("Smart Home Automation System Ready");
}

void loop() {
  // Active Mode: Light ON, Fan ON (PWM 200), Alarm Beep
  digitalWrite(LIGHT_PIN, HIGH);
  digitalWrite(FAN_IN1, HIGH);
  digitalWrite(FAN_IN2, LOW);
  analogWrite(FAN_EN_PWM, 200);
  tone(BUZZER_PIN, 1000, 500);
  Serial.println("[HOME] Light: ON | Fan: ON | Alarm: BEEP");
  delay(2000);

  // Standby Mode: Light OFF, Fan OFF, Alarm OFF
  digitalWrite(LIGHT_PIN, LOW);
  digitalWrite(FAN_IN1, LOW);
  digitalWrite(FAN_IN2, LOW);
  analogWrite(FAN_EN_PWM, 0);
  noTone(BUZZER_PIN);
  Serial.println("[HOME] Light: OFF | Fan: OFF | Alarm: OFF");
  delay(2000);
}
`,
};

export default smartHomeAutomationBlock;
