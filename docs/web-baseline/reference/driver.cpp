#include "firmware-fixture.inc"

constexpr const char* operations[] = {
  "", "heartbeat", "calibrate", "start_posture", "stop", "mode_demo"
};
extern "C" {
void fixture_setup() { setup(); }
void fixture_step(double tUs, int kind, int axRaw, int ayRaw, int azRaw,
                  int gxRaw, int gyRaw, int gzRaw) {
  fixtureTimeUs = static_cast<uint64_t>(tUs);
  if (kind > 0) {
    char line[80];
    snprintf(line, sizeof(line), "%s %lu %s", bootId,
             static_cast<unsigned long>(lastCommand) + 1, operations[kind]);
    command(line);
    return;
  }
  fixtureMissing = kind < 0;
  int values[] = {axRaw, ayRaw, azRaw, gxRaw, gyRaw, gzRaw};
  memcpy(fixtureAxes, values, sizeof(values));
  loop();
}
int fixture_verify() {
  AdaptiveVerification test;
  test.begin();
  while (!test.tick()) {}
  fprintf(stderr, "Adaptive checkpoints: %u, failures: %d, max error: %.12g\n",
          test.checked, test.failures, test.maxError);
  return test.failures;
}
}
#ifndef __EMSCRIPTEN__
int main(int argc, char**) {
  if (argc != 1) return fixture_verify() ? 1 : 0;
  fixture_setup();
  double timestamp;
  int kind, axRaw, ayRaw, azRaw, gxRaw, gyRaw, gzRaw;
  while (scanf("%lf%d%d%d%d%d%d%d", &timestamp, &kind, &axRaw, &ayRaw,
               &azRaw, &gxRaw, &gyRaw, &gzRaw) == 8) {
    fixture_step(timestamp, kind, axRaw, ayRaw, azRaw, gxRaw, gyRaw, gzRaw);
  }
}
#endif
