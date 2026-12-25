import {describe,it,expect,vi} from 'vitest';
import {publicEncrypt,constants} from 'node:crypto';
import {HostScreenService} from '../src/server/host-screen/service';
import type {HostScreenStatus} from '../src/shared/host-screen';

const locked:HostScreenStatus={state:'locked',user:'fixture',accessibility:true,canLock:false,canUnlock:true,detail:'已锁屏'};
function fixture(){
 let now=1000,state={...locked},inputs:string[]=[],actions:string[]=[];
 const native={inspect:async()=>({...state}),run:async(action:string,password?:string)=>{actions.push(action);if(password)inputs.push(password);state={...state,state:action==='unlock'?'unlocked':action==='lock'?'locked':state.state,...(action==='remember'?{quickUnlockConfigured:true}:{})};return {...state};}};
 const service=new HostScreenService({native,now:()=>now});
 return{service,native,inputs,actions,setState:(value:Partial<HostScreenStatus>)=>{state={...state,...value};},tick:(ms:number)=>now+=ms};
}
async function envelope(f:ReturnType<typeof fixture>,owner='phone-a',password='valid password'){const c=await f.service.challenge(owner);return{challengeId:c.id,ciphertext:publicEncrypt({key:c.publicKey,padding:constants.RSA_PKCS1_OAEP_PADDING,oaepHash:'sha256'},Buffer.from(password)).toString('base64')};}

