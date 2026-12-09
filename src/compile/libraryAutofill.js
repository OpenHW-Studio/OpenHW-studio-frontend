/**
 * libraryAutofill.js — on-demand `#include` & `depends=` resolver for `library.txt`.
 *
 * Fetches `/api/lib-index` once per session (cached in memory), scans active
 * sketch code for `#include <Header.h>` and existing `library.txt` entries for
 * transitive `depends=`, and appends only missing libraries while preserving
 * all user-written lines and `@version` pins.
 */

const CORE_OR_STD_HEADERS = new Set([
  'arduino.h', 'wiring.h', 'pins_arduino.h', 'avr/pgmspace.h', 'avr/io.h',
  'avr/interrupt.h', 'avr/sleep.h', 'avr/wdt.h', 'pgmspace.h',
  'stdint.h', 'stddef.h', 'stdbool.h', 'stdio.h', 'stdlib.h', 'string.h',
  'math.h', 'ctype.h', 'limits.h', 'float.h', 'inttypes.h', 'time.h',
  'wire.h', 'spi.h', 'eeprom.h', 'softwareserial.h', 'wificlient.h',
  'webserver.h', 'httpupdate.h', 'esp8266wifi.h',
  'littlefs.h', 'spiffs.h', 'sd.h', 'sd_mmc.h', 'bleutils.h',
  'blescan.h', 'bleadvertiseddevice.h', 'btstacklib.h', 'pico/stdlib.h',
  // NOTE: wifi.h/httpclient.h/bledevice.h/fs.h deliberately NOT here any
  // more — they are core-bundled libraries the browser packs don't ship;
  // the scan below seeds them via the backend index when known.
  'hardware/gpio.h', 'hardware/pwm.h', 'hardware/i2c.h', 'hardware/spi.h',
  'hardware/uart.h', 'hardware/adc.h', 'vector', 'string', 'algorithm',
  'memory', 'map', 'set', 'array', 'cmath', 'cstdio', 'cstdlib', 'cstring',
]);

