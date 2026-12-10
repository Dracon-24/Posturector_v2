// ESP32 / MPU-6500 (WHO_AM_I 0x70), MPU-9250 (0x71) / user-verified v919 module.
// SDA21 SCL22 IN25; user confirms module VCC=3V3 and common GND.
// Hardware algorithm: local adaptive EMA/equal-weight policy, or explicit BENCH.
// Production timing is the default; review demo timing is explicitly selected.
#include <Arduino.h>
#include <Wire.h>
#include <esp_timer.h>
#include <esp_system.h>
#include <driver/gpio.h>
#include <math.h>
#include "AdaptiveController.h"
#include "AdaptiveVerification.h"
#include "LumbarFrame.h"
#include "WifiLink.h"
#include "SensorRecovery.h"
BeltWifiLink beltLink;
SensorRecovery sensorRecovery;
char sensorIssue[48]="";
bool haveSample=false;
uint64_t excludedAdaptiveUs=0;
uint64_t lastAcceptedUs=0;
uint32_t acceptedSamples=0;

constexpr uint8_t MOTOR=25, SENSOR_SDA=21, SENSOR_SCL=22;
constexpr float ALPHA=.98f, DEG=180.0f/PI;
constexpr uint32_t LEASE_MS=2500, SAMPLE_TIMEOUT_MS=150;
uint8_t address=0, who=0;
char bootId[17], fault[48]="", state[16]="DISARMED", policy[16]="posture";
uint32_t seq=0, lastCommand=0, lastHost=0, lastSampleMs=0, calibrationStart=0;
uint32_t outsideStart=0, patternStart=0, feedbackCount=0, corrections=0;
uint32_t motorTestStart=0;
uint64_t previousUs=0, rateStartUs=0;
float pitch=0,roll=0,basePitch=0,baseRoll=0,pitchStd=0,rollStd=0;
float ax=0,ay=0,az=0,gx=0,gy=0,gz=0, biasX=0,biasY=0,biasZ=0;
float pitchDev=0,rollDev=0,pitchThreshold=4,rollThreshold=4,calibrationProgress=0;
bool initialized=false,calibrated=false,observing=false,stable=false;
uint8_t pwm=0;
belt::Controller adaptive;
belt::Feedback adaptiveFeedback;
AdaptiveVerification verification;
bool demoMode=false;
uint64_t feedbackUs=0,axisStart[2]={0,0};
double axisResponseSum=0;uint32_t axisResponseCount=0,eventId=0,activeFeedbackId=0,eventDrops=0;
float feedbackInitial=0;
char feedbackDirection[10]="neutral";
uint32_t lastReassert=0,calibrationId=0,calibrationDurationMs=0;
void emitEvent(const char* kind,const char* axis,uint64_t now,uint64_t start,const char* direction,float initial,float finalValue){
  char line[512];uint32_t id=++eventId;
  if(strcmp(kind,"feedback")==0)activeFeedbackId=id;
  int n=snprintf(line,sizeof(line),"{\"v\":1,\"type\":\"event\",\"bootId\":\"%s\",\"id\":%lu,\"feedbackId\":%lu,\"kind\":\"%s\",\"axis\":\"%s\",\"tUs\":%llu,\"startUs\":%llu,\"responseSec\":%.6f,\"direction\":\"%s\",\"initialDeviation\":%.4f,\"finalDeviation\":%.4f}\n",
    bootId,(unsigned long)id,(unsigned long)activeFeedbackId,kind,axis,(unsigned long long)now,(unsigned long long)start,start&&now>=start?(now-start)/1e6:0,direction,initial,finalValue);
  if(n>0&&n<(int)sizeof(line)&&beltLink.availableForWrite()>=n)beltLink.write((const uint8_t*)line,n);else eventDrops++;
}
void censorObservation(){
  if(observing){uint64_t now=esp_timer_get_time();
    for(int i=0;i<2;i++)if(axisStart[i])emitEvent("censored",i==0?"pitch":"roll",now,axisStart[i],feedbackDirection,feedbackInitial,fmaxf(pitchDev,rollDev));
    emitEvent("censored","overall",now,feedbackUs,feedbackDirection,feedbackInitial,fmaxf(pitchDev,rollDev));}
  axisStart[0]=axisStart[1]=0;feedbackUs=0;
}
void resetAdaptation(){adaptive.reset(demoMode);adaptiveFeedback=belt::Feedback();lastReassert=0;axisResponseSum=0;axisResponseCount=0;}
struct Stats {
  uint32_t n=0; double mean=0,m2=0;
  void add(float x){++n;double d=x-mean;mean+=d/n;m2+=d*(x-mean);}
  float sd() const {return n?sqrt(m2/n):0;}
};
Stats calP,calR,calX,calY,calZ;
struct Point {float p,r;uint32_t ms;};
Point window[110]; uint16_t windowHead=0,windowCount=0;

