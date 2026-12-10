#pragma once
// Direct C++ port of the TypeScript time-aware EMA / equal-weight controller.
// Pure logic: no Arduino dependency, heap allocations, I/O or motor ownership.
#include <cmath>
#include <cstdint>
#include <algorithm>
namespace belt {
inline double clamp(double v){return std::isfinite(v)?std::min(1.,std::max(0.,v)):0.;}
struct Config {
  bool demo=false; double shortTau=120000,longTau=600000,evidenceTau=600000,goodReference=60,minObservation=600000;
  double rate=.25,maxElapsed=60000,activation=.30,maxAdjustment=3,targetScale=3;
  static Config review(){Config c;c.demo=true;c.shortTau=5000;c.longTau=30000;c.evidenceTau=15000;c.goodReference=10;c.minObservation=20000;c.rate=3.5;c.maxElapsed=5000;c.activation=.21;c.maxAdjustment=.55;return c;}
};
struct Ema {
  double value=0,time=0;bool initialized=false;
  double update(double v,double t,double tau){if(!std::isfinite(t))return value;v=clamp(v);
    if(!initialized){initialized=true;value=v;time=t;return value;}if(t<=time)return value;
    double a=1-std::exp(-(t-time)/tau);value=clamp(a*v+(1-a)*value);time=t;return value;}
};
struct Pair {
  Ema shortTerm,longTerm;
  void update(double v,double t,const Config& c){shortTerm.update(v,t,c.shortTau);longTerm.update(v,t,c.longTau);}
  double increasing()const{return clamp((shortTerm.value-longTerm.value)/.25);}
  double declining()const{return clamp((longTerm.value-shortTerm.value)/.25);}
};
struct Features {
  Pair deviation,frequency,good,near; bool inGood=false;double goodStart=0;uint32_t periods=0;
  void update(double d,double threshold,double t,const Config& c){bool out=d>threshold;
    deviation.update(clamp(d/threshold/2),t,c);frequency.update(out?1:0,t,c);
    near.update(d/threshold>=.75&&d/threshold<=1?1:0,t,c);
    if(!out&&!inGood){inGood=true;goodStart=t;}
    if(out&&inGood){good.update(clamp((t-goodStart)/1000/c.goodReference),t,c);periods++;inGood=false;}}
};
struct AxisDiagnostics {
  double features[5]={0},shortEma[5]={0},longEma[5]={0},combined=0,evidence=0;
  bool sufficient=false,severe=false,unstable=true,deterioration=false;
};
struct Controller {
  Config config; Features axes[2];Pair correction;Ema evidence[2];AxisDiagnostics diagnostics[2];
  double adjustment[2]={0},start=0,last=0;bool initialized=false;uint32_t samples=0,responses=0;
  explicit Controller(Config c=Config()):config(c){}
  void reset(bool demo=false){*this=Controller(demo?Config::review():Config());}
  void response(double seconds,double timestamp){if(!std::isfinite(seconds)||seconds<0||!std::isfinite(timestamp))return;correction.update(clamp(seconds/12),timestamp,config);responses++;}
  void update(double dp,double dr,double tp,double tr,bool stable,double timestamp){
    if(!std::isfinite(timestamp)||!std::isfinite(dp)||!std::isfinite(dr)||!std::isfinite(tp)||!std::isfinite(tr)||dp<0||dr<0||tp<=0||tr<=0)return;
    if(initialized&&timestamp<=last)return;double elapsed=initialized?std::min(timestamp-last,config.maxElapsed):0;
    if(!initialized){initialized=true;start=timestamp;}last=timestamp;samples++;
    double ds[2]={dp,dr},ts[2]={tp,tr};
    for(int i=0;i<2;i++){
      Features& f=axes[i];f.update(ds[i],ts[i],timestamp,config);AxisDiagnostics& d=diagnostics[i];
      d.features[0]=f.deviation.increasing();d.features[1]=f.frequency.increasing();d.features[2]=correction.increasing();d.features[3]=f.good.declining();d.features[4]=f.near.increasing();
      Pair* pairs[5]={&f.deviation,&f.frequency,&correction,&f.good,&f.near};d.combined=0;
      for(int j=0;j<5;j++){d.combined+=d.features[j]/5;d.shortEma[j]=pairs[j]->shortTerm.value;d.longEma[j]=pairs[j]->longTerm.value;}
      d.combined=clamp(d.combined);d.evidence=evidence[i].update(d.combined,timestamp,config.evidenceTau);
      d.sufficient=timestamp-start>=config.minObservation&&samples>=100&&responses>=3&&f.periods>=2;
      d.severe=ds[i]>ts[i]*2;d.unstable=!stable;d.deterioration=d.features[0]>=.75&&d.features[1]>=.75;
      if(d.sufficient&&!d.severe&&!d.unstable&&!d.deterioration){
        double target=std::min(config.maxAdjustment,config.targetScale*clamp((d.evidence-config.activation)/(1-config.activation)));
        double step=config.rate*elapsed/60000;
        adjustment[i]=target>adjustment[i]?std::min(config.maxAdjustment,std::min(target,adjustment[i]+step)):std::max(0.,std::max(target,adjustment[i]-step));}
    }
  }
};
struct Feedback {
  double recent[5]={0};unsigned count=0;
  void add(double seconds){if(!std::isfinite(seconds)||seconds<0)return;if(count==5){for(int i=1;i<5;i++)recent[i-1]=recent[i];count--;}recent[count++]=seconds;}
  int mode()const{unsigned slow=0;if(count>=5){for(unsigned i=count-5;i<count;i++)if(recent[i]>6)slow++;if(slow>=4)return 2;}
    slow=0;if(count>=3){for(unsigned i=count-3;i<count;i++)if(recent[i]>6)slow++;if(slow>=2)return 1;}return 0;}
  uint32_t interval()const{return mode()==2?3000:mode()==1?6000:0;}
};
}
