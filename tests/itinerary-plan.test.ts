import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {afterEach,expect,it,vi} from 'vitest';
import {ctripOrders} from '../src/client/itinerary/ctrip-orders';
import {blankPlan,carryQuotes,fromOrder,newLeg,suggestPlan} from '../src/client/itinerary/planning';
import {ItineraryStore,itineraryHandlers} from '../src/server/itinerary';
import type {RemoteContext} from '../src/server/remote/types';
import {createTripAssistant,type TripAssistant} from '../src/server/trip-assistant';
import type {Itinerary} from '../src/shared/itinerary';
import {planContext,schedulePlan,tripPlan,type TripPlan} from '../src/shared/trip-plan';
import {quoteLifetime,type TripQuote} from '../src/shared/trip-quotes';

const date='2028-02-28';
const quote=():TripQuote=>({
  id:randomUUID(),seller:'测试商家',product:'经济舱',policy:'不可退',people:1,checked:true,
  base:400,extra:10,baggage:90,at:new Date().toISOString(),
});
function route():TripPlan{
  return {...blankPlan(date),origin:'甲城',legs:[
    {...newLeg('乙城'),travel:40,buffer:15,stay:45,estimate:20.1},
    {...newLeg('丙城'),travel:70,buffer:15,mode:'飞机',estimate:20.2},
  ]};
}
const order={order:'TEST001',title:'甲城 - 乙城',period:'出发日期：2028-02-28 23:45 至 2028-02-29 00:25 AB1234',status:'已出票'};
const importOrder=(status=order.status)=>({kind:'import-ctrip',items:ctripOrders([{...order,status}]).items});
const save=(archive:string,plan:TripPlan)=>({kind:'save-plan',archive,plan});
const databases:DatabaseSync[]=[];
afterEach(()=>{
  for(const db of databases.splice(0))db.close();
  vi.useRealTimers();
});
async function fixture(assist?:TripAssistant){
  const db=new DatabaseSync(':memory:');databases.push(db);
  const host={registration:'https://cloud.example/computers/'+randomUUID(),accountId:undefined as string|undefined};
  const store=new ItineraryStore(db),account=randomUUID(),session=randomUUID();
  const handlers=itineraryHandlers(()=>store,id=>id===session?account:undefined,assist,()=>host);
  async function call<T=Itinerary>(sessionId:string,operation='itinerary.list',body?:unknown){
    const context:RemoteContext={accessMode:sessionId==='local'?'local':'public',signal:new AbortController().signal,
      csrfToken:'fixture',assertAuthorized(){},principal:{computerId:'fixture',sessionId,origin:'https://cloud.example',preview:false}};
    const result=await handlers[operation]({operation,query:{},params:{},body},context);
    return (result as {body:T}).body;
  }
  const archive=(await call('local')).archive!;
  const change=(value:unknown,requestId=randomUUID())=>call('local','itinerary.change',{requestId,change:value});
  return {db,host,account,session,call,archive,change};
}

it('counts buffers and stays across leap day, flags missed transfers, late arrival and overspend',()=>{
  const plan={...route(),start:'23:30',deadline:'2028-02-29T02:00',budget:40};
  plan.legs[1].at='2028-02-29T01:15';
  const result=schedulePlan(plan);
  expect(result.rows[0]).toMatchObject({from:'甲城',depart:'2028-02-28T23:45',arrive:'2028-02-29T00:25',leave:'2028-02-29T01:10'});
  expect(result.rows[1]).toMatchObject({from:'乙城',depart:'2028-02-29T01:15',margin:-10});
  expect(result).toMatchObject({arrival:'2028-02-29T02:25',left:-25,subtotal:40.3,missing:0,unknown:false});
  expect(result.warnings).toEqual(['第 2 段衔接少 10 分钟','预计迟到 25 分钟','已知费用超预算 ¥0.3']);
  plan.legs[0].travel=null;
  expect(schedulePlan(plan)).toMatchObject({unknown:true,arrival:result.arrival,rows:[{arrive:''},{margin:null}]});
  plan.legs[1].at='';
  expect(schedulePlan(plan)).toMatchObject({unknown:true,arrival:'',left:null});
});

it('recalculates baggage and uses estimates when quotes expire, without replacing confirmed costs',()=>{
  vi.useFakeTimers({toFake:['Date']});
  const plan=route(),leg=plan.legs[1];
  leg.quotes=[quote()];
  expect(schedulePlan(plan).subtotal).toBe(430.1);
  leg.bag=true;
  expect(schedulePlan(plan).subtotal).toBe(520.1);
  leg.entry={id:randomUUID(),updatedAt:new Date().toISOString()};
  expect(schedulePlan(plan).subtotal).toBe(40.3);
  delete leg.entry;
  vi.setSystemTime(Date.now()+quoteLifetime);
  expect(schedulePlan(plan).subtotal).toBe(40.3);
  leg.estimate=null;
  expect(schedulePlan(plan)).toMatchObject({missing:1,subtotal:20.1});
});

