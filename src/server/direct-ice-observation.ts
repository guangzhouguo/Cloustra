import {z} from 'zod';

const count=z.number().int().min(0).max(1000000);
export const iceObservationSchema=z.object({
 activePeers:z.number().int().min(0).max(64),
 counters:z.object({checksSent:count,knownPeerChecksSent:count,requestsReceived:count,responsesSent:count,peerResponsesReceived:count,serverResponsesReceived:count,verificationFailures:count,sendFailures:count}).strict(),
}).strict();
export type IceObservation=z.infer<typeof iceObservationSchema>;
const empty=():IceObservation['counters']=>({checksSent:0,knownPeerChecksSent:0,requestsReceived:0,responsesSent:0,peerResponsesReceived:0,serverResponsesReceived:0,verificationFailures:0,sendFailures:0});

/** Aggregate native-worker counters, not per-peer attribution. Native text is never retained. */
export class DirectIceObservation {
 private until=0;private seen=0;private counters=empty();
 constructor(private now:()=>number=Date.now){}
 enable(until:number){
  const now=this.now();
  if(!Number.isSafeInteger(until)||until<=now||until-now>7200000)return;
  if(!this.active){this.counters=empty();this.seen=0;}
  this.until=until;
 }
 get active(){return this.now()<this.until&&this.seen<20000;}
 get revision(){return this.seen;}
 observe(message:string,isPeerEndpoint:(endpoint:string)=>boolean=()=>false){
  if(!this.active||typeof message!=='string')return;
  this.seen++;
  if(message.length>131072)return;
  const add=(key:keyof IceObservation['counters'])=>{this.counters[key]=Math.min(1000000,this.counters[key]+1);};
  // Includes server-discovery requests; this counter alone does not prove peer-directed delivery.
  const sent=message.match(/STUN entry \d+: Sending request to (.+?) \(/);
  if(sent){add('checksSent');try{if(isPeerEndpoint(sent[1]))add('knownPeerChecksSent');}catch{}}
  if(message.includes('Received STUN Binding request'))add('requestsReceived');
  if(message.includes('Sending STUN Binding response'))add('responsesSent');
  if(message.includes('Received STUN Binding success response from peer'))add('peerResponsesReceived');
  if(message.includes('Received STUN Binding success response from server'))add('serverResponsesReceived');
  if(/STUN message verification failed|STUN integrity check failed|ufrag check failed/.test(message))add('verificationFailures');
  if(/STUN message send failed|STUN binding failed: Network unreachable/.test(message))add('sendFailures');
 }
 snapshot(){return this.now()<this.until?{...this.counters}:undefined;}
}
