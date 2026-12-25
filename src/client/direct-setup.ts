import {DIRECT_SETUP_LIMITS} from '../shared/direct-lifecycle';

type Phase='capabilities'|'signaling'|'channels'|'proof';
const phases:Phase[]=['capabilities','signaling','channels','proof'];
const labels:Record<Phase,string>={capabilities:'能力检查',signaling:'信令交换',channels:'通道建立',proof:'业务验证'};

/** Monotonic phase deadlines, bounded by an independent start-to-ready ceiling. */
export class DirectSetupDeadline {
 private overall:ReturnType<typeof setTimeout>;
 private stage?:ReturnType<typeof setTimeout>;
 private phase=-1;
 private ended=false;
 constructor(private fail:(error:Error)=>void){
  this.overall=setTimeout(()=>fail(Error('直连建立超过总时限，请重试或切换云端。')),DIRECT_SETUP_LIMITS.overall);
  this.enter('capabilities');
 }
 enter(phase:Phase){
  const index=phases.indexOf(phase);
  if(this.ended||index<=this.phase)return;
  this.phase=index;
  clearTimeout(this.stage);
  this.stage=setTimeout(()=>this.fail(Error(`直连${labels[phase]}超时，请重试或切换云端。`)),DIRECT_SETUP_LIMITS[phase]);
 }
 close(){this.ended=true;clearTimeout(this.overall);clearTimeout(this.stage);}
}

/** Event wakeups share one request with the compatible remote-candidate polling path. */
export class DirectCandidatePump {
 private enabled=false;
 private closed=false;
 private active=false;
 private pending=false;
 private timer?:ReturnType<typeof setTimeout>;
 constructor(private exchange:()=>Promise<boolean>,private fail:()=>void){}
 start(){if(this.closed)return;this.enabled=true;this.wake();}
 wake(){
  if(this.closed||!this.enabled)return;
  clearTimeout(this.timer);this.timer=undefined;
  if(this.active){this.pending=true;return;}
  void this.run();
 }
 private async run(){
  if(this.closed)return;
  this.active=true;this.pending=false;
  try{
   const again=await this.exchange();
   if(this.closed)return;
   this.active=false;
   if(this.pending)this.wake();
   else if(again)this.timer=setTimeout(()=>this.wake(),250);
  }catch{
   this.active=false;
   if(!this.closed)this.fail();
  }
 }
 close(){this.closed=true;clearTimeout(this.timer);this.timer=undefined;this.pending=false;}
}
