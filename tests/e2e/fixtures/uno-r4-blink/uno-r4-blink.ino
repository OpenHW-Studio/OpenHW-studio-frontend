void setup() {
  Serial.begin(115200);
  pinMode(LED_BUILTIN, OUTPUT);
  Serial.println("UNO_R4_READY");
}
void loop() {
  digitalWrite(LED_BUILTIN, HIGH);
  Serial.println("UNO_R4_TICK");
  delay(500);
  digitalWrite(LED_BUILTIN, LOW);
  delay(500);
}