describe('host-screen one-use credentials',()=>{
 it('decrypts on the host and confirms the actual unlock state, then rejects replay',async()=>{const f=fixture(),body=await envelope(f);const result=await f.service.unlock('phone-a',body,()=>{});expect(result.state).toBe('unlocked');expect(f.inputs).toEqual(['valid password']);await expect(f.service.unlock('phone-a',body,()=>{})).rejects.toThrow();expect(f.inputs).toHaveLength(1);});
 it('does not let another paired device consume a challenge',async()=>{const f=fixture(),body=await envelope(f);await expect(f.service.unlock('phone-b',body,()=>{})).rejects.toThrow();expect(f.inputs).toEqual([]);expect((await f.service.unlock('phone-a',body,()=>{})).state).toBe('unlocked');});
 it('expires challenges and never accepts plaintext credentials',async()=>{const f=fixture(),body=await envelope(f);f.tick(60001);await expect(f.service.unlock('phone-a',body,()=>{})).rejects.toThrow();await expect(f.service.unlock('phone-a',{password:'do not send'},()=>{})).rejects.toThrow();expect(f.inputs).toEqual([]);});
 it('refuses to type into an unlocked or unknown desktop',async()=>{for(const state of ['unlocked','unknown'] as const){const f=fixture(),body=await envelope(f);f.setState({state});await expect(f.service.unlock('phone-a',body,()=>{})).rejects.toThrow();expect(f.inputs).toEqual([]);}});
 it('rechecks authorization after asynchronous status inspection',async()=>{const f=fixture(),body=await envelope(f);let authorized=true;f.native.inspect=async()=>{authorized=false;return {...locked};};await expect(f.service.unlock('phone-a',body,()=>{if(!authorized)throw Error('revoked');})).rejects.toThrow();expect(f.inputs).toEqual([]);});
 it('does not expose native error text or claim a still-locked screen unlocked',async()=>{const f=fixture();f.native.run=async()=>{throw Error('password secret input stdout');};await expect(f.service.unlock('phone-a',await envelope(f),()=>{})).rejects.not.toThrow('secret');f.tick(10000);f.native.run=async()=>({...locked});await expect(f.service.unlock('phone-a',await envelope(f),()=>{})).rejects.toThrow();});
 it('blocks simultaneous actions and repeated login attempts',async()=>{const f=fixture();let finish!:(value:HostScreenStatus)=>void;f.native.run=()=>new Promise(resolve=>{finish=resolve;});const a=await envelope(f),b=await envelope(f,'phone-b');const pending=f.service.unlock('phone-a',a,()=>{});await new Promise(resolve=>setTimeout(resolve,0));await expect(f.service.unlock('phone-b',b,()=>{})).rejects.toThrow();finish({...locked,state:'unlocked'});await pending;f.setState({...locked});await expect(f.service.unlock('phone-a',await envelope(f),()=>{})).rejects.toThrow();expect(f.inputs).toEqual([]);});
 it('reports lock success only when the native state confirms lock',async()=>{const f=fixture();f.setState({state:'unlocked',canLock:true,canUnlock:false});f.native.run=async()=>({ ...locked,state:'unlocked'});await expect(f.service.action('lock',()=>{})).rejects.toThrow();});
});
describe('host-screen saved credentials',()=>{
 it('reveals the login field with a later wake after the first event only wakes the display',async()=>{
  vi.useFakeTimers();
  try{
   const f=fixture();let wakes=0;
   f.native.inspect=async()=>({...locked,canUnlock:wakes>=2,quickUnlockConfigured:true});
   f.native.run=async action=>{f.actions.push(action);if(action==='wake')wakes++;else if(action!=='quick-unlock'||wakes<2)throw Error('secure field is not ready');return {...locked,state:action==='quick-unlock'?'unlocked':'locked',canUnlock:wakes>=2,quickUnlockConfigured:true};};
   const done=f.service.quickUnlock(()=>{}).then(result=>({result}),error=>({error}));
   await vi.runAllTimersAsync();expect(await done).toMatchObject({result:{state:'unlocked'}});
   expect(f.actions).toEqual(['wake','wake','quick-unlock']);expect(f.inputs).toEqual([]);
  }finally{vi.useRealTimers();}
 });
 it('waits for delayed login UI readiness beyond the old six short polls without repeating the password',async()=>{
  vi.useFakeTimers();
  try{
   const f=fixture();let reads=0;
   f.native.inspect=async()=>({...locked,canUnlock:++reads>=8,quickUnlockConfigured:true});
   f.native.run=async action=>{f.actions.push(action);if(action==='quick-unlock'&&reads<8)throw Error('too soon');return {...locked,state:action==='quick-unlock'?'unlocked':'locked',quickUnlockConfigured:true};};
   const done=f.service.quickUnlock(()=>{}).then(result=>({result}),error=>({error}));
   await vi.runAllTimersAsync();expect(await done).toMatchObject({result:{state:'unlocked'}});
   expect(f.actions.filter(action=>action==='quick-unlock')).toHaveLength(1);
  }finally{vi.useRealTimers();}
 });
 it('stops preparation without sending a password when the secure field never appears',async()=>{
  vi.useFakeTimers();
  try{
   const f=fixture();f.setState({quickUnlockConfigured:true,canUnlock:false});
   const done=expect(f.service.quickUnlock(()=>{})).rejects.toThrow('尚未提交密码');
   await vi.runAllTimersAsync();await done;
   expect(f.actions).not.toContain('quick-unlock');expect(f.actions.length).toBeLessThanOrEqual(3);
  }finally{vi.useRealTimers();}
 });
 it('does not submit a password when a slow preparation read consumes the wake budget',async()=>{
  const f=fixture();let reads=0;
  f.native.inspect=async()=>{if(++reads>1)f.tick(10000);return {...locked,canUnlock:reads>1,quickUnlockConfigured:true};};
  f.native.run=async action=>{f.actions.push(action);return {...locked,state:action==='quick-unlock'?'unlocked':'locked',quickUnlockConfigured:true};};
  await expect(f.service.quickUnlock(()=>{})).rejects.toThrow('尚未提交密码');
  expect(f.actions).toEqual(['wake']);
 });
 it.each(['unknown','no-user'] as const)('stops waking when the login session becomes %s',async state=>{
  const f=fixture();let reads=0;
  f.native.inspect=async()=>({...locked,state:++reads===1?'locked':state,canUnlock:false,quickUnlockConfigured:true});
  await expect(f.service.quickUnlock(()=>{})).rejects.toThrow();
  expect(f.actions).toEqual(['wake']);expect(reads).toBe(2);
 });
 it('stops before another wake or password submission when pairing is revoked during the wait',async()=>{
  vi.useFakeTimers();
  try{
   const f=fixture();let authorized=true;f.setState({quickUnlockConfigured:true,canUnlock:false});
   setTimeout(()=>{authorized=false;},100);
   const done=f.service.quickUnlock(()=>{if(!authorized)throw Error('revoked');}).then(result=>({result}),error=>({error}));
   await vi.runAllTimersAsync();expect(await done).toMatchObject({error:{message:'revoked'}});
   expect(f.actions).toEqual(['wake']);
  }finally{vi.useRealTimers();}
 });
 it('recognizes manual unlock during wake preparation without reading the saved password',async()=>{
  const f=fixture();let reads=0;
  f.native.inspect=async()=>({...locked,state:++reads===1?'locked':'unlocked',canUnlock:false,quickUnlockConfigured:true});
  expect((await f.service.quickUnlock(()=>{})).state).toBe('unlocked');expect(f.actions).toEqual(['wake']);
 });
 it('never retries the credential action after an uncertain native unlock result',async()=>{
  const f=fixture();f.setState({quickUnlockConfigured:true});
  f.native.run=async action=>{f.actions.push(action);throw Error('native reply lost');};
  await expect(f.service.quickUnlock(()=>{})).rejects.toThrow('不会自动重试密码');
  expect(f.actions).toEqual(['quick-unlock']);
 });
 it('wakes first and waits for a fresh safe input target before submitting a saved password once',async()=>{
  const f=fixture();let ready=false;f.setState({quickUnlockConfigured:true,canUnlock:false});
  f.native.inspect=async()=>({...locked,canUnlock:ready,quickUnlockConfigured:true});
  f.native.run=async(action:string)=>{f.actions.push(action);if(action==='wake'){ready=true;return {...locked,canUnlock:false,quickUnlockConfigured:true};}if(!ready)throw Error('target not ready');return {...locked,state:'unlocked',quickUnlockConfigured:true};};
  expect((await f.service.quickUnlock(()=>{})).state).toBe('unlocked');expect(f.actions).toEqual(['wake','quick-unlock']);expect(f.inputs).toEqual([]);
 });
 it('reconciles a lagging native report with fresh system state without repeating password input',async()=>{
  const f=fixture();f.setState({quickUnlockConfigured:true});let reads=0;
  f.native.inspect=async()=>({...locked,state:++reads===1?'locked':'unlocked',quickUnlockConfigured:true});
  f.native.run=async(action:string)=>{f.actions.push(action);return {...locked,quickUnlockConfigured:true};};
  expect((await f.service.quickUnlock(()=>{})).state).toBe('unlocked');expect(f.actions).toEqual(['quick-unlock']);expect(reads).toBe(2);
 });
 it('does not report setup success when the native Keychain save was not confirmed',async()=>{
  const f=fixture();f.setState({state:'unlocked'});f.native.run=async()=>({...locked,state:'unlocked',quickUnlockConfigured:false});
  const c=await f.service.challenge('local','remember'),body={challengeId:c.id,ciphertext:publicEncrypt({key:c.publicKey,padding:constants.RSA_PKCS1_OAEP_PADDING,oaepHash:'sha256'},Buffer.from('fixture')).toString('base64')};
  await expect(f.service.remember('local',body,()=>{})).rejects.toThrow();
 });
 it('binds encrypted setup to its purpose and only saves on an unlocked desktop',async()=>{
  const f=fixture(),challenge=await f.service.challenge('local','remember');
  const body={challengeId:challenge.id,ciphertext:publicEncrypt({key:challenge.publicKey,padding:constants.RSA_PKCS1_OAEP_PADDING,oaepHash:'sha256'},Buffer.from('setup fixture')).toString('base64')};
  await expect(f.service.unlock('local',body,()=>{})).rejects.toThrow();expect(f.inputs).toEqual([]);
  f.setState({state:'unlocked',canUnlock:false});await f.service.remember('local',body,()=>{});
  expect(f.actions).toEqual(['remember']);expect(f.inputs).toEqual(['setup fixture']);
  await expect(f.service.remember('local',body,()=>{})).rejects.toThrow();
 });
 it('rejects saving on a locked desktop and never reuses an unlock challenge to save',async()=>{
  const f=fixture();await expect(f.service.remember('phone-a',await envelope(f),()=>{})).rejects.toThrow();
  const c=await f.service.challenge('local','remember'),body={challengeId:c.id,ciphertext:publicEncrypt({key:c.publicKey,padding:constants.RSA_PKCS1_OAEP_PADDING,oaepHash:'sha256'},Buffer.from('fixture')).toString('base64')};
  await expect(f.service.remember('local',body,()=>{})).rejects.toThrow();expect(f.inputs).toEqual([]);
 });
 it('runs one password-free native wake and unlock, confirms completion and shares attempt limits',async()=>{
  const f=fixture();f.setState({quickUnlockConfigured:true,canUnlock:true});
  f.native.run=async(action:string)=>{f.actions.push(action);return {...locked,state:'unlocked',quickUnlockConfigured:true};};
  expect((await f.service.quickUnlock(()=>{})).state).toBe('unlocked');expect(f.actions).toEqual(['quick-unlock']);expect(f.inputs).toEqual([]);
  await expect(f.service.unlock('phone-a',await envelope(f),()=>{})).rejects.toThrow();
 });
 it('refuses missing setup, revoked access and false success for quick unlock',async()=>{
  const f=fixture();await expect(f.service.quickUnlock(()=>{})).rejects.toThrow();expect(f.actions).toEqual([]);
  f.tick(6000);f.setState({quickUnlockConfigured:true,accessibility:false});await expect(f.service.quickUnlock(()=>{})).rejects.toThrow();expect(f.actions).toEqual([]);
  f.tick(6000);f.setState({accessibility:true});f.native.run=async()=>({...locked});await expect(f.service.quickUnlock(()=>{})).rejects.toThrow();
  f.tick(60000);let authorized=true;f.native.inspect=async()=>{authorized=false;return {...locked,quickUnlockConfigured:true};};await expect(f.service.quickUnlock(()=>{if(!authorized)throw Error('revoked');})).rejects.toThrow();
 });
});
