#pragma once

// Mounting confirmed by the user: upright sensor roll is approximately 90°;
// sensor pitch falls when leaning right. All downstream axes use this frame.
namespace lumbar {
constexpr float wrap(float angle) {
  while(angle>180)angle-=360;
  while(angle<=-180)angle+=360;
  return angle;
}
constexpr float pitch(float sensorRoll) { return wrap(sensorRoll-90.0f); }
constexpr float roll(float sensorPitch) { return -sensorPitch; }
constexpr float rollRate(float sensorGyroY) { return -sensorGyroY; }
static_assert(pitch(90)==0 && pitch(110)==20 && pitch(70)==-20, "Upright and forward/backward reference");
static_assert(pitch(-179)==91, "Reference shift wraps angle boundary");
static_assert(roll(-20)==20 && roll(20)==-20 && rollRate(-5)==5, "Rightward roll and gyro must both be positive");
}
