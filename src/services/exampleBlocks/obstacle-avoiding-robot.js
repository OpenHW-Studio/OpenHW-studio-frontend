/**
 * Block Editor Default Code
 * Project: Obstacle Avoiding Robot (obstacle-avoiding-robot)
 * Level: ADVANCED | Category: Robotics Systems
 */

export const obstacleAvoidingRobotBlock = {
  slug: "obstacle-avoiding-robot",
  title: "Obstacle Avoiding Robot",
  level: "ADVANCED",
  category: "Robotics Systems",
  useBlocklyCode: false,
  blocklyXml: "",
  blocklyGeneratedCode: `// Obstacle Avoiding Robot (HC-SR04 + Servo + L293D + 2x DC Motors)
#include <Servo.h>

const int TRIG_PIN  = 9;
const int ECHO_PIN  = 10;
const int SERVO_PIN = 11;

// Left Motor (L293D Bridge 1)
const int ENA_PIN = 5;
const int IN1_PIN = 6;
const int IN2_PIN = 7;

// Right Motor (L293D Bridge 2)
const int ENB_PIN = 3;
const int IN3_PIN = 8;
const int IN4_PIN = 12;

const int OBSTACLE_CM = 25;
Servo scanServo;

long readDistanceCm() {
  digitalWrite(TRIG_PIN, LOW);
  delayMicroseconds(2);
  digitalWrite(TRIG_PIN, HIGH);
  delayMicroseconds(10);
  digitalWrite(TRIG_PIN, LOW);
  long duration = pulseIn(ECHO_PIN, HIGH, 30000);
  if (duration == 0) return 200;
  return (long)(duration / 58.0);
}

void moveForward(int speedVal) {
  digitalWrite(IN1_PIN, HIGH); digitalWrite(IN2_PIN, LOW);
  digitalWrite(IN3_PIN, HIGH); digitalWrite(IN4_PIN, LOW);
  analogWrite(ENA_PIN, speedVal);
  analogWrite(ENB_PIN, speedVal);
}

void moveBackward(int speedVal) {
  digitalWrite(IN1_PIN, LOW); digitalWrite(IN2_PIN, HIGH);
  digitalWrite(IN3_PIN, LOW); digitalWrite(IN4_PIN, HIGH);
  analogWrite(ENA_PIN, speedVal);
  analogWrite(ENB_PIN, speedVal);
}

void turnLeft(int speedVal) {
  digitalWrite(IN1_PIN, LOW);  digitalWrite(IN2_PIN, HIGH);
  digitalWrite(IN3_PIN, HIGH); digitalWrite(IN4_PIN, LOW);
  analogWrite(ENA_PIN, speedVal);
  analogWrite(ENB_PIN, speedVal);
}

void turnRight(int speedVal) {
  digitalWrite(IN1_PIN, HIGH); digitalWrite(IN2_PIN, LOW);
  digitalWrite(IN3_PIN, LOW);  digitalWrite(IN4_PIN, HIGH);
  analogWrite(ENA_PIN, speedVal);
  analogWrite(ENB_PIN, speedVal);
}

void stopMotors() {
  digitalWrite(IN1_PIN, LOW); digitalWrite(IN2_PIN, LOW);
  digitalWrite(IN3_PIN, LOW); digitalWrite(IN4_PIN, LOW);
  analogWrite(ENA_PIN, 0);
  analogWrite(ENB_PIN, 0);
}

void setup() {
  Serial.begin(9600);
  pinMode(TRIG_PIN, OUTPUT);
  pinMode(ECHO_PIN, INPUT);
  pinMode(ENA_PIN, OUTPUT); pinMode(IN1_PIN, OUTPUT); pinMode(IN2_PIN, OUTPUT);
  pinMode(ENB_PIN, OUTPUT); pinMode(IN3_PIN, OUTPUT); pinMode(IN4_PIN, OUTPUT);

  scanServo.attach(SERVO_PIN);
  scanServo.write(90);
  delay(300);
  Serial.println("Obstacle Avoiding Robot Ready");
}

void loop() {
  long dist = readDistanceCm();
  Serial.print("Distance: ");
  Serial.print(dist);
  Serial.print(" cm -> ");

  if (dist > OBSTACLE_CM) {
    Serial.println("FORWARD");
    moveForward(200);
    delay(200);
  } else {
    Serial.println("OBSTACLE! Scanning...");
    stopMotors();
    delay(250);

    scanServo.write(30);
    delay(400);
    long rightDist = readDistanceCm();

    scanServo.write(150);
    delay(400);
    long leftDist = readDistanceCm();

    scanServo.write(90);
    delay(250);

    Serial.print("Scan L="); Serial.print(leftDist);
    Serial.print(" cm | R="); Serial.print(rightDist); Serial.println(" cm");

    if (leftDist <= OBSTACLE_CM && rightDist <= OBSTACLE_CM) {
      Serial.println("Action: REVERSE & TURN");
      moveBackward(180);
      delay(400);
      turnRight(200);
      delay(450);
    } else if (leftDist >= rightDist) {
      Serial.println("Action: TURN LEFT");
      turnLeft(200);
      delay(450);
    } else {
      Serial.println("Action: TURN RIGHT");
      turnRight(200);
      delay(450);
    }
    stopMotors();
    delay(150);
  }
}
`,
};

export default obstacleAvoidingRobotBlock;
