import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {afterEach,expect,it,vi} from 'vitest';
import {ItineraryStore,itineraryHandlers} from '../src/server/itinerary';
import type {TripAssistant} from '../src/server/trip-assistant';
import type {AssistantResult} from '../src/shared/trip-history';
import {isAllowedPublicRequest} from '../src/server/public-policy';
import type {Itinerary} from '../src/shared/itinerary';
import type {RemoteContext} from '../src/server/remote/types';
import {ctripOrders} from '../src/client/itinerary/ctrip-orders';

const databases:DatabaseSync[]=[];
afterEach(()=>{for(const db of databases.splice(0))db.close();vi.useRealTimers();});
function fixture(assist?:TripAssistant){
  const db=new DatabaseSync(':memory:');databases.push(db);
  const store=new ItineraryStore(db),account=randomUUID(),otherAccount=randomUUID(),accountSession=randomUUID(),otherSession=randomUUID();
  const host={registration:'https://cloud.example/computers/'+randomUUID(),accountId:account as string|undefined};
  const handlers=itineraryHandlers(()=>store,id=>id===accountSession?account:id===otherSession?otherAccount:undefined,assist,()=>host);
  const call=async<T=Itinerary>(session:string,operation='itinerary.list',body?:unknown)=>{
    const context:RemoteContext={accessMode:session==='local'?'local':'public',principal:{computerId:'test',sessionId:session,origin:'https://cloud.example',preview:false},csrfToken:'fixture',signal:new AbortController().signal,assertAuthorized(){}};
    const result=await handlers[operation]({operation,params:{},query:{},body},context);
    return (result as {body:T}).body;
  };
  const save=(owner:string,title:string)=>store.change(owner,{requestId:randomUUID(),change:{kind:'save',sourceId:'rail12306',fields:{title,start:'2026-01-02',time:'',end:'',location:''}}});
  return {db,store,save,call,host,account,otherAccount,accountSession,otherSession};
}

it('binds past local imports only to the verified host owner, including after reconnect and ownership change',async()=>{
  const {store,call,save,host,account,otherAccount,accountSession,otherSession}=fixture();
  const original=save('local','本机历史');
  expect((await call(otherSession)).entries).toHaveLength(0);
  expect((await call(accountSession)).entries).toEqual(original.entries);
  expect((await call('local')).archive).toBe((await call(accountSession)).archive);
  host.accountId=undefined;expect((await call('local')).entries).toEqual(original.entries);
  host.accountId=otherAccount;expect((await call('local')).entries).toHaveLength(0);
  expect((await call(otherSession)).entries).toHaveLength(0);
  expect(store.list('account:'+account).entries).toEqual(original.entries);
  host.accountId=account;expect((await call('local')).entries).toEqual(original.entries);
});

it('combines two existing archives once, deduplicating imports and preserving confirmed groups, entry IDs and receipts',async()=>{
  const {store,call,save,account,accountSession}=fixture();
  const batch=ctripOrders([{order:'TEST001',title:'甲城 - 乙城',period:'出发日期：2026-01-03 08:00 - 10:00 AB1234',status:'已完成'}]);
  const imp={requestId:randomUUID(),change:{kind:'import-ctrip',items:batch.items}};
  store.change('local',imp);
  const original=save('local','本机住宿');
  store.change('local',{requestId:randomUUID(),change:{kind:'group',title:'一月出行',entries:original.entries.map(({id,updatedAt})=>({id,updatedAt}))}});
  const target=store.change('account:'+account,{...imp,requestId:randomUUID()});
  save('account:'+account,'手机记录');
  const merged=await call(accountSession);
  expect(merged.entries).toHaveLength(3);
  expect(merged.groups?.[0].entryIds.sort()).toEqual([original.entries[1].id,target.entries[0].id].sort());
  expect((await call('local','itinerary.change',imp)).revision).toBe(merged.revision);
  expect((await call(accountSession)).entries).toEqual(merged.entries);
});