it('invalidates quotes when the party, date, route or downstream departure changes',()=>{
  const plan=route();
  for(const leg of plan.legs)leg.quotes=[quote()];
  const retained=(next:TripPlan)=>carryQuotes(next,plan).legs.map(l=>l.quotes.length);
  expect(retained({...plan,budget:600})).toEqual([1,1]);
  expect(retained({...plan,people:2})).toEqual([0,0]);
  expect(retained({...plan,date:'2028-02-29'})).toEqual([0,0]);
  expect(retained({...plan,origin:'丁城'})).toEqual([0,1]);
  const [first,last]=plan.legs;
  expect(retained({...plan,legs:[{...first,to:'丁城'},last]})).toEqual([0,0]);
  expect(retained({...plan,legs:[{...first,stay:60},last]})).toEqual([1,0]);
  for(const mode of ['住宿','门票'] as const){
    const original={...plan,legs:[{...first,mode}]};
    const edited={...plan,legs:[{...first,mode,stay:1440}]};
    expect(carryQuotes(edited,original).legs[0].quotes).toEqual([]);
  }
});

it('persists one version per request, rejects stale edits and deletes, and isolates archives and shared devices',async()=>{
  const {db,archive,call,change,session}=await fixture();
  const plan=route(),requestId=randomUUID();
  plan.legs[1].quotes=[quote()];
  const created=await change(save(archive,plan),requestId);
  expect(created.plans).toEqual([{...plan,version:1}]);
  expect(await change(save(archive,plan),requestId)).toEqual(created);
  expect(new ItineraryStore(db).list('local').plans).toEqual(created.plans);
  const saved=created.plans![0];
  await expect(change(save(archive,{...saved,people:2}))).rejects.toThrow('人数');
  const revised=await change(save(archive,{...saved,budget:500}));
  expect(revised.plans).toEqual([{...saved,budget:500,version:2}]);
  const remove={kind:'delete-plan',archive,id:plan.id,version:1};
  await expect(change(remove)).rejects.toThrow('其他设备');
  await expect(change(save(archive,saved))).rejects.toThrow('其他设备');
  expect((await call(session)).plans).toEqual([]);
  await expect(call(session,'itinerary.change',{requestId:randomUUID(),change:save(archive,plan)})).rejects.toThrow('档案');
  const phone=randomUUID();
  const {code}=await call<{code:string}>('local','itinerary.device',{action:'issue',requestId:randomUUID()});
  await call(phone,'itinerary.device',{action:'view',code});
  const shared=await call(phone);
  expect(shared.access).toBe('shared');expect(shared.plans).toBeUndefined();
  await expect(call(phone,'itinerary.change',{requestId:randomUUID(),change:remove})).rejects.toThrow('仅可查看');
  await expect(call(phone,'itinerary.assist',{mode:'plan'})).rejects.toThrow('仅可查看');
  expect(await call('local')).toEqual(revised);
  expect((await change({...remove,version:2})).plans).toEqual([]);
  await expect(change(save(archive,saved))).rejects.toThrow('其他设备');
});

it('locks linked orders through edits and model suggestions and requires review after cancellation',async()=>{
  const {archive,change}=await fixture();
  const entry=(await change(importOrder())).entries[0];
  const draft=fromOrder(entry),saved=(await change(save(archive,draft))).plans![0],leg=saved.legs[0];
  expect(leg).toMatchObject({mode:'飞机',at:'2028-02-28T23:45',travel:40,entry:{id:entry.id}});
  expect(tripPlan.safeParse({...saved,legs:[leg,leg]}).success).toBe(false);
  const option={...planContext(saved)!,title:'增加停留',reason:''};
  option.legs[0]={...option.legs[0],travel:10,at:'',stay:30};
  expect(suggestPlan(saved,option)?.legs[0]).toEqual({...leg,stay:30});
  expect(suggestPlan(saved,{...option,origin:'丙城'})).toBeUndefined();
  expect(suggestPlan(saved,{...option,people:2})).toBeUndefined();
  expect(suggestPlan(saved,{...option,legs:[...option.legs,{...option.legs[0],to:'甲城'},...option.legs]})).toBeUndefined();
  for(const patch of [{origin:'丙城'},{people:2},{legs:[{...leg,mode:'高铁'}]}])
    await expect(change(save(archive,{...saved,...patch} as TripPlan))).rejects.toThrow('锁定');
  for(const patch of [{at:''},{travel:20}])
    await expect(change(save(archive,{...saved,legs:[{...leg,...patch}]}))).rejects.toThrow('时间');
  const cancelled=(await change(importOrder('已取消'))).entries[0];
  await expect(change(save(archive,saved))).rejects.toThrow('已变动');
  await expect(change(save(archive,fromOrder(cancelled)))).rejects.toThrow();
  const unlinked=await change(save(archive,{...saved,legs:[{...leg,entry:undefined}]}));
  expect(unlinked.plans![0].legs[0].entry).toBeUndefined();
  expect(unlinked.entries).toEqual([cancelled]);
});

