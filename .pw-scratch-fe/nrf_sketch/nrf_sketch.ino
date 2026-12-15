#include <SPI.h>
static uint8_t X(uint8_t b){return SPI.transfer(b);}
static void wrReg(uint8_t r,uint8_t v){digitalWrite(PB13,LOW);X(0x20|r);X(v);digitalWrite(PB13,HIGH);delay(20);}
static uint8_t rdReg(uint8_t r){digitalWrite(PB13,LOW);X(r);uint8_t v=X(0xFF);digitalWrite(PB13,HIGH);delay(20);return v;}
static uint8_t nopStatus(){digitalWrite(PB13,LOW);uint8_t s=X(0xFF);digitalWrite(PB13,HIGH);delay(20);return s;}
static void hex2(uint8_t v){if(v<16)Serial.print("0");Serial.print(v,HEX);}
void setup(){Serial.begin(9600);Serial.println("NRF_RDY");
pinMode(PB13,OUTPUT);pinMode(PB14,OUTPUT);digitalWrite(PB13,HIGH);digitalWrite(PB14,LOW);
SPI.begin();SPI.beginTransaction(SPISettings(1000000,MSBFIRST,SPI_MODE0));delay(100);
Serial.print("NRF_STATUS:");hex2(nopStatus());Serial.println();
Serial.print("NRF_CFG:");hex2(rdReg(0x00));Serial.println();
Serial.print("NRF_CH:");hex2(rdReg(0x05));Serial.println();
wrReg(0x00,0x0A);wrReg(0x05,0x28);
Serial.print("NRF_CFG2:");hex2(rdReg(0x00));Serial.println();
Serial.print("NRF_CH2:");hex2(rdReg(0x05));Serial.println();
for(int i=0;i<3;i++){digitalWrite(PB13,LOW);X(0xA0);X(0x41+i);digitalWrite(PB13,HIGH);delay(20);}
digitalWrite(PB14,HIGH);delay(50);digitalWrite(PB14,LOW);
Serial.print("NRF_TXFULL:");Serial.println(nopStatus()&1);
digitalWrite(PB13,LOW);X(0xE1);digitalWrite(PB13,HIGH);delay(20);
Serial.print("NRF_FLUSH:");hex2(nopStatus());Serial.println();
Serial.println("NRF_DONE");}
void loop(){Serial.println("NRF_TICK");delay(1000);}
