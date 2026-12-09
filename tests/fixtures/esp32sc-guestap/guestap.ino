// guestap.ino — classic-ESP32 (esp32sc / esp32sim) firmware under test for
// tests/e2e/esp32sc-guestap-gateway.spec.js.
//
// The guest is ITSELF the access point: WiFi.softAP() brings up a WPA2 AP
// with its own DHCP server (ESP-IDF default AP netif 192.168.4.1) and hosts
// an HTTP server on :80. There is no station of its own. The engine's
// virtual station (--wifi-sta / esp32sim_wifi_sta, board attr
// `wifiSta=ssid=OPENHW-GUESTAP,psk=guestap-pass,...`, NO built-in AP) joins
// this AP over the emulated air; with the Ethernet relay on, the page/gateway
// side is that station's host: it DHCPs against the guest AP, prepares ARP
// answers for its lease, and speaks TCP/HTTP to the guest server. Serial
// markers are the firmware-side evidence channel:
//
//   GUESTAP-START            setup() entered
//   AP-IP=192.168.4.1        softAPIP() after softAP()+server.begin()
//   GUESTAP-READY            AP + HTTP server up
//   GUESTAP-JOINED mac=..    WiFi AP-station-connected event (virtual station)
//   GUESTAP-STATUS stations=N  periodic poll (also proves the sketch loops)
//   GUESTAP-HTTP <uri>       server handled an HTTP request
//
// Body served on every path: the exact marker line the e2e host peer asserts.
#include <WiFi.h>
#include <WebServer.h>

static const char *AP_SSID = "OPENHW-GUESTAP";
static const char *AP_PSK = "guestap-pass"; // 12 chars: WPA2-PSK minimum is 8
static const char *MARKER = "guestap-marker-7f3a";

static WebServer server(80);

static void onWifiEvent(WiFiEvent_t event, WiFiEventInfo_t info) {
  if (event == ARDUINO_EVENT_WIFI_AP_STACONNECTED) {
    Serial.print("GUESTAP-JOINED mac=");
    for (int i = 0; i < 6; i++) {
      if (i) Serial.print(':');
      if (info.wifi_ap_staconnected.mac[i] < 16) Serial.print('0');
      Serial.print(info.wifi_ap_staconnected.mac[i], HEX);
    }
    Serial.print(" aid=");
    Serial.println(info.wifi_ap_staconnected.aid);
  } else if (event == ARDUINO_EVENT_WIFI_AP_STADISCONNECTED) {
    Serial.print("GUESTAP-LEFT mac=");
    for (int i = 0; i < 6; i++) {
      if (i) Serial.print(':');
      if (info.wifi_ap_stadisconnected.mac[i] < 16) Serial.print('0');
      Serial.print(info.wifi_ap_stadisconnected.mac[i], HEX);
    }
    Serial.print(" aid=");
    Serial.println(info.wifi_ap_stadisconnected.aid);
  }
}

static void handleRoot() {
  Serial.print("GUESTAP-HTTP ");
  Serial.println(server.uri());
  server.send(200, "text/plain", MARKER);
}

void setup() {
  Serial.begin(115200);
  delay(500);
  Serial.println("GUESTAP-START");
  WiFi.onEvent(onWifiEvent);
  WiFi.mode(WIFI_AP);
  // Channel 6 explicit (engine station follows the beacon's DS parameter).
  if (!WiFi.softAP(AP_SSID, AP_PSK, 6)) {
    Serial.println("GUESTAP-AP-FAILED");
  }
  server.on("/", handleRoot);
  server.on("/hello", handleRoot);
  server.begin();
  Serial.print("AP-IP=");
  Serial.println(WiFi.softAPIP());
  Serial.println("GUESTAP-READY");
}

void loop() {
  server.handleClient();
  static uint32_t lastStatus = 0;
  uint32_t now = millis();
  if (now - lastStatus >= 5000) {
    lastStatus = now;
    Serial.print("GUESTAP-STATUS stations=");
    Serial.println(WiFi.softAPgetStationNum());
  }
  delay(1);
}