float wrap(float angle){while(angle>180)angle-=360;while(angle<=-180)angle+=360;return angle;}
void motorOff(){pwm=0;ledcWrite(MOTOR,0);}
void resetObservation(){censorObservation();observing=false;outsideStart=0;windowCount=0;windowHead=0;stable=false;}
void disarm(){motorOff();resetObservation();strcpy(state,fault[0]?"FAULT":calibrated?"READY":"DISARMED");}
void fail(const char* reason){motorOff();resetObservation();calibrated=false;initialized=false;
  strncpy(fault,reason,sizeof(fault)-1);fault[sizeof(fault)-1]=0;strcpy(state,"FAULT");}
void missingSample(const char* reason){
  motorOff();
  if(sensorRecovery.missing(millis(),lastSampleMs)){
    seq++;resetObservation();previousUs=0;initialized=false;
    // A missing interval cannot establish a continuous good-posture period.
    adaptive.axes[0].inGood=adaptive.axes[1].inGood=false;
  }
  strncpy(sensorIssue,reason,sizeof(sensorIssue)-1);
}
double adaptiveTime(uint64_t now){return (now-excludedAdaptiveUs)/1000.0;}
bool readBytes(uint8_t reg,uint8_t* bytes,size_t n){Wire.beginTransmission(address);Wire.write(reg);
  if(Wire.endTransmission(false)!=0||Wire.requestFrom(address,static_cast<uint8_t>(n))!=n)return false;
  for(size_t i=0;i<n;i++)bytes[i]=Wire.read();return true;}
bool writeReg(uint8_t reg,uint8_t value){Wire.beginTransmission(address);Wire.write(reg);Wire.write(value);
  if(Wire.endTransmission()!=0)return false;uint8_t actual=0;return readBytes(reg,&actual,1)&&actual==value;}
