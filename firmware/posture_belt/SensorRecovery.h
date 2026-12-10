#pragma once
#include <stdint.h>
// Short outages pause processing; a >=1 s outage stops monitoring but does not
// erase the canonical baseline. Bus retries remain motor-off and rate-limited.
struct SensorRecovery {
  bool pending=false;
  uint32_t since=0,lastProbe=0,failures=0,recoveries=0;
  static constexpr uint32_t BRIDGE_MS=1000, PROBE_MS=1000;
  constexpr bool missing(uint32_t now,uint32_t lastGood) {
    failures++;if(pending)return false;
    pending=true;since=lastGood;lastProbe=now;return true;
  }
  constexpr bool prolonged(uint32_t now)const{return pending&&static_cast<uint32_t>(now-since)>=BRIDGE_MS;}
  constexpr bool probeDue(uint32_t now) {
    if(!pending||static_cast<uint32_t>(now-lastProbe)<PROBE_MS)return false;
    lastProbe=now;return true;
  }
  constexpr uint32_t accepted(uint32_t now) {
    if(!pending)return 0;uint32_t gap=now-since;pending=false;recoveries++;return gap;
  }
};
constexpr bool recoveryChecks(){
  SensorRecovery r;
  if(!r.missing(120,100)||r.missing(140,100)||r.prolonged(1099)||!r.prolonged(1100))return false;
  if(r.probeDue(1119)||!r.probeDue(1120)||r.probeDue(1121))return false;
  if(r.accepted(1150)!=1050||r.pending||r.failures!=2||r.recoveries!=1||r.accepted(1200)!=0)return false;
  SensorRecovery wrap;if(!wrap.missing(10,0xfffffff0U)||wrap.accepted(20)!=36)return false;
  return true;
}
static_assert(recoveryChecks(),"Recovery pause, retry bounds, counters and timer wrap");
