import {expect,it} from 'vitest';
import {invitationCode} from '../src/client/meetings/conference-client';

it('recovers only the local conference number across HTTPS entry ports of the same gateway',()=>{
  const desktop='https://gateway.example',phone='https://gateway.example:8445';
  const path='/social/conferences/001234567';
  for(const [invite,receiver] of [[desktop,phone],[phone,desktop],[phone,'https://gateway.example:8446']]){
    expect(invitationCode(invite+path,receiver)).toBe('001234567');
  }
  for(const invite of ['https://other.example','https://gateway.example.external.test:8445','http://gateway.example','https://guest@gateway.example:8445']){
    expect(invitationCode(invite+path,desktop)).toBeNull();
  }
  expect(invitationCode('http://localhost:1234'+path,'http://localhost:4321')).toBeNull();
  expect(invitationCode(phone+'/account/?conference=001234567',desktop)).toBeNull();
});