it('preserves private paired records and requires single-use local authorization for read-only host history',async()=>{
  const {store,call,save,host,account,otherAccount,otherSession}=fixture(),phone=randomUUID(),otherPhone=randomUUID();
  save('local','本机历史');save('pair:'+phone,'手机自己的记录');
  expect(isAllowedPublicRequest('POST','/api/itinerary/device')).toBe(true);
  expect((await call(phone)).entries.map(e=>e.title)).toEqual(['手机自己的记录']);
  await expect(call(phone,'itinerary.device',{action:'issue',requestId:randomUUID()})).rejects.toThrow('主机');
  await expect(call('paired-room:test')).rejects.toThrow();
  const req={action:'issue',requestId:randomUUID()};
  const {code}=await call<{code:string}>('local','itinerary.device',req);
  expect((await call<{code:string}>('local','itinerary.device',req)).code).toBe(code);
  await expect(call(otherSession,'itinerary.device',{action:'view',code})).rejects.toThrow('配对');
  await call(phone,'itinerary.device',{action:'view',code});
  await call(phone,'itinerary.device',{action:'view',code});
  const shared=await call(phone);
  expect(shared.access).toBe('shared');expect(shared.entries.map(e=>e.title)).toEqual(['本机历史']);
  await expect(call(otherPhone,'itinerary.device',{action:'view',code})).rejects.toThrow('查看码');
  await expect(call(phone,'itinerary.change',{requestId:randomUUID(),change:{kind:'remove',id:shared.entries[0].id}})).rejects.toThrow('仅可查看');
  await expect(call(phone,'itinerary.assist',{})).rejects.toThrow('仅可查看');
  await call(phone,'itinerary.device',{action:'disconnect'});
  expect((await call(phone)).entries.map(e=>e.title)).toEqual(['手机自己的记录']);
  const next=await call<{code:string}>('local','itinerary.device',{action:'issue',requestId:randomUUID()});
  await call(phone,'itinerary.device',{action:'view',code:next.code});
  await call('local','itinerary.device',{action:'revoke'});expect((await call(phone)).access).toBe('device');
  const fresh=await call<{code:string}>('local','itinerary.device',{action:'issue',requestId:randomUUID()});
  await call(phone,'itinerary.device',{action:'view',code:fresh.code});
  host.accountId=otherAccount;expect((await call(phone)).access).toBe('device');expect(store.list('account:'+otherAccount).entries).toHaveLength(0);
  host.accountId=account;expect((await call(phone)).access).toBe('device');
});

it('rejects expired codes and limits guessing across paired devices',async()=>{
  const {call}=fixture(),phone=randomUUID(),issue=()=>call<{code:string}>('local','itinerary.device',{action:'issue',requestId:randomUUID()});
  vi.useFakeTimers();const first=await issue();
  const incorrect=first.code==='00000000'?'11111111':'00000000';
  for(let i=0;i<6;i++)await expect(call(randomUUID(),'itinerary.device',{action:'view',code:incorrect})).rejects.toThrow();
  await expect(call(phone,'itinerary.device',{action:'view',code:first.code})).rejects.toThrow();
  const second=await issue();vi.setSystemTime(Date.now()+600001);
  await expect(call(phone,'itinerary.device',{action:'view',code:second.code})).rejects.toThrow();
});

it('finishes an ongoing local review before moving its result into the verified account',async()=>{
  let finish!:(value:AssistantResult)=>void;
  const answer=new Promise<AssistantResult>(resolve=>{finish=resolve;});
  const {call,save,host,account,accountSession}=fixture(()=>answer);
  host.accountId=undefined;
  const entry=save('local','历史订单').entries[0];
  const work=call<AssistantResult>('local','itinerary.assist',{mode:'organize',requestId:randomUUID(),year:'2026',offset:0});
  host.accountId=account;
  expect((await call(accountSession)).entries).toHaveLength(0);
  const result:AssistantResult={mode:'organize',suggestions:[],reviewIds:[entry.id],scanned:1,total:1,offset:0};
  finish(result);
  expect(await work).toEqual(result);
  const archived=await call(accountSession);
  expect(archived.entries).toEqual([entry]);expect(archived.lastReview?.proposal).toEqual(result);
});
