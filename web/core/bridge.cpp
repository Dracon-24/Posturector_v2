#include "portable_firmware.inc"

constexpr const char* operations[] = {
  "", "heartbeat", "calibrate", "start_posture", "stop", "mode_demo", "mode_production", "reset"
};
uint32_t browserCommandId = 0;

extern "C" {

void belt_init(double time, uint32_t bootA, uint32_t bootB) {
  clockUs = static_cast<uint64_t>(time);
  seed1 = bootA;
  seed2 = bootB;
  setup();
}

void belt_step(double time, int input, float ax, float ay, float az, float gx, float gy, float gz) {
  clockUs = static_cast<uint64_t>(time);
  pendingInput = static_cast<InputState>(input);
  decoded = {ax, ay, az, gx, gy, gz};
  loop();
  pendingInput = InputState::idle;
}

void belt_command(double time, unsigned operation) {
  if (!operation || operation >= sizeof(operations) / sizeof(operations[0])) return;
  clockUs = static_cast<uint64_t>(time);
  char line[80];
  snprintf(line, sizeof(line), "%s %lu %s", bootId,
    static_cast<unsigned long>(++browserCommandId), operations[operation]);
  command(line);
}

void belt_snapshot() { telemetry(clockUs); }

int belt_verify() {
  AdaptiveVerification test;
  test.begin();
  while (!test.tick()) {}
  fprintf(stderr, "Adaptive checkpoints: %u, failures: %d, max error: %.12g\n",
    test.checked, test.failures, test.maxError);
  return test.failures;
}
}