const BUILTIN_HEADER_INDEX = {
  headers: {
    'Adafruit_SSD1306.h': 'Adafruit SSD1306',
    'Adafruit_GFX.h': 'Adafruit GFX Library',
    'Adafruit_GrayOLED.h': 'Adafruit GFX Library',
    'Adafruit_SPITFT.h': 'Adafruit GFX Library',
    'Adafruit_BusIO_Register.h': 'Adafruit BusIO',
    'Adafruit_I2CDevice.h': 'Adafruit BusIO',
    'Adafruit_SPIDevice.h': 'Adafruit BusIO',
    'Adafruit_Sensor.h': 'Adafruit Unified Sensor',
    'Adafruit_MPU6050.h': 'Adafruit MPU6050',
    'Adafruit_NeoPixel.h': 'Adafruit NeoPixel',
    'Adafruit_ILI9341.h': 'Adafruit ILI9341',
    'Adafruit_ST7735.h': 'Adafruit ST7735 and ST7789 Library',
    'Adafruit_ST7789.h': 'Adafruit ST7735 and ST7789 Library',
    'Adafruit_ST77xx.h': 'Adafruit ST7735 and ST7789 Library',
    'Adafruit_VL53L0X.h': 'Adafruit_VL53L0X',
    'Adafruit_BME280.h': 'Adafruit BME280 Library',
    'Adafruit_BMP280.h': 'Adafruit BMP280 Library',
    'Adafruit_SHT31.h': 'Adafruit SHT31 Library',
    'Adafruit_INA219.h': 'Adafruit INA219',
    'Adafruit_ADS1X15.h': 'Adafruit ADS1X15',
    'Adafruit_PWMServoDriver.h': 'Adafruit PWM Servo Driver Library',
    'Adafruit_TCS34725.h': 'Adafruit TCS34725',
    'DHT.h': 'DHT sensor library',
    'DHT_U.h': 'DHT sensor library',
    'OneWire.h': 'OneWire',
    'DallasTemperature.h': 'DallasTemperature',
    'LiquidCrystal_I2C.h': 'LiquidCrystal I2C',
    'LiquidCrystal.h': 'LiquidCrystal',
    'Servo.h': 'Servo',
    'ESP32Servo.h': 'ESP32Servo',
    'AccelStepper.h': 'AccelStepper',
    'MultiStepper.h': 'AccelStepper',
    'Stepper.h': 'Stepper',
    'ArduinoJson.h': 'ArduinoJson',
    'PubSubClient.h': 'PubSubClient',
    'ModbusMaster.h': 'ModbusMaster',
    'RTClib.h': 'RTClib',
    'HX711.h': 'HX711',
    'MFRC522.h': 'MFRC522',
    'IRremote.h': 'IRremote',
    'IRremote.hpp': 'IRremote',
    'FastLED.h': 'FastLED',
    'U8g2lib.h': 'U8g2',
    'U8x8lib.h': 'U8g2',
    'TFT_eSPI.h': 'TFT_eSPI',
    'GxEPD2_BW.h': 'GxEPD2',
    'GxEPD2_3C.h': 'GxEPD2',
    'LedControl.h': 'LedControl',
    'TM1637Display.h': 'TM1637',
    'Keypad.h': 'Keypad',
    'NewPing.h': 'NewPing',
    'TinyGPS++.h': 'TinyGPSPlus',
    'TinyGPSPlus.h': 'TinyGPSPlus',
    'Ticker.h': 'Ticker',
    'BlynkSimpleEsp32.h': 'Blynk',
    'MPU6050.h': 'MPU6050',
    'MAX30105.h': 'SparkFun MAX3010x Pulse and Proximity Sensor Library',
    'spo2_algorithm.h': 'SparkFun MAX3010x Pulse and Proximity Sensor Library',
    'heartRate.h': 'SparkFun MAX3010x Pulse and Proximity Sensor Library',
    'SD.h': 'SD',
    'Ethernet.h': 'Ethernet',
  },
  libraries: {
    'adafruit ssd1306': { name: 'Adafruit SSD1306', version: '', depends: ['Adafruit GFX Library'] },
    'adafruit gfx library': { name: 'Adafruit GFX Library', version: '', depends: ['Adafruit BusIO'] },
    'adafruit busio': { name: 'Adafruit BusIO', version: '', depends: [] },
    'adafruit mpu6050': { name: 'Adafruit MPU6050', version: '', depends: ['Adafruit BusIO', 'Adafruit Unified Sensor'] },
    'adafruit ili9341': { name: 'Adafruit ILI9341', version: '', depends: ['Adafruit GFX Library', 'Adafruit BusIO'] },
    'adafruit st7735 and st7789 library': { name: 'Adafruit ST7735 and ST7789 Library', version: '', depends: ['Adafruit GFX Library', 'Adafruit BusIO'] },
    'adafruit bme280 library': { name: 'Adafruit BME280 Library', version: '', depends: ['Adafruit Unified Sensor', 'Adafruit BusIO'] },
    'adafruit bmp280 library': { name: 'Adafruit BMP280 Library', version: '', depends: ['Adafruit Unified Sensor', 'Adafruit BusIO'] },
    'adafruit sht31 library': { name: 'Adafruit SHT31 Library', version: '', depends: ['Adafruit BusIO'] },
    'adafruit ina219': { name: 'Adafruit INA219', version: '', depends: ['Adafruit BusIO'] },
    'adafruit ads1x15': { name: 'Adafruit ADS1X15', version: '', depends: ['Adafruit BusIO'] },
    'adafruit pwm servo driver library': { name: 'Adafruit PWM Servo Driver Library', version: '', depends: ['Adafruit BusIO'] },
    'dht sensor library': { name: 'DHT sensor library', version: '', depends: ['Adafruit Unified Sensor'] },
    'dallastemperature': { name: 'DallasTemperature', version: '', depends: ['OneWire'] },
    'gxepd2': { name: 'GxEPD2', version: '', depends: ['Adafruit GFX Library'] },
    'rtclib': { name: 'RTClib', version: '', depends: ['Adafruit BusIO'] },
  },
};

let _cachedIndex = null;
let _inflightIndex = null;

export async function fetchLibraryIndex({ force = false } = {}) {
  if (_cachedIndex && !force) return _cachedIndex;
  if (_inflightIndex && !force) return _inflightIndex;

  _inflightIndex = fetch('/api/lib-index')
    .then(async (res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      _cachedIndex = {
        headers: { ...BUILTIN_HEADER_INDEX.headers, ...(data?.headers || {}) },
        libraries: { ...BUILTIN_HEADER_INDEX.libraries, ...(data?.libraries || {}) },
      };
      return _cachedIndex;
    })
    .catch(() => {
      _cachedIndex = {
        headers: { ...BUILTIN_HEADER_INDEX.headers },
        libraries: { ...BUILTIN_HEADER_INDEX.libraries },
      };
      return _cachedIndex;
    })
    .finally(() => {
      _inflightIndex = null;
    });

  return _inflightIndex;
}

