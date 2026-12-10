#pragma once
#include "AdaptiveController.h"
#include "ParityCheckpoints.h"
struct AdaptiveVerification {
  bool running=false,demo=false;int step=0,checkpoint=0,failures=0;double maxError=0;unsigned checked=0;
  belt::Controller controller;
  void begin(){*this=AdaptiveVerification();running=true;}
  bool tick(){
    if(!running)return false;
    step++;double time=step*1000.,dp=step%40<10?1:step%40<20?3.8:step%40<35?6+step%7:1,dr=step%61<20?2:step%61<45?7:1;
    if(step%55==0)controller.response(step%165==0?9:2+step%4,time);
    controller.update(dp,dr,4+controller.adjustment[0],4+controller.adjustment[1],step%67>5,time);
    const auto& check=parityCheckpoints[checkpoint];
    if(check.demo==demo&&check.step==step){
      double values[44];int k=0;
      for(int i=0;i<2;i++){
        const auto& d=controller.diagnostics[i];values[k++]=controller.adjustment[i];values[k++]=d.combined;values[k++]=d.evidence;
        for(int j=0;j<5;j++)values[k++]=d.features[j];
        for(int j=0;j<5;j++){values[k++]=d.shortEma[j];values[k++]=d.longEma[j];}
        values[k++]=d.sufficient;values[k++]=d.severe;values[k++]=d.unstable;values[k++]=d.deterioration;
      }
      for(int i=0;i<44;i++){double error=std::abs(values[i]-check.expected[i]);if(!std::isfinite(error)||error>1e-8)failures++;maxError=std::max(maxError,error);checked++;}
      checkpoint++;
    }
    if(step==1000){if(!demo){demo=true;step=0;controller.reset(true);}else{
      belt::Feedback f;f.add(7);f.add(8);if(f.mode()!=0)failures++;f.add(1);if(f.mode()!=1)failures++;f.add(9);f.add(10);if(f.mode()!=2)failures++;
      running=false;return true;}}
    return false;
  }
};
