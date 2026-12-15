#include <Wire.h>
void setup() {
  Serial.begin(9600);
  Serial.println("W7_RDY");
  Wire.setSDA(PB7); Wire.setSCL(PB6); Wire.begin();
  Wire.beginTransmission(0x68);
  Wire.write(0x00); Wire.write(0x56); Wire.write(0x34); Wire.write(0x12);
  Wire.write(0x01); Wire.write(0x01); Wire.write(0x01); Wire.write(0x24);
  int ew = Wire.endTransmission();
  Serial.print("EW:"); Serial.println(ew);
  delay(60);
  Wire.beginTransmission(0x68); Wire.write(0x00);
  int ep = Wire.endTransmission(false);
  Serial.print("EP:"); Serial.println(ep);
  int n = Wire.requestFrom(0x68, (uint8_t)7);
  Serial.print("N:"); Serial.println(n);
  Serial.print("AV:"); Serial.println(Wire.available());
  for (int i = 0; i < 7; i++) {
    int v = Wire.read();
    Serial.print("B"); Serial.print(i); Serial.print(":");
    Serial.println(v, HEX);
  }
  Serial.println("W7_DONE");
}
void loop() { delay(1000); }
