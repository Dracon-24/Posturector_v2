#pragma once
#include <cstdarg>
#include <cstdint>
#include <cstdio>
#include <cstring>

constexpr double PI = 3.14159265358979323846;
constexpr int LOW = 0, OUTPUT = 1;
using gpio_num_t = int;
inline uint64_t fixtureTimeUs;
inline bool fixtureMissing;
inline int fixtureAxes[6];
inline int fixturePwm;

inline uint32_t millis() { return fixtureTimeUs / 1000; }
inline uint32_t micros() { return fixtureTimeUs; }
inline uint64_t esp_timer_get_time() { return fixtureTimeUs; }
inline uint32_t esp_random() { return 0x12345678; }
inline void delay(unsigned) {}
inline void digitalWrite(int, int) {}
inline void pinMode(int, int) {}
inline bool ledcAttach(int, int, int) { return true; }
inline void ledcWrite(int, int pwm) { fixturePwm = pwm; }
inline void gpio_input_enable(int) {}
inline int gpio_get_level(int) { return fixturePwm ? 1 : 0; }

struct FixtureSerial {
  void setTxBufferSize(int) {}
  void begin(int) {}
  int available() { return 0; }
  int read() { return -1; }
};
inline FixtureSerial Serial;

struct FixtureWire {
  int reg = 0, offset = 0;
  uint8_t registers[256] = {};
  void begin(int, int) {}
  void end() {}
  void setClock(int) {}
  void setTimeOut(int) {}
  void beginTransmission(int) { offset = 0; }
  void write(int byte) {
    if (offset++ == 0) reg = byte;
    else registers[reg] = byte;
  }
  int endTransmission(bool = true) { return 0; }
  int requestFrom(int, uint8_t n) {
    offset = 0;
    return fixtureMissing && (reg == 0x3A || reg == 0x3B) ? 0 : n;
  }
  uint8_t read() {
    if (reg == 0x75) return 0x70;
    if (reg == 0x3A) return 1;
    if (reg != 0x3B) return registers[reg];
    const int index = offset++;
    if (index == 6 || index == 7) return 0;
    const auto value = static_cast<uint16_t>(fixtureAxes[index / 2 - (index > 7)]);
    return index % 2 ? value & 255 : value >> 8;
  }
};
inline FixtureWire Wire;

struct BeltWifiLink {
  void begin() {}
  bool tick(bool) { return false; }
  bool active() { return false; }
  bool takeCommand(char*, size_t) { return false; }
  bool setup(char*, bool) { return false; }
  int availableForWrite() { return 65536; }
  void write(const uint8_t* bytes, size_t length) { fwrite(bytes, 1, length, stdout); }
  void printf(const char* format, ...) {
    va_list args;
    va_start(args, format);
    vprintf(format, args);
    va_end(args);
  }
};