bool sensorSetup(){
  for(uint8_t candidate: {static_cast<uint8_t>(0x68),static_cast<uint8_t>(0x69)}){
    address=candidate;if(readBytes(0x75,&who,1)&&(who==0x70||who==0x71||who==0x73))break;address=0;}
  if(!address)return false;
  // PLL, enable all accel/gyro axes, DLPF, 1kHz/(1+19)=50Hz, +/-2g, +/-250dps.
  if(!writeReg(0x6B,1)||!writeReg(0x6C,0)||!writeReg(0x1A,3)||!writeReg(0x19,19)||
     !writeReg(0x1B,0)||!writeReg(0x1C,0)||!writeReg(0x1D,3)||!writeReg(0x38,1))return false;
  // MPU wake/PLL/filter settling can expose a zero-valued initial burst.
  // This bounded startup wait is only reached while DISARMED and motor LOW.
  delay(100);
  return true;
}
void updateStability(uint32_t now){
  window[windowHead]={pitch,roll,now};windowHead=(windowHead+1)%110;if(windowCount<110)windowCount++;
  Stats p,r;for(uint16_t i=0;i<windowCount;i++){const Point& q=window[i];
    if(static_cast<uint32_t>(now-q.ms)<=2000){p.add(wrap(q.p-basePitch));r.add(wrap(q.r-baseRoll));}}
  stable=p.n>=10&&p.sd()<=2&&r.sd()<=2;
}
void ack(uint32_t id,bool ok,const char* reason){
  beltLink.printf("{\"v\":1,\"type\":\"ack\",\"bootId\":\"%s\",\"id\":%lu,\"ok\":%s,\"reason\":\"%s\"}\n",
    bootId,static_cast<unsigned long>(id),ok?"true":"false",reason);
}
void command(char* line){
  char boot[18]={0},operation[24]={0},extra[2]={0};unsigned long id=0;
  if(sscanf(line,"%17s %lu %23s %1s",boot,&id,operation,extra)!=3||strcmp(boot,bootId)!=0||id==0)return;
  // STOP is always safe and accepted; old activation/heartbeat commands are not.
  if(strcmp(operation,"stop")==0){verification.running=false;disarm();if(id>lastCommand)lastCommand=id;ack(id,true,"stopped");return;}
  if(id<=lastCommand){ack(id,false,"duplicate_or_old_command");return;}
  lastCommand=id;lastHost=millis();
  if(strcmp(operation,"heartbeat")==0){ack(id,true,"alive");return;}
  if(strcmp(operation,"reset")==0){disarm();calibrated=false;initialized=false;fault[0]=0;
    sensorRecovery=SensorRecovery();sensorIssue[0]=0;haveSample=false;
    if(!sensorSetup()){missingSample("sensor_configuration_failed");strcpy(state,"DISARMED");ack(id,true,"sensor_recovery_pending");return;}
    lastSampleMs=millis();previousUs=0;strcpy(state,"DISARMED");ack(id,true,"reset");return;}
  if(fault[0]){ack(id,false,fault);return;}
  if(sensorRecovery.pending&&strcmp(operation,"heartbeat")!=0){ack(id,false,"sensor_recovering");return;}
  if(strcmp(operation,"verify_adaptive")==0){
    if(strcmp(state,"READY")!=0&&strcmp(state,"DISARMED")!=0){ack(id,false,"stop_before_verification");return;}
    verification.begin();ack(id,true,"verification_started_motor_off");return;}
  if(verification.running){ack(id,false,"verification_in_progress");return;}
  if(strcmp(operation,"mode_demo")==0||strcmp(operation,"mode_production")==0){
    if(strcmp(state,"READY")!=0&&strcmp(state,"DISARMED")!=0){ack(id,false,"stop_before_mode_change");return;}
    demoMode=strcmp(operation,"mode_demo")==0;resetAdaptation();
    pitchThreshold=4+2*pitchStd;rollThreshold=4+2*rollStd;ack(id,true,demoMode?"demo_mode":"production_mode");return;}
  if(strcmp(operation,"test_motor")==0){
    if(strcmp(state,"READY")!=0&&strcmp(state,"DISARMED")!=0){ack(id,false,"stop_before_motor_test");return;}
    motorTestStart=millis();strcpy(state,"TESTING");pwm=255;ledcWrite(MOTOR,pwm);
    ack(id,true,"one_300ms_motor_pulse");return;}
  if(strcmp(operation,"calibrate")==0){
    disarm();calibrated=false;biasX=biasY=biasZ=0;initialized=false;
    calP=Stats();calR=Stats();calX=Stats();calY=Stats();calZ=Stats();
    calibrationStart=millis();calibrationProgress=0;strcpy(state,"CALIBRATING");ack(id,true,"calibrating");return;}
  if(strcmp(operation,"start_posture")==0||strcmp(operation,"start_bench")==0){
    if(!calibrated||strcmp(state,"READY")!=0){ack(id,false,"valid_calibration_required");return;}
    if(static_cast<uint32_t>(millis()-lastSampleMs)>SAMPLE_TIMEOUT_MS){ack(id,false,"sensor_not_fresh");return;}
    strcpy(policy,strcmp(operation,"start_bench")==0?"bench":"posture");resetObservation();
    resetAdaptation();pitchThreshold=4+2*pitchStd;rollThreshold=4+2*rollStd;
    feedbackCount=corrections=0;patternStart=millis();strcpy(state,"MONITORING");ack(id,true,"monitoring");return;}
  ack(id,false,"unknown_operation");
}
void readCommands(){
  char wireless[128];if(beltLink.takeCommand(wireless,sizeof(wireless)))command(wireless);
  static char buffer[256];static uint16_t length=0;static bool overflow=false;
  // Bounded work per loop, even if the host floods serial input.
  for(unsigned int count=0;count<192&&Serial.available();count++){
    char c=Serial.read();if(c=='\r')continue;
    if(c=='\n'){if(!overflow){buffer[length]=0;
      bool stopped=strcmp(state,"MONITORING")!=0&&strcmp(state,"CALIBRATING")!=0&&strcmp(state,"TESTING")!=0;
      if(!beltLink.setup(buffer,stopped&&!beltLink.active())&&!beltLink.active())command(buffer);
    }else if(!beltLink.active())fail("command_line_too_long");length=0;overflow=false;}
    else if(length<sizeof(buffer)-1&&!overflow)buffer[length++]=c;else overflow=true;
  }
}
const char* adaptiveModeName(){return demoMode?"DEMO":"PRODUCTION";}
const char* feedbackModeName(){return adaptiveFeedback.mode()==2?"HIGH_PERSISTENCE":adaptiveFeedback.mode()==1?"PERSISTENT":"NORMAL";}
void adaptiveTelemetry(uint64_t now){
  static uint64_t last=0;if(now-last<1000000)return;last=now;
  char axes[2][640];
  for(int i=0;i<2;i++){const auto& d=adaptive.diagnostics[i];
    snprintf(axes[i],sizeof(axes[i]),"{\"features\":[%.6f,%.6f,%.6f,%.6f,%.6f],\"short\":[%.6f,%.6f,%.6f,%.6f,%.6f],\"long\":[%.6f,%.6f,%.6f,%.6f,%.6f],\"combined\":%.6f,\"evidence\":%.6f,\"sufficient\":%s,\"severe\":%s,\"unstable\":%s,\"deterioration\":%s,\"adjustment\":%.6f}",
      d.features[0],d.features[1],d.features[2],d.features[3],d.features[4],d.shortEma[0],d.shortEma[1],d.shortEma[2],d.shortEma[3],d.shortEma[4],d.longEma[0],d.longEma[1],d.longEma[2],d.longEma[3],d.longEma[4],d.combined,d.evidence,
      d.sufficient?"true":"false",d.severe?"true":"false",d.unstable?"true":"false",d.deterioration?"true":"false",adaptive.adjustment[i]);}
  char line[1700];int n=snprintf(line,sizeof(line),"{\"v\":1,\"type\":\"adaptive\",\"bootId\":\"%s\",\"seq\":%lu,\"tUs\":%llu,\"mode\":\"%s\",\"feedbackMode\":\"%s\",\"reassertMs\":%lu,\"validSamples\":%lu,\"responseCount\":%lu,\"observationMs\":%.3f,\"axes\":[%s,%s]}\n",
    bootId,(unsigned long)seq,(unsigned long long)now,adaptiveModeName(),feedbackModeName(),(unsigned long)adaptiveFeedback.interval(),(unsigned long)adaptive.samples,(unsigned long)adaptive.responses,adaptive.initialized?adaptive.last-adaptive.start:0,axes[0],axes[1]);
  if(n>0&&n<(int)sizeof(line)&&beltLink.availableForWrite()>=n)beltLink.write((const uint8_t*)line,n);
}
void telemetry(uint64_t now){
  const double hz=(acceptedSamples>1&&now>rateStartUs)?static_cast<double>(acceptedSamples-1)*1000000.0/(now-rateStartUs):0;
  // Only emit a complete line when serial TX has room; never block the motor loop
  // behind a stalled consumer. 50Hz JSON needs ~45kB/s; use 921600 baud.
  char line[1400];int length=snprintf(line,sizeof(line),
    "{\"v\":1,\"type\":\"sample\",\"bootId\":\"%s\",\"seq\":%lu,\"tUs\":%llu,"
    "\"who\":%u,\"address\":%u,\"state\":\"%s\",\"policy\":\"%s\",\"fault\":\"%s\","
    "\"pitch\":%.4f,\"roll\":%.4f,\"basePitch\":%.4f,\"baseRoll\":%.4f,"
    "\"pitchStd\":%.4f,\"rollStd\":%.4f,\"pitchDeviation\":%.4f,\"rollDeviation\":%.4f,"
    "\"pitchThreshold\":%.4f,\"rollThreshold\":%.4f,\"stable\":%s,\"observing\":%s,"
    "\"pwm\":%u,\"motorSignalLevel\":%d,\"calibrationProgress\":%.3f,\"calibrationSamples\":%lu,"
    "\"feedbackCount\":%lu,\"corrections\":%lu,\"lastCommand\":%lu,\"rateHz\":%.2f,"
    "\"aG\":[%.5f,%.5f,%.5f],\"gDps\":[%.4f,%.4f,%.4f],"
    "\"axisMapping\":\"lumbar-upright-v2\",\"algorithm\":\"esp32-adaptive-v1\",\"adaptiveMode\":\"%s\",\"feedbackMode\":\"%s\",\"calibrationId\":%lu,\"calibrationDurationMs\":%lu,\"eventDrops\":%lu,\"persistenceMs\":%lu,\"sensorFresh\":%s,\"sampleAgeMs\":%lu,\"lastSampleUs\":%llu,\"readFailures\":%lu,\"recoveries\":%lu,\"sensorIssue\":\"%s\"}\n",
    bootId,static_cast<unsigned long>(seq),static_cast<unsigned long long>(now),who,address,state,policy,fault,
    pitch,roll,basePitch,baseRoll,pitchStd,rollStd,pitchDev,rollDev,pitchThreshold,rollThreshold,
    stable?"true":"false",observing?"true":"false",pwm,gpio_get_level(static_cast<gpio_num_t>(MOTOR)),calibrationProgress,
    static_cast<unsigned long>(calP.n),static_cast<unsigned long>(feedbackCount),static_cast<unsigned long>(corrections),
    static_cast<unsigned long>(lastCommand),hz,ax,ay,az,gx,gy,gz,adaptiveModeName(),feedbackModeName(),(unsigned long)calibrationId,(unsigned long)calibrationDurationMs,(unsigned long)eventDrops,(unsigned long)(outsideStart?millis()-outsideStart:0),
    haveSample&&!sensorRecovery.pending&&!fault[0]?"true":"false",(unsigned long)(millis()-lastSampleMs),(unsigned long long)lastAcceptedUs,(unsigned long)sensorRecovery.failures,(unsigned long)sensorRecovery.recoveries,sensorIssue);
  if(length>0&&length<static_cast<int>(sizeof(line))&&beltLink.availableForWrite()>=length)beltLink.write(reinterpret_cast<uint8_t*>(line),length);
}
void acquire(){
  uint8_t status=0;if(!readBytes(0x3A,&status,1)){missingSample("sensor_status_read_failed");return;}
  if(!(status&1))return;
  uint8_t raw[14];if(!readBytes(0x3B,raw,14)){missingSample("sensor_burst_read_failed");return;}
  // Avoid Arduino's function-like word(...) macro, which silently converts
  // the INDEX instead of calling a local decoder with that name.
  auto readInt16=[&](int i){return static_cast<int16_t>((static_cast<uint16_t>(raw[i])<<8)|raw[i+1]);};
  float nextAx=readInt16(0)/16384.0f,nextAy=readInt16(2)/16384.0f,nextAz=readInt16(4)/16384.0f;
  float norm=sqrtf(nextAx*nextAx+nextAy*nextAy+nextAz*nextAz);
  if(!isfinite(norm)||norm<.1f){missingSample("invalid_gravity_measurement");return;}
  uint64_t now=esp_timer_get_time();uint32_t ms=millis();
  if(haveSample&&static_cast<uint32_t>(ms-lastSampleMs)>100)missingSample("acquisition_time_gap");
  if(sensorRecovery.pending){
    const uint32_t gap=sensorRecovery.accepted(ms);excludedAdaptiveUs+=(uint64_t)gap*1000;
    if(gap>=SensorRecovery::BRIDGE_MS&&strcmp(state,"MONITORING")==0)disarm();
    if(strcmp(state,"CALIBRATING")==0){
      if(gap>=SensorRecovery::BRIDGE_MS){calP=Stats();calR=Stats();calX=Stats();calY=Stats();calZ=Stats();calibrationStart=ms;calibrationProgress=0;}
      else calibrationStart+=gap;
    }
    sensorIssue[0]=0;
  }
  ax=nextAx;ay=nextAy;az=nextAz;
  gx=readInt16(8)/131.0f;gy=readInt16(10)/131.0f;gz=readInt16(12)/131.0f;
  float dt=previousUs?static_cast<float>(now-previousUs)/1000000.0f:0;
  if(previousUs&&(dt<=0||dt>.1f)){fail("acquisition_time_gap");return;}
  previousUs=lastAcceptedUs=now;lastSampleMs=ms;haveSample=true;acceptedSamples++;
  // User-confirmed lumbar mounting: flexion/extension is sensor roll, lateral
  // tilt is sensor pitch. Map before calibration, stability and adaptation so
  // every axis-specific event/threshold agrees with the body labels.
  float ap=lumbar::pitch(atan2f(ay,az)*DEG),ar=lumbar::roll(atan2f(-ax,sqrtf(ay*ay+az*az))*DEG);
  if(!initialized){pitch=ap;roll=ar;initialized=true;}
  else {float pp=pitch+(gx-biasX)*dt,rr=roll+lumbar::rollRate(gy-biasY)*dt;
    pitch=wrap(pp+(1-ALPHA)*wrap(ap-pp));roll=wrap(rr+(1-ALPHA)*wrap(ar-rr));}
  if(!isfinite(pitch)||!isfinite(roll)){fail("nonfinite_orientation");return;}
  if(strcmp(state,"CALIBRATING")==0){
    // Use stationary gravity for the neutral reference while measuring gyro
    // bias. A baseline from the not-yet-bias-corrected filter would shift when
    // bias correction becomes active at the end of calibration.
    if(calP.n==0){basePitch=ap;baseRoll=ar;}
    calP.add(wrap(ap-basePitch));calR.add(wrap(ar-baseRoll));calX.add(gx);calY.add(gy);calZ.add(gz);
    calibrationProgress=fminf(1,static_cast<float>(ms-calibrationStart)/30000);
    if(ms-calibrationStart>=30000){
      pitchStd=calP.sd();rollStd=calR.sd();
      if(calP.n<100||pitchStd>4||rollStd>4){fail("calibration_unstable_or_insufficient");}
      else {basePitch=wrap(basePitch+calP.mean);baseRoll=wrap(baseRoll+calR.mean);
        biasX=calX.mean;biasY=calY.mean;biasZ=calZ.mean;pitch=basePitch;roll=baseRoll;
        pitchThreshold=4+2*pitchStd;rollThreshold=4+2*rollStd;
        calibrated=true;calibrationId++;calibrationDurationMs=ms-calibrationStart;resetAdaptation();
        strcpy(state,"READY");resetObservation();emitEvent("calibration","overall",now,now-(uint64_t)calibrationDurationMs*1000,"neutral",0,0);}
    }
  }
  pitchDev=calibrated?fabsf(wrap(pitch-basePitch)):0;rollDev=calibrated?fabsf(wrap(roll-baseRoll)):0;
  if(strcmp(state,"MONITORING")==0){
    pitchThreshold=4+2*pitchStd+adaptive.adjustment[0];rollThreshold=4+2*rollStd+adaptive.adjustment[1];
    bool outside=pitchDev>pitchThreshold||rollDev>rollThreshold;
    if(strcmp(policy,"bench")==0){
      float tilt=fmaxf(pitchDev,rollDev);int output=tilt>10?static_cast<int>(255*fminf(1,(tilt-10)/35)):0;
      if(output>0&&output<70)output=70;pwm=output;
    }else{
      updateStability(ms);
      adaptive.update(pitchDev,rollDev,pitchThreshold,rollThreshold,stable,adaptiveTime(now));
      if(outside&&stable){if(!outsideStart)outsideStart=ms;
        if(ms-outsideStart>=3000&&!observing){observing=true;patternStart=lastReassert=ms;feedbackCount++;
          feedbackUs=now;feedbackInitial=fmaxf(pitchDev,rollDev);axisResponseSum=0;axisResponseCount=0;
          // Version-2 direction is a label: pitch priority, independent axis state.
          strcpy(feedbackDirection,pitchDev>pitchThreshold?(wrap(pitch-basePitch)>0?"forward":"backward"):(wrap(roll-baseRoll)>0?"right":"left"));
          emitEvent("feedback","overall",now,now,feedbackDirection,feedbackInitial,feedbackInitial);}}
      else outsideStart=0;
      // Both-axis recovery matches current ZIP semantics. Temporary movement
      // does not cancel an already active correction observation.
      if(observing){bool flags[2]={pitchDev>pitchThreshold,rollDev>rollThreshold};
        for(int i=0;i<2;i++){
          if(flags[i]&&!axisStart[i]){axisStart[i]=now;emitEvent("axis_start",i==0?"pitch":"roll",now,now,feedbackDirection,feedbackInitial,fmaxf(pitchDev,rollDev));}
          else if(!flags[i]&&axisStart[i]){double response=(now-axisStart[i])/1e6;axisResponseSum+=response;axisResponseCount++;
            emitEvent("axis_corrected",i==0?"pitch":"roll",now,axisStart[i],feedbackDirection,feedbackInitial,fmaxf(pitchDev,rollDev));axisStart[i]=0;}}
        if(!outside){double response=(now-feedbackUs)/1e6;
          emitEvent("correction","overall",now,feedbackUs,feedbackDirection,feedbackInitial,fmaxf(pitchDev,rollDev));
          observing=false;corrections++;adaptiveFeedback.add(response);
          if(axisResponseCount)adaptive.response(axisResponseSum/axisResponseCount,adaptiveTime(now));feedbackUs=0;}
      }
      uint32_t reassert=adaptiveFeedback.interval();if(observing&&reassert&&ms-lastReassert>=reassert){patternStart=lastReassert=ms;}
      pwm=observing&&static_cast<uint32_t>(ms-patternStart)%300<200?255:0;
    }
    ledcWrite(MOTOR,pwm);
  }else if(strcmp(state,"TESTING")!=0)motorOff();
  seq++;if(!rateStartUs)rateStartUs=now;telemetry(now);adaptiveTelemetry(now);
}
void setup(){
  digitalWrite(MOTOR,LOW);pinMode(MOTOR,OUTPUT);
  // Serial TX buffer must fit a whole telemetry line for nonblocking writes.
  Serial.setTxBufferSize(4096);Serial.begin(921600);
  snprintf(bootId,sizeof(bootId),"%08lx%08lx",static_cast<unsigned long>(esp_random()),static_cast<unsigned long>(esp_random()));
  if(!ledcAttach(MOTOR,200,8)){strcpy(fault,"pwm_setup_failed");strcpy(state,"FAULT");return;}
  // Observe the driven pad without changing its LEDC output routing.
  gpio_input_enable(static_cast<gpio_num_t>(MOTOR));
  motorOff();Wire.begin(SENSOR_SDA,SENSOR_SCL);Wire.setClock(100000);Wire.setTimeOut(20);
  lastHost=lastSampleMs=millis();
  if(!sensorSetup())missingSample("unsupported_sensor_or_configuration");
  beltLink.begin();
}
void loop(){
  bool canPair=strcmp(state,"MONITORING")!=0&&strcmp(state,"CALIBRATING")!=0&&strcmp(state,"TESTING")!=0;
  if(beltLink.tick(canPair)&&!canPair)disarm();
  readCommands();uint32_t now=millis();
  if(verification.tick())beltLink.printf("{\"v\":1,\"type\":\"verification\",\"bootId\":\"%s\",\"passed\":%s,\"checked\":%u,\"failures\":%d,\"maxError\":%.12g}\n",bootId,verification.failures==0?"true":"false",verification.checked,verification.failures,verification.maxError);
  if(strcmp(state,"TESTING")==0&&static_cast<uint32_t>(now-motorTestStart)>=300)disarm();
  if((strcmp(state,"MONITORING")==0||strcmp(state,"CALIBRATING")==0)&&static_cast<uint32_t>(now-lastHost)>LEASE_MS){
    disarm();}
  if(!fault[0]){
    if(!sensorRecovery.pending&&static_cast<uint32_t>(now-lastSampleMs)>SAMPLE_TIMEOUT_MS)missingSample("sensor_sample_timeout");
    if(sensorRecovery.prolonged(now)&&strcmp(state,"MONITORING")==0)disarm();
    if(sensorRecovery.probeDue(now)){
      motorOff();uint8_t oldWho=who,oldAddress=address;
      Wire.end();Wire.begin(SENSOR_SDA,SENSOR_SCL);Wire.setClock(100000);Wire.setTimeOut(20);
      if(!sensorSetup()){who=oldWho;address=oldAddress;}
      else if(haveSample&&(oldWho!=who||oldAddress!=address)){calibrated=false;strcpy(state,"DISARMED");}
    }
    static uint32_t polled=0;uint32_t interval=sensorRecovery.pending?20000:2000;
    if(static_cast<uint32_t>(micros()-polled)>=interval){polled=micros();acquire();}
    if(sensorRecovery.pending){static uint32_t lastMissing=0;if(now-lastMissing>=100){lastMissing=now;telemetry(esp_timer_get_time());}}
  }else{
    motorOff();static uint32_t lastFault=0;if(now-lastFault>=200){lastFault=now;telemetry(esp_timer_get_time());}
  }
  delay(1);
}
