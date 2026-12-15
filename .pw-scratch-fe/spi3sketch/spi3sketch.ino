
#include <SPI.h>
uint8_t X(uint8_t b){return SPI.transfer(b);}
uint8_t spird(uint8_t cs,uint8_t regAddr){digitalWrite(cs,LOW);SPI.transfer(regAddr);uint8_t v=SPI.transfer(0xFF);digitalWrite(cs,HIGH);return v;}
uint8_t sdCmd(uint8_t i,uint32_t a,uint8_t c){X(0x40|i);X(a>>24);X(a>>16);X(a>>8);X(a);uint8_t r=X(c);for(int k=0;k<64&&r==0xFF;k++)r=X(0xFF);return r;}
void setup(){Serial.begin(9600);Serial.println("SPI3_RDY");
pinMode(PA4,OUTPUT);pinMode(PB12,OUTPUT);pinMode(PB13,OUTPUT);pinMode(PB14,OUTPUT);pinMode(PB15,OUTPUT);pinMode(PC6,OUTPUT);pinMode(PC7,OUTPUT);
digitalWrite(PA4,HIGH);digitalWrite(PB13,HIGH);digitalWrite(PB14,LOW);digitalWrite(PB15,HIGH);digitalWrite(PC6,HIGH);digitalWrite(PC7,HIGH);
SPI.begin();SPI.beginTransaction(SPISettings(1000000,MSBFIRST,SPI_MODE0));
Serial.print("MFRC_VER:");Serial.println(spird(PA4,0xB7),HEX);
Serial.print("NRF_STATUS:");Serial.println(spird(PB13,0x07),HEX);
Serial.print("CC_VER:");Serial.println(spird(PB15,0xB1),HEX);
digitalWrite(PC7,LOW);SPI.transfer(0x01);uint8_t hi=SPI.transfer(0x80);uint8_t lo=SPI.transfer(0x00);digitalWrite(PC7,HIGH);
Serial.print("MCP3008:");Serial.println(((hi&0x03)<<8)|lo);
SPI.beginTransaction(SPISettings(250000,MSBFIRST,SPI_MODE0));
digitalWrite(PC6,HIGH);for(int i=0;i<10;i++)X(0xFF);
digitalWrite(PC6,LOW);X(0xFF);delay(5);
uint8_t r=0xFF;for(int t=0;t<10&&r==0xFF;t++){r=sdCmd(0,0,0x95);if(r==0xFF){digitalWrite(PC6,HIGH);X(0xFF);digitalWrite(PC6,LOW);X(0xFF);}}
Serial.print("SD_R0:");Serial.println(r,HEX);
for(int t=0;t<100;t++){sdCmd(55,0,0xFF);r=sdCmd(41,0x40000000,0xFF);if(r==0)break;}
Serial.print("SD_R41:");Serial.println(r,HEX);
digitalWrite(PC6,LOW);r=sdCmd(17,1,0xFF);Serial.print("SD_R17:");Serial.println(r,HEX);
uint8_t tok=0xFF;for(int k=0;k<1000&&tok==0xFF;k++)tok=X(0xFF);
int sig=0;if(tok==0xFE){sig=X(0xFF)<<8|X(0xFF);}
digitalWrite(PC6,HIGH);X(0xFF);
Serial.print("SD_TOK:");Serial.print(tok,HEX);Serial.print(" SD_SIG0:");Serial.println(sig>>8,HEX);
Serial.println("SPI3_DONE");}
void loop(){Serial.println("SPI3_TICK");delay(1000);}