export function extractAngleIncludes(sourceText) {
  const found = [];
  const seen = new Set();
  // Both <...> and "..." forms: quoted includes of LIBRARY headers are
  // common (e.g. #include "USBHIDKeyboard.h") and must seed autofill the
  // same way. Local tab headers ("MyHeader.h" shipped as a tab) resolve
  // through the tab mechanism below, not here — the seed walk only adds
  // names the backend index knows, so tab headers simply won't match.
  const re = /^\s*#\s*include\s*<(?:([^>\r\n]+))>|^\s*#\s*include\s*"([^"\r\n]+)"/gm;
  let m;
  while ((m = re.exec(String(sourceText || ''))) !== null) {
    const raw = (m[1] || m[2] || '').trim();
    if (!raw || seen.has(raw)) continue;
    seen.add(raw);
    found.push(raw);
  }
  return found;
}

/**
 * Resolve missing libraries + transitive `depends=` for `library.txt`.
 * Preserves all existing comments, blank lines, and user `@version` pins.
 */
export function computeLibraryAutofill(libraryTxtContent, codeSources, index) {
  const headersMap = index?.headers || {};
  const librariesMap = index?.libraries || {};

  // Build case-insensitive header lookup once
  const headersLower = new Map();
  for (const [hdr, libName] of Object.entries(headersMap)) {
    headersLower.set(hdr.toLowerCase(), libName);
  }

  const existingLines = typeof libraryTxtContent === 'string' && libraryTxtContent.length > 0
    ? libraryTxtContent.split(/\r?\n/)
    : [];

  // Track user-written libraries (case-insensitive) so we never overwrite or duplicate them
  const existingNamesLower = new Set();
  const seedLibNames = [];
  for (const line of existingLines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const namePart = trimmed.split('@')[0].trim();
    if (!namePart) continue;
    const lower = namePart.toLowerCase();
    if (!existingNamesLower.has(lower)) {
      existingNamesLower.add(lower);
      seedLibNames.push(namePart);
    }
  }

  // Scan #include <...> from active board code files
  const combinedSource = Array.isArray(codeSources) ? codeSources.join('\n') : String(codeSources || '');
  for (const inc of extractAngleIncludes(combinedSource)) {
    const incLower = inc.toLowerCase();
    const baseLower = incLower.split('/').pop();
    const matched = headersMap[inc] || headersLower.get(incLower) || headersLower.get(baseLower);
    // Core/stdlib headers (Arduino.h, stdint.h, Wire.h, ...) stay skipped —
    // the core pack always provides them. But headers like WiFi.h /
    // HTTPClient.h / BLEDevice.h / Preferences.h / FS.h are CORE-BUNDLED
    // LIBRARIES: arduino-cli resolves them from the core tree, while the
    // browser core packs ship only inc/core. When the backend index knows
    // such a header (core roots are indexed now), seed it so the ZIP
    // fallback fetches the real core library instead of dying
    // 'file not found' (or worse, linking a same-named wrong-arch pack).
    const isCoreLibHeader = matched && CORE_OR_STD_HEADERS.has(baseLower);
    if (!isCoreLibHeader && (CORE_OR_STD_HEADERS.has(incLower) || CORE_OR_STD_HEADERS.has(baseLower))) continue;
    if (matched) seedLibNames.push(matched);
  }

  // Recursively resolve libraries and their `depends`
  const visited = new Set();
  const toAdd = [];

  function visit(libName) {
    const clean = String(libName || '').trim();
    if (!clean) return;
    const lower = clean.toLowerCase();
    if (visited.has(lower)) return;
    visited.add(lower);

    const meta = librariesMap[lower];
    const canonicalName = meta?.name || clean;
    const version = meta?.version ? String(meta.version).trim() : '';

    if (!existingNamesLower.has(lower)) {
      existingNamesLower.add(lower);
      toAdd.push(version ? `${canonicalName}@${version}` : canonicalName);
    }

    if (Array.isArray(meta?.depends)) {
      for (const dep of meta.depends) {
        visit(dep);
      }
    }
  }

  for (const name of seedLibNames) {
    visit(name);
  }

  if (toAdd.length === 0) {
    return { nextContent: String(libraryTxtContent || ''), added: [] };
  }

  const outLines = [...existingLines];
  while (outLines.length > 0 && outLines[outLines.length - 1].trim() === '') {
    outLines.pop();
  }
  outLines.push(...toAdd);

  return {
    nextContent: outLines.join('\n') + '\n',
    added: toAdd,
  };
}

