import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {afterEach,expect,it,vi} from 'vitest';
import {ItineraryStore,itineraryHandlers} from '../src/server/itinerary';
import type {RemoteContext} from '../src/server/remote/types';
import {createTripAssistant} from '../src/server/trip-assistant';
import type {AstraPlan} from '../src/server/travel/astra-planner';
import type {Itinerary} from '../src/shared/itinerary';
import {assistantRequest} from '../src/shared/trip-history';

const day='2028-01-30';
const route={origin:'成都天府国际机场',date:day,start:'08:00',deadline:'',people:4,budget:null,
  legs:[{to:'大阪关西国际机场',mode:'飞机',travel:260,stay:0,buffer:120,at:'',bag:true}]};
const option={...route,title:'天府飞关西',reason:'预留托运时间'};
const databases:DatabaseSync[]=[];
afterEach(()=>{for(const db of databases.splice(0))db.close();});

function host(astra?:AstraPlan){
  const db=new DatabaseSync(':memory:');databases.push(db);
  const store=new ItineraryStore(db),owner=randomUUID(),other=randomUUID(),phone=randomUUID();
  const identity={registration:'https://host.example/computers/'+randomUUID(),accountId:owner};
  const defaultModel=vi.fn(()=>{throw Error('unexpected provider');});
  const assist=createTripAssistant({defaultModel,beginCopilotTextTurn:vi.fn()},fetch,astra);
  const calls=itineraryHandlers(()=>store,s=>s===owner||s===other?s:undefined,assist,()=>({...identity}));
  async function call<T=Itinerary>(sessionId:string,operation='itinerary.list',body?:unknown){
    const context:RemoteContext={accessMode:sessionId==='local'?'local':'public',signal:new AbortController().signal,
      csrfToken:'fixture',assertAuthorized(){},principal:{computerId:'test',sessionId,origin:'https://host.example',preview:false}};
    const response=await calls[operation]({operation,query:{},params:{},body},context);
    return (response as {body:T}).body;
  }
  const ask=(session:string,body:object)=>call<unknown>(session,'itinerary.assist',body);
  const input=async(session='local')=>({mode:'plan',planner:'astra-low',requestId:randomUUID(),
    archive:(await call(session)).archive!,today:'2027-12-22',question:'四人飞关西，需托运。'});
  return {call,input,ask,identity,owner,other,phone,defaultModel};
}

it('uses only the selected planner, strips private fields, validates routes and deduplicates by request',async()=>{
  const astra=vi.fn<AstraPlan>().mockResolvedValue(JSON.stringify({options:[option]}));
  const h=host(astra);
  const body={...await h.input(),preferences:{priority:'舒适优先'},
    question:'去大阪 13800001111 https://example.org/private',base:{...route,origin:'成都 123456789',
      legs:[{...route.legs[0],to:'大阪 user@example.org',detail:'订单备注'}]}};
  const answer=await h.ask('local',body);
  expect(answer).toEqual({mode:'plan',options:[option]});
  expect(await h.ask(h.owner,body)).toEqual(answer);
  expect(astra).toHaveBeenCalledTimes(1);
  const [instructions,text]=astra.mock.calls[0];
  expect(instructions).toContain('交通方式 mode');
  expect(JSON.parse(text)).toMatchObject({mode:'plan',today:body.today,preferences:body.preferences,base:{people:4,legs:[{bag:true}]}});
  expect(text).not.toMatch(/13800001111|example|123456789|订单备注|requestId|archive|planner/);
  await expect(h.ask('local',{...body,planner:undefined})).rejects.toMatchObject({status:409});
  astra.mockResolvedValueOnce(JSON.stringify({options:[{...option,price:12}]}));
  await expect(h.ask('local',await h.input())).rejects.toMatchObject({status:422});
  astra.mockRejectedValueOnce(Object.assign(Error('不可用'),{status:503}));
  await expect(h.ask('local',await h.input())).rejects.toMatchObject({status:503});
  expect(h.defaultModel).not.toHaveBeenCalled();
});

it('exposes the planner only to the local host and owner and rechecks ownership before cached and in-flight replies',async()=>{
  const astra=vi.fn<AstraPlan>().mockResolvedValue(JSON.stringify({options:[option]}));
  const h=host(astra);
  for(const id of ['local',h.owner])expect((await h.call(id)).astraLowPlanning).toBe(true);
  for(const id of [h.other,h.phone]){
    expect((await h.call(id)).astraLowPlanning).toBeUndefined();
    await expect(h.ask(id,await h.input(id))).rejects.toMatchObject({status:403});
  }
  await expect(h.ask(h.owner,{...await h.input(),archive:'0'.repeat(64)})).rejects.toMatchObject({status:409});
  expect(astra).not.toHaveBeenCalled();
  const body=await h.input(h.owner);
  await h.ask(h.owner,body);
  astra.mockImplementationOnce(async(_instructions,_text,_signal,guard)=>{
    guard();h.identity.accountId=h.other;
    return JSON.stringify({options:[option]});
  });
  await expect(h.ask(h.owner,await h.input(h.owner))).rejects.toMatchObject({status:403});
  await expect(h.ask(h.owner,body)).rejects.toMatchObject({status:403});
  expect(astra).toHaveBeenCalledTimes(2);
  expect(h.defaultModel).not.toHaveBeenCalled();
});

it('rejects legacy or arbitrary model controls, unsupported hosts and non-planning uses',async()=>{
  const h=host(),body=await h.input();
  expect((await h.call('local')).astraLowPlanning).toBeUndefined();
  await expect(h.ask('local',body)).rejects.toMatchObject({status:503});
  for(const patch of [{planner:'astra'},{model:'gpt-6.3-astra'},{effort:'max'},{base:{...route,quotes:[]}}])
    expect(assistantRequest.safeParse({...body,...patch}).success).toBe(false);
  const {archive, ...search}=body;
  expect(assistantRequest.safeParse({...search,mode:'search'}).success).toBe(false);
  expect(assistantRequest.safeParse({requestId:body.requestId,mode:'organize',year:'',offset:0,planner:'astra-low'}).success).toBe(false);
  expect(h.defaultModel).not.toHaveBeenCalled();
});
