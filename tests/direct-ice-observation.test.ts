import {expect,it} from 'vitest';
import {DirectIceObservation} from '../src/server/direct-ice-observation.js';

it('counts handshake directions without retaining native text and expires independently',()=>{
 let now=1000;const observation=new DirectIceObservation(()=>now);
 observation.observe('Received STUN Binding request');
 expect(observation.snapshot()).toBeUndefined();
 observation.enable(3000);
 for(const line of [
  'STUN entry 2: Sending request to 203.0.113.4:12345 (request)',
  'Received STUN Binding request: private-credential',
  'Sending STUN Binding response to 203.0.113.4:12345',
  'Received STUN Binding success response from peer',
  'Received STUN Binding success response from server',
  'STUN integrity check failed: secret',
 ])observation.observe(line,endpoint=>endpoint==='203.0.113.4:12345');
 expect(observation.snapshot()).toEqual({checksSent:1,knownPeerChecksSent:1,requestsReceived:1,responsesSent:1,peerResponsesReceived:1,serverResponsesReceived:1,verificationFailures:1,sendFailures:0});
 expect(JSON.stringify(observation.snapshot())).not.toMatch(/203\.0\.113|12345|private|secret/);
 now=3000;expect(observation.snapshot()).toBeUndefined();
 observation.enable(5000);expect(observation.snapshot()?.checksSent).toBe(0);
});

it('rejects invalid observation windows and ignores oversized log messages',()=>{
 const observation=new DirectIceObservation(()=>1000);
 for(const until of [NaN,Infinity,999,1000,1000+7200001]){observation.enable(until);expect(observation.snapshot()).toBeUndefined();}
 observation.enable(2000);observation.observe('Received STUN Binding request'+'x'.repeat(131072));
 expect(observation.snapshot()?.requestsReceived).toBe(0);
});

it('retains a final bounded snapshot when the native log limit is reached before sampling',()=>{
 const observation=new DirectIceObservation(()=>1000);observation.enable(2000);
 for(let i=0;i<20010;i++)observation.observe('Received STUN Binding request');
 expect(observation.active).toBe(false);
 expect(observation.snapshot()?.requestsReceived).toBe(20000);
});
