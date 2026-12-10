#pragma once

#include <cstdarg>
#include <cstdint>
#include <cstdio>
#include <cstring>

constexpr double PI = 3.14159265358979323846;
constexpr int LOW = 0, OUTPUT = 1;
using gpio_num_t = int;

enum class InputState { missing = -1, sample = 0, idle = 1, clockGap = 2 };
struct DecodedInput {
  float ax, ay, az, gx, gy, gz;
};
inline InputState pendingInput = InputState::idle;
inline DecodedInput decoded{};
inline uint64_t clockUs;
inline uint32_t seed1, seed2;
inline int motorLevel;

inline uint32_t millis() { return clockUs / 1000; }
inline uint64_t esp_timer_get_time() { return clockUs; }
inline uint32_t esp_random() {
  const uint32_t result = seed1;
  seed1 = seed2;
  return result;
}
inline void delay(unsigned) {}
inline void digitalWrite(int, int) {}
inline void pinMode(int, int) {}
inline bool ledcAttach(int, int, int) { return true; }
inline void ledcWrite(int, int duty) { motorLevel = duty ? 1 : 0; }
inline void gpio_input_enable(int) {}
inline int gpio_get_level(int) { return motorLevel; }

struct SerialBoundary {
  void setTxBufferSize(int) {}
  void begin(int) {}
};
inline SerialBoundary Serial;

struct BeltWifiLink {
  void begin() {}
  int availableForWrite() { return 65536; }
  void write(const uint8_t* data, size_t length) { fwrite(data, 1, length, stdout); }
  void printf(const char* format, ...) {
    va_list args;
    va_start(args, format);
    vprintf(format, args);
    va_end(args);
  }
};
