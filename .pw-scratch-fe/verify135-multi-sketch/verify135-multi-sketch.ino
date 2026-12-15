#include <Wire.h>
TwoWire Wire2bus(PB11, PB10);
static uint8_t bcd(uint8_t v){return (v>>4)*10+(v&0x0F);}
void setup(){
  Serial.begin(9600); Serial.println("MULTI_RDY");
  Wire.setSDA(PB7); Wire.setSCL(PB6); Wire.begin();
  Wire2bus.begin();
  Wire.beginTransmission(0x68); Wire.write(0x00); Wire.write(0x56); Wire.write(0x34); Wire.write(0x12); Wire.write(0x01); Wire.write(0x01); Wire.write(0x01); Wire.write(0x24);
  int e1 = Wire.endTransmission(); delay(60);
  Wire.beginTransmission(0x68); Wire.write(0x00); Wire.endTransmission(false);
  Wire.requestFrom(0x68, (uint8_t)7);
  int s=bcd(Wire.read()), m=bcd(Wire.read()), h=bcd(Wire.read()); Wire.read();
  int d=bcd(Wire.read()), mo=bcd(Wire.read()), y=bcd(Wire.read());
  Serial.print("BUS1_RTC_E:"); Serial.print(e1);
  Serial.print(" RTC:"); Serial.print(h); Serial.print(":"); Serial.print(m); Serial.print(":"); Serial.print(s);
  Serial.print(" D"); Serial.print(d); Serial.print("/"); Serial.print(mo); Serial.print("/20"); Serial.println(y);
  Wire2bus.beginTransmission(0x50); Wire2bus.write(0x10); Wire2bus.write(0xAB); Wire2bus.write(0xCD);
  int e2 = Wire2bus.endTransmission(); delay(60);
  Wire2bus.beginTransmission(0x50); Wire2bus.write(0x10); Wire2bus.endTransmission(false);
  int n = Wire2bus.requestFrom(0x50, (uint8_t)2);
  int b0 = Wire2bus.available() ? Wire2bus.read() : -1;
  int b1 = Wire2bus.available() ? Wire2bus.read() : -1;
  Serial.print("BUS2_EEP_E:"); Serial.print(e2);
  Serial.print(" N:"); Serial.print(n);
  Serial.print(" B0:"); Serial.print(b0, HEX);
  Serial.print(" B1:"); Serial.println(b1, HEX);
  Serial.println("MULTI_DONE");
}
void loop(){ Serial.println("MULTI_TICK"); delay(1000); }
