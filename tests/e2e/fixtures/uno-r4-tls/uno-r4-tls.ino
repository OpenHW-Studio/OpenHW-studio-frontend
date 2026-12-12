#include <WiFiS3.h>
#include <WiFiSSLClient.h>
void setup() {
  Serial.begin(115200);
  delay(500);
  Serial.println("TLS-BEGIN");
  int st = WiFi.begin("test-ssid", "test-pass");
  Serial.print("STATUS=");
  Serial.println(st);
  WiFiSSLClient c;
  // No setCACert: library sends AT+SETCAROOT=<sock> (default CA bundle);
  // engine modem answers OK since uno-r4-emulator 873ca9c/6547e4f.
  if (c.connect("127.0.0.1", 18443)) {
    Serial.println("TLS-OK");
    c.println("GET / HTTP/1.0");
    c.println("Host: 127.0.0.1");
    c.println();
    while (c.connected() || c.available()) {
      char ch = c.read();
      if (ch == -1) break;
      Serial.write(ch);
    }
    c.stop();
    Serial.println("TLS-BROWSER-OK");
  } else {
    Serial.println("TLS-FAIL");
  }
}
void loop() { delay(1000); }
