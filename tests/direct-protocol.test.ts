import { describe, expect, it } from 'vitest';
import { directOperationSchema, directRequestSchema, directCandidateSchema, directOfferSchema, directControlSchema, directStunServerSchema, directCandidatesSchema } from '../src/shared/direct-protocol.js';
const id='ae7bd193-fcf0-4348-a27d-874ce69579df';
describe('direct protocol allowlist',()=>{
  it('normalizes the existing Codex query defaults',()=>{
    expect(directOperationSchema.parse({type:'sessions',query:{limit:'12'}})).toEqual({type:'sessions',query:{limit:12,offset:0}});
    expect(directOperationSchema.parse({type:'history',sessionId:id,query:{}})).toEqual({type:'history',sessionId:id,query:{limit:100}});
    expect(directOperationSchema.parse({type:'deliveries',sessionId:id,query:{requestIds:id}})).toEqual({type:'deliveries',sessionId:id,query:{requestIds:[id]}});
  });
  it('rejects arbitrary proxying, spoofed authority, extra fields and non UUID identifiers',()=>{
    for(const input of [{type:'proxy',url:'/api/settings',method:'POST'}, {type:'bootstrap',accessMode:'local'}, {type:'sessions',query:{url:'/api/settings'}}, {type:'session',sessionId:'foo',query:{}}, {type:'send',sessionId:id,request:{requestId:'foo',text:'hi'}}, {type:'send',sessionId:id,request:{requestId:id,text:' ',attachmentIds:[]}}, {type:'send',sessionId:id,request:{requestId:id,text:'hi',attachmentIds:[id,id]}}])expect(directOperationSchema.safeParse(input).success).toBe(false);
    expect(directRequestSchema.safeParse({version:'direct-session-v1',peerEpoch:'bad',callId:id,operation:{type:'bridge'}}).success).toBe(false);
  });
  it('bounds candidate and SDP bytes, rejects TURN and control payload substitution',()=>{
    expect(directCandidateSchema.safeParse({candidate:'界'.repeat(1000),sdpMid:'0'}).success).toBe(false);
    expect(directOfferSchema.safeParse({type:'offer',sdp:'界'.repeat(30000)}).success).toBe(false);
    for(const value of ['turn:example.org:3478','stun:example.org:3478?transport=tcp','stun:user:pass@example.org','https://example.org','stun:example.org/path'])expect(directStunServerSchema.safeParse(value).success).toBe(false);
    expect(directStunServerSchema.parse('stun:stun.example.org:3478')).toBe('stun:stun.example.org:3478');
    expect(directControlSchema.safeParse({type:'ping',peerEpoch:id,nonce:id,body:{text:'secret'}}).success).toBe(false);
  });
});
it('bounds candidate batches and rejects SDP/candidate and request extension fields',()=>{
 const candidate={candidate:'candidate:1 1 UDP 123 127.0.0.1 1234 typ host',sdpMid:'0'};
 expect(directCandidatesSchema.safeParse(Array.from({length:65},()=>candidate)).success).toBe(false);
 expect(directCandidateSchema.safeParse({...candidate,usernameFragment:'unapproved'}).success).toBe(false);
 expect(directOfferSchema.safeParse({type:'offer',sdp:'fixture',accessMode:'local'}).success).toBe(false);
 expect(directRequestSchema.safeParse({version:'direct-session-v1',peerEpoch:id,callId:'bad',operation:{type:'bridge'}}).success).toBe(false);
});
