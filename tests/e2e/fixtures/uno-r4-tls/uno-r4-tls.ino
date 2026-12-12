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
  // Workaround (2026-12-12, FE-side): without setCACert the library sends
  // AT+SETCAROOT=<sock> (no size = "default CA bundle"), which the engine
  // modem (npm/js/modem.js SETCAROOT) answers with bare ERROR — the
  // guest's prompted parser then waits out its 10s timeout and connect()
  // fails. setCACert takes the sized path (payload discarded unverified
  // by the modem/FetchGateway). Remove once the engine modem replies OK
  // to no-size SETCAROOT. Payload content is not verified on this path.
  c.setCACert("-----BEGIN CERTIFICATE-----\nMIIBdTCCAR2gAwIBAgIUdGVzdGZpeHR1cmVmb3J0aGlzY2VsbA==\n-----END CERTIFICATE-----\n");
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
