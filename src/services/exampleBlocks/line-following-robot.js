/**
 * Block Editor Default Code
 * Project: Line Following Robot (line-following-robot)
 * Level: ADVANCED | Category: Robotics Systems
 */

export const lineFollowingRobotBlock = {
  slug: "line-following-robot",
  title: "Line Following Robot",
  level: "ADVANCED",
  category: "Robotics Systems",
  useBlocklyCode: false,
  blocklyXml: "",
  blocklyGeneratedCode: `// Line Following Robot (2x LDR Sensors + L293D + 2x DC Motors)
const int LEFT_SENSOR_PIN  = A0;
const int RIGHT_SENSOR_PIN = A1;

// Left Motor (L293D Bridge 1)
const int ENA_PIN = 5;
const int IN1_PIN = 6;
const int IN2_PIN = 7;

// Right Motor (L293D Bridge 2)
const int ENB_PIN = 3;
const int IN3_PIN = 8;
const int IN4_PIN = 12;

const int THRESHOLD = 500; // < 500 = Dark (Black Line), >= 500 = Bright (White Surface)

void setMotors(int leftSpeed, int rightSpeed) {
  if (leftSpeed > 0) {
    digitalWrite(IN1_PIN, HIGH); digitalWrite(IN2_PIN, LOW);
    analogWrite(ENA_PIN, leftSpeed);
  } else if (leftSpeed < 0) {
    digitalWrite(IN1_PIN, LOW);  digitalWrite(IN2_PIN, HIGH);
    analogWrite(ENA_PIN, -leftSpeed);
  } else {
    digitalWrite(IN1_PIN, LOW);  digitalWrite(IN2_PIN, LOW);
    analogWrite(ENA_PIN, 0);
  }

  if (rightSpeed > 0) {
    digitalWrite(IN3_PIN, HIGH); digitalWrite(IN4_PIN, LOW);
    analogWrite(ENB_PIN, rightSpeed);
  } else if (rightSpeed < 0) {
    digitalWrite(IN3_PIN, LOW);  digitalWrite(IN4_PIN, HIGH);
    analogWrite(ENB_PIN, -rightSpeed);
  } else {
    digitalWrite(IN3_PIN, LOW);  digitalWrite(IN4_PIN, LOW);
    analogWrite(ENB_PIN, 0);
  }
}

void setup() {
  Serial.begin(9600);
  pinMode(LEFT_SENSOR_PIN, INPUT);
  pinMode(RIGHT_SENSOR_PIN, INPUT);
  pinMode(ENA_PIN, OUTPUT); pinMode(IN1_PIN, OUTPUT); pinMode(IN2_PIN, OUTPUT);
  pinMode(ENB_PIN, OUTPUT); pinMode(IN3_PIN, OUTPUT); pinMode(IN4_PIN, OUTPUT);
  Serial.println("Line Following Robot Ready");
}

void loop() {
  int leftVal  = analogRead(LEFT_SENSOR_PIN);
  int rightVal = analogRead(RIGHT_SENSOR_PIN);
  bool leftDark  = (leftVal < THRESHOLD);
  bool rightDark = (rightVal < THRESHOLD);

  Serial.print("L="); Serial.print(leftVal);
  Serial.print(" | R="); Serial.print(rightVal);
  Serial.print(" -> ");

  if (!leftDark && !rightDark) {
    Serial.println("FORWARD");
    setMotors(200, 200);
  } else if (leftDark && !rightDark) {
    Serial.println("TURN LEFT");
    setMotors(0, 200);
  } else if (!leftDark && rightDark) {
    Serial.println("TURN RIGHT");
    setMotors(200, 0);
  } else {
    Serial.println("STOP (Line/Intersection)");
    setMotors(0, 0);
  }
  delay(200);
}
`,
};

export default lineFollowingRobotBlock;