it('remaps a linked order on first account binding without replacing a plan with the same ID',async()=>{
  const {archive,change,host,session,call,account}=await fixture();
  const draft=fromOrder((await change(importOrder())).entries[0]);
  await change(save(archive,draft));
  const remote=await call(session,'itinerary.change',{requestId:randomUUID(),change:importOrder()});
  const remotePlan={...route(),id:draft.id};
  await call(session,'itinerary.change',{requestId:randomUUID(),change:save(remote.archive!,remotePlan)});
  host.accountId=account;
  const merged=await call('local');
  expect(merged.entries).toEqual(remote.entries);
  expect(merged.plans).toHaveLength(2);
  expect(merged.plans).toContainEqual({...remotePlan,version:1});
  expect(merged.plans!.find(p=>p.id!==draft.id)?.legs[0].entry?.id).toBe(remote.entries[0].id);
  expect((await call(session)).plans).toEqual(merged.plans);
  await expect(change(save(archive,route()))).rejects.toThrow('档案');
});

it('sends only sanitized planning fields to the managed model, caches drafts and rejects fabricated quote data',async()=>{
  const option={...planContext(route())!,title:'经乙城',reason:'当地停留 45 分钟'};
  let answer:unknown={options:[option]};
  const send=vi.fn(async(_url:unknown,_init?:RequestInit)=>
    Response.json({stop_reason:'end_turn',content:[{type:'text',text:JSON.stringify(answer)}]}));
  const assist=createTripAssistant({defaultModel:()=> 'fixture',beginCopilotTextTurn:async()=>({
    connection:{baseUrl:'https://fixture.example',model:'fixture',apiKey:'test',revision:'fixture'},assertActive:async()=>{},finish:async()=>{},
  })} as Parameters<typeof createTripAssistant>[0],send);
  const {call,archive,change}=await fixture(assist);
  const plan=fromOrder((await change(importOrder())).entries[0]);
  plan.legs[0].quotes=[quote()];plan.legs[0].estimate=123.45;
  const before=await change(save(archive,plan));
  const base=planContext({...plan,origin:'甲城 13800001111',legs:[{...plan.legs[0],to:'乙城 contact@example.org'}]})!;
  const preferences={priority:'少换乘',excluded:['打车'],inbound:{preferred:['地铁']}};
  const input={requestId:randomUUID(),archive,mode:'plan',today:date,base,preferences,question:'去丙城 https://example.org/private 123456789012'};
  const ask=(body:unknown)=>call<unknown>('local','itinerary.assist',body);
  await expect(ask({...input,archive:'f'.repeat(64)})).rejects.toThrow('档案');
  await expect(ask({...input,base:plan})).rejects.toThrow();
  await expect(ask({...input,planner:'astra'})).rejects.toThrow();
  await expect(ask({...input,preferences:{only:['飞机'],excluded:['飞机']}})).rejects.toThrow();
  await expect(ask({...input,preferences:{provider:'secret'}})).rejects.toThrow();
  expect(send).not.toHaveBeenCalled();
  const response=await ask(input);
  expect(response).toEqual({mode:'plan',options:[option]});
  expect(await ask(input)).toEqual(response);
  expect(send).toHaveBeenCalledTimes(1);
  const body=JSON.parse(String(send.mock.calls[0][1]?.body));
  expect(body.tools).toBeUndefined();expect(body.messages).toHaveLength(1);
  const payload=JSON.parse(body.messages[0].content);
  expect(payload).toEqual({mode:'plan',today:date,preferences,question:'去丙城 〔已省略〕 〔已省略〕',
    base:{...base,origin:'甲城 〔已省略〕',legs:[{...base.legs[0],to:'乙城 〔已省略〕'}]}});
  for(const secret of [archive,plan.id,plan.legs[0].entry!.id,'测试商家','123.45','AB1234','example.org','13800001111'])
    expect(JSON.stringify(body)).not.toContain(secret);
  answer={options:[{...option,legs:[{...option.legs[0],quotes:[quote()]}]}]};
  await expect(ask({...input,requestId:randomUUID()})).rejects.toThrow('格式');
  answer={options:[],question:'哪一天出发？'};
  expect(await ask({...input,requestId:randomUUID(),base:undefined})).toEqual({mode:'plan',options:[],question:'哪一天出发？'});
  expect(await call('local')).toEqual(before);
});

it('protects required waypoints and keeps manual estimates only for unchanged sections',()=>{
  const plan=route();
  const draft={...planContext(plan)!,title:'改晚出发',reason:''};
  expect(suggestPlan(plan,draft)?.legs[0].estimate).toBe(20.1);
  expect(suggestPlan(plan,{...draft,start:'09:00'})?.legs[0].estimate).toBeNull();
  const direct={...draft,legs:draft.legs.slice(1)};
  expect(suggestPlan(plan,direct)).toBeUndefined();
  plan.legs[0].optional=true;
  expect(suggestPlan(plan,direct)?.legs.map(l=>l.to)).toEqual(['丙城']);
});
