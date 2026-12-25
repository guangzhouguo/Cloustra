import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {expect,it,vi} from 'vitest';
import {ctripOrders,ctripPageControls} from '../src/client/itinerary/ctrip-orders';
import type {ChromeNode} from '../src/shared/chrome-browser';
import {allHistory,countOrders,matchesHistory,orderedTrips} from '../src/shared/trip-history';
import {ItineraryStore,itineraryHandlers} from '../src/server/itinerary';
import {createTripAssistant} from '../src/server/trip-assistant';
import type {RemoteContext} from '../src/server/remote/types';
import {isAllowedPublicRequest} from '../src/server/public-policy';

const local:RemoteContext={accessMode:'local',signal:new AbortController().signal,csrfToken:'fixture',assertAuthorized(){}};
const sample=[
  {order:'TEST001',title:'甲城 - 乙城',period:'出发日期：2027-04-16 09:00 AB1234',status:'已出票'},
  {order:'TEST002',title:'乙城海湾酒店',period:'入住日期：2027-04-16 至 2027-04-18',status:'已确认'},
  {order:'TEST003',title:'乙城车站旅店',period:'入住日期：2027-04-16',status:'已取消'},
  {order:'TEST004',title:'旅行意外险',period:'有效期：2027-04-15 至 2027-04-18',status:'已完成'},
  {order:'TEST005',title:'展馆通票',period:'待定',status:'已确认'},
];
function setup(){
  const db=new DatabaseSync(':memory:'),store=new ItineraryStore(db);
  const state=store.change('local',{requestId:randomUUID(),change:{kind:'import-ctrip',items:ctripOrders(sample).items}});
  return {db,store,state};
}
it('keeps source facts and respects previous choices across imports, other accounts, retries and undo',()=>{
  const {db,store,state}=setup();
  try{
    const entries=state.entries.slice(0,2).map(({id,updatedAt})=>({id,updatedAt}));
    const save={requestId:randomUUID(),change:{kind:'group',title:'乙城行程',entries}};
    expect(()=>store.change('stranger',save)).toThrow('已变化');
    const grouped=store.change('local',save);expect(grouped.groups).toHaveLength(1);
    expect(store.change('local',save)).toEqual(grouped);
    const refs=entries.map(e=>e.id);
    expect(grouped.groups![0].entryIds).toEqual(refs);
    expect(grouped.entries).toEqual(state.entries);
    const cancelled=ctripOrders([{...sample[0],web:true,status:'已取消'}]).items;
    store.change('local',{requestId:randomUUID(),change:{kind:'import-ctrip',items:cancelled}});
    const synced=store.change('local',{requestId:randomUUID(),change:{kind:'import-ctrip',items:ctripOrders(sample).items}});
    expect(synced.entries[0].booking).toMatchObject({webStatus:'已取消',fileStatus:'已出票',status:'已取消'});
    const undone=store.change('local',{requestId:randomUUID(),change:{kind:'ungroup',id:grouped.groups![0].id}});
    expect(undone.groups).toEqual([]);expect(undone.entries).toEqual(synced.entries);
    expect(()=>store.change('local',{...save,requestId:randomUUID()})).toThrow('已变化');
    const keep=store.change('local',{requestId:randomUUID(),change:{kind:'keep-separate',entries:entries.slice(1)}});
    expect(keep.independent).toEqual(refs.slice(1));
    expect(store.list('stranger').groups).toEqual([]);
    expect(store.list('stranger').independent).toEqual([]);
    expect(orderedTrips(state.entries,'desc').at(-1)?.start).toBe('');
    expect(countOrders(state.entries.filter(e=>matchesHistory(e,{...allHistory,category:'住宿',term:'乙城',status:'cancelled'})))).toBe(1);
  }finally{db.close();}
});
it('uses the managed text model with only travel fields, verifies evidence and replays a completed request without invoking again',async()=>{
  const {db,store,state}=setup();
  let answer:unknown={groups:[{title:'乙城',refs:[1,2]}],review:[]};
  const send=vi.fn(async(_url:unknown,init?:RequestInit)=>{
    const body=JSON.parse(String(init?.body));
    expect(body.tools).toBeUndefined();expect(body.messages).toHaveLength(1);
    const payload=JSON.parse(body.messages[0].content);
    if(payload.mode==='organize'){
      expect(payload.records).toHaveLength(2);expect(payload.records[0]).toHaveProperty('ref');
    }else expect(payload.records).toBeUndefined();
    for(const e of state.entries)expect(body.messages[0].content).not.toContain(e.id);
    expect(body.messages[0].content).not.toContain('TEST001');
    return Response.json({stop_reason:'end_turn',content:[{type:'text',text:JSON.stringify(answer)}]});
  });
  const assist=createTripAssistant({defaultModel:()=> 'fixture',beginCopilotTextTurn:async()=>({
    connection:{baseUrl:'https://fixture.example',model:'fixture',apiKey:'test',revision:'fixture'},assertActive:async()=>{},finish:async()=>{},
  })} as Parameters<typeof createTripAssistant>[0],send);
  const call=itineraryHandlers(()=>store,()=>undefined,assist)['itinerary.assist'];
  const input={operation:'itinerary.assist',params:{},query:{},body:{requestId:randomUUID(),mode:'organize',year:'',offset:0}};
  try{
    expect(isAllowedPublicRequest('POST','/api/itinerary/assistant')).toBe(true);
    const first=await call(input,local);
    expect(first).toMatchObject({status:200,body:{suggestions:[{title:'乙城',entries:expect.any(Array)}]}});
    expect(await call(input,local)).toEqual(first);expect(send).toHaveBeenCalledTimes(1);
    expect(store.list('local').lastReview?.proposal.suggestions).toHaveLength(1);
    answer={groups:[{title:'无效',refs:[1,8]}],review:[]};
    await expect(call({...input,body:{...input.body,requestId:randomUUID()}},local)).rejects.toThrow(/本批以外|引用/);
    answer={...allHistory,year:'2027',term:'乙城',category:'住宿'};
    const found=await call({...input,body:{mode:'search',requestId:randomUUID(),today:'2028-01-01',question:'去年乙城的住宿'}},local);
    expect(found).toMatchObject({body:{mode:'search',query:answer}});
    expect(store.list('local').entries).toEqual(state.entries);
  }finally{db.close();}
});
it('keeps a rescheduled website segment and both original sources when an older workbook is imported again',()=>{
  const {db,store,state}=setup();
  const sync=(rows:typeof sample)=>store.change('local',{requestId:randomUUID(),change:{kind:'import-ctrip',items:ctripOrders(rows).items}});
  try{
    const moved={...sample[0],title:'甲城 - 丙城',period:'出发日期：2027-04-20 16:15 AB1001',web:true};
    const changed=sync([moved]).entries[0];
    expect(changed).toMatchObject({id:state.entries[0].id,start:'2027-04-20',booking:{sourcePeriod:sample[0].period,webPeriod:moved.period}});
    expect(sync([sample[0]]).entries[0]).toEqual(changed);
    const archive={...sample[0],period:'出发日期：2027-04-17',status:'已退票'};
    const refund=sync([archive]).entries[0];
    expect(refund).toMatchObject({start:'2027-04-20',title:'甲城 → 丙城',booking:{status:'已退票',sourcePeriod:archive.period,webPeriod:moved.period}});
    expect(sync([moved]).entries[0]).toEqual(refund);
  }finally{db.close();}
});
it('only follows a visible next-page control and the all-years download inside the official dialog',()=>{
  let id=0;
  const node=(tag:string,cls:string,body:string|ChromeNode[]):ChromeNode=>({id:++id,tag,attrs:{class:cls},...(typeof body==='string'?{text:body}:{children:body})});
  const page=node('a','active','1'),next=node('a','btn_next','下一页'),download=node('button','download-button','下载');
  const archive=(year:string)=>node('div','modal-wrapper',[node('span','','下载全部列表 请选择预订年份'),node('span','panel-text',year),download]);
  const outside=node('button','btn_next','下一页');
  expect(ctripPageControls([outside,download,node('div','pagination',[page,next]),archive('全部')])).toMatchObject({page:1,next:next.id,download:download.id});
  expect(ctripPageControls([outside,download,node('div','pagination',[page,node('a','btn_next disabled','下一页')]),archive('2026')])).toMatchObject({next:undefined,download:undefined});
});
