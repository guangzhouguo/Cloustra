import {afterEach,expect,it} from 'vitest';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PhoneDevices,type PlanPhoneTurn} from '../src/server/phone-devices';
import {isAllowedPublicRequest} from '../src/server/public-policy';
import {desktopUpgradeWorkPending} from '../src/shared/desktop-update-work.mjs';

const clean:(()=>void)[]=[];afterEach(()=>{while(clean.length)clean.pop()!();});
const tick=()=>new Promise(resolve=>setTimeout(resolve,0));
function setup(plan:PlanPhoneTurn=async()=>({action:'vibrate',reply:''})){
 const dir=mkdtempSync(join(tmpdir(),'account-phone-')),path=join(dir,'account-phones.sqlite');
 clean.push(()=>rmSync(dir,{recursive:true,force:true}));let now=Date.now();
 const open=()=>new PhoneDevices(path,plan,()=>now);let db=open();clean.push(()=>db.close());
 const auth={accountId:randomUUID(),sessionId:randomUUID()},phone={id:randomUUID(),proof:'ace0'.repeat(16),name:'测试手机'};
 db.enroll(auth,phone);
 return {get db(){return db;},dir,auth,phone,advance:(ms:number)=>{now+=ms;},restart:()=>{db.close();db=open();}};
}
it('binds device commands and receipts to one account, installation and active cloud session',async()=>{
 const {db,auth,phone}=setup(),other={accountId:randomUUID(),sessionId:randomUUID()},id=randomUUID();
 expect(db.list(other.accountId)).toEqual([]);
 expect(()=>db.submit(other.accountId,phone.id,id,'振动')).toThrow();
 expect(()=>db.poll(other,phone.id,phone.proof)).toThrow();
 expect(()=>db.enroll(auth,{...phone,proof:'b'.repeat(64)})).toThrow();
 expect(()=>db.poll({...auth,sessionId:randomUUID()},phone.id,phone.proof)).toThrow();
 db.submit(auth.accountId,phone.id,id,'振动');db.submit(auth.accountId,phone.id,id,'振动');
 expect(()=>db.submit(auth.accountId,phone.id,id,'别的请求')).toThrow();
 await tick();expect(db.poll(auth,phone.id,phone.proof)).toMatchObject({id,action:'vibrate'});
 expect(()=>db.receipt(auth,phone.id,'b'.repeat(64),id,true,'成功')).toThrow();
 db.receipt(auth,phone.id,phone.proof,id,true,'手机已振动');db.receipt(auth,phone.id,phone.proof,id,true,'手机已振动');
 expect(db.view(auth.accountId,phone.id).messages).toMatchObject([{id,state:'done',reply:'手机已振动'}]);
 expect(db.poll(auth,phone.id,phone.proof)).toBeNull();
});
it('retains the same delivery over disconnect and restart, expires old work and cancels on a new login',async()=>{
 const f=setup(),{auth,phone}=f,id=randomUUID();
 f.db.submit(auth.accountId,phone.id,id,'找找手机');
 expect(desktopUpgradeWorkPending(f.dir,0)).toBe(true);
 await tick();expect(desktopUpgradeWorkPending(f.dir,0)).toBe(false);
 f.advance(50000);expect(f.db.list(auth.accountId)[0].online).toBe(false);
 const task=f.db.poll(auth,phone.id,phone.proof);expect(desktopUpgradeWorkPending(f.dir,0)).toBe(false);
 f.restart();expect(f.db.poll(auth,phone.id,phone.proof)).toEqual(task);
 f.advance(3600001);expect(f.db.poll(auth,phone.id,phone.proof)).toBeNull();
 expect(f.db.view(auth.accountId,phone.id).messages[0].state).toBe('failed');
 const next=randomUUID();f.db.submit(auth.accountId,phone.id,next,'振动');await tick();
 const newLogin={...auth,sessionId:randomUUID()};f.db.enroll(newLogin,phone);
 expect(()=>f.db.poll(auth,phone.id,phone.proof)).toThrow();
 expect(f.db.poll(newLogin,phone.id,phone.proof)).toBeNull();
 f.db.pause(newLogin,phone.id,phone.proof);
 expect(()=>f.db.submit(auth.accountId,phone.id,randomUUID(),'查电量')).toThrow();
});
it('shows conversational clarifications without delivering an action and restricts cloud routes',async()=>{
 const {db,auth,phone}=setup(async()=>({action:'reply',reply:'想查电量还是让手机振动？'}));
 db.submit(auth.accountId,phone.id,randomUUID(),'帮一下');await tick();
 expect(db.poll(auth,phone.id,phone.proof)).toBeNull();
 expect(db.view(auth.accountId,phone.id).messages[0].reply).toBe('想查电量还是让手机振动？');
 expect(isAllowedPublicRequest('GET','/api/phone-devices/'+phone.id+'/conversation')).toBe(true);
 expect(isAllowedPublicRequest('POST','/api/phone-devices/'+phone.id+'/poll')).toBe(true);
 expect(isAllowedPublicRequest('POST','/api/phone-devices/'+phone.id+'/anything')).toBe(false);
});
it('uses Android for a missing model from older phones without translating nicknames',()=>{
 const {db,auth,phone}=setup();
 db.enroll(auth,{...phone,name:'Android 手机'});
 expect(db.list(auth.accountId)).toMatchObject([{name:'Android',defaultName:'Android'}]);
 for(const alias of ['工作手机','Android 手机']){
  db.rename(auth.accountId,phone.id,alias);
  expect(db.view(auth.accountId,phone.id).phone.name).toBe(alias);
 }
 expect(db.rename(auth.accountId,phone.id,null).name).toBe('Android');
});
it('keeps a phone nickname across enrollment and restart, and restores the latest model',()=>{
 const f=setup(),{auth,phone}=f,other={accountId:randomUUID(),sessionId:randomUUID()};
 f.db.enroll(other,phone);
 f.db.rename(auth.accountId,phone.id,'旅行手机');
 f.db.enroll(auth,{...phone,name:'新型号'});f.restart();
 expect(f.db.list(auth.accountId)).toMatchObject([{id:phone.id,name:'旅行手机',defaultName:'新型号'}]);
 expect(f.db.view(other.accountId,phone.id).phone.name).toBe(phone.name);
 expect(()=>f.db.rename(randomUUID(),phone.id,'别名')).toThrow();
 f.db.rename(auth.accountId,phone.id,null);
 expect(f.db.view(auth.accountId,phone.id).phone.name).toBe('新型号');
});
