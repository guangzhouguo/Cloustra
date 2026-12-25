import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {afterEach,expect,it,vi} from 'vitest';
import {apiPost} from '../src/client/api';
import {TransferEditor} from '../src/client/itinerary/TransferEditor';
import {canShareCheckout,checkoutTransfer} from '../src/client/itinerary/hotel-transfer';
import {blankPlan,newLeg} from '../src/client/itinerary/planning';
import {mappedLeg,transferFor} from '../src/client/itinerary/transfer-plans';
import {fetchTransfers,transferIssue} from '../src/client/itinerary/transfer-queries';
import type {Itinerary} from '../src/shared/itinerary';
import {schedulePlan,tripPlan,type PlanLeg,type TripPlan} from '../src/shared/trip-plan';
import type {TransferIssue,TransferQuery} from '../src/shared/trip-services';

vi.mock('../src/client/api',()=>({apiPost:vi.fn()}));
const post=vi.mocked(apiPost);
afterEach(()=>post.mockReset());
const data={serviceSearch:true,mapSearch:true,archive:'a'.repeat(64),mapProvider:'高德',travelCosts:true,serviceRefresh:true} as Itinerary;
const point='阿勒泰市雪都路示例酒店东门',airport='阿勒泰机场',place='阿勒泰市区酒店';
const checkIn='2099-12-18',checkOut='2099-12-26';
function trip():TripPlan{
  const lodging={city:'阿勒泰',rooms:2,checkIn,checkOut,maxNight:500};
  const hotel={query:{...lodging,people:4},checkedAt:new Date().toISOString(),
    offer:{name:'示例酒店(阿勒泰雪都路店)',source:'TourMind',kind:'exact' as const,
      nightly:200,total:3200,url:'https://www.google.com/travel/hotels'}};
  return {...blankPlan(checkIn),origin:airport,start:'21:15',people:4,legs:[
    {...newLeg(place),mode:'打车',buffer:40,travel:60},
    {...newLeg(place),mode:'住宿',travel:0,until:checkOut+'T12:00',lodging,hotel},
    {...newLeg(airport),mode:'打车',buffer:30,travel:60},
  ]};
}
const show=(plan:TripPlan,i:number,provider?:TransferQuery['provider'])=>renderToStaticMarkup(createElement(TransferEditor,
  {plan,i,provider,disabled:false,reply:{results:[]},edit:()=>{},onEstimate:()=>{}}));

it('只在入住前接驳显示默认未选的离店复用选项，未选酒店下车点或未开启地图时不发起查询',()=>{
  const p=trip();
  expect(show(p,0,'高德')).toMatch(/<input type="checkbox"\/>同时用于离店接驳/u);
  expect(show(p,2,'高德')).not.toContain('同时用于离店接驳');
  expect(show(p,0)).not.toContain('同时用于离店接驳');
  expect(checkoutTransfer(p,0,undefined,'高德')).toBeUndefined();
  expect(checkoutTransfer(p,0,point,'高德')).toBeUndefined();
  p.legs[0].dropoff=point;
  expect(checkoutTransfer(p,0,point,undefined)).toBeUndefined();
  expect(checkoutTransfer(p,0,point+'对面','高德')).toBeUndefined();
  expect(post).not.toHaveBeenCalled();
});

it('四人八晚仅复用选定的酒店门口，入住和离店按各自时间、上车点和下车点重新查价',async()=>{
  const p=trip(),signal=new AbortController().signal;
  p.legs[0].dropoff=point;
  p.legs[2].dropoff=airport+'出发层';
  const first=transferFor(p,0,'高德')!;
  const second={...first,from:point,to:airport+'出发层',date:checkOut,time:'12:30'};
  post.mockResolvedValueOnce({results:[],transfers:[{...first,fare:27,minutes:34,toll:0,detail:'入住接驳'}]})
    .mockResolvedValueOnce({results:[],transfers:[{...second,fare:41,minutes:42,toll:0,detail:'离店接驳'}]});
  const inbound=mappedLeg(p,0,await fetchTransfers(data,[first],signal,true));
  const {next,j,back}=checkoutTransfer(inbound,0,point,'高德')!;
  expect(first).toMatchObject({from:airport,to:point,date:checkIn,time:'21:55'});
  expect(back).toEqual(second);
  expect(inbound.legs[2].pickup).toBeUndefined();
  expect(mappedLeg(next,j,{results:[],transfers:[{...first,fare:27,minutes:34,detail:'入住接驳'}]})).toBe(next);
  const complete=mappedLeg(next,j,await fetchTransfers(data,[back],signal,true));
  expect(post.mock.calls.map(r=>r[1])).toEqual([first,second].map(q=>({archive:data.archive,queries:[],transfers:[q],refresh:true})));
  expect(complete.legs[0]).toMatchObject({dropoff:point,estimate:27,travel:34});
  expect(complete.legs[1]).toBe(inbound.legs[1]);
  expect(complete.legs[2]).toMatchObject({pickup:point,dropoff:airport+'出发层',estimate:41,travel:42});
  expect(schedulePlan(tripPlan.parse(complete))).toMatchObject({missing:0,mapCost:68,subtotal:3268});
});

it('使用新到达时间推算离店时间，保留离店交通偏好，拒绝复用跨供应商坐标与错误日期',()=>{
  const p=trip(),pin='高德坐标(88.135,47.821)';
  Object.assign(p.legs[0],{dropoff:pin,travel:25});
  Object.assign(p.legs[1],{until:'',stay:8*1440});
  p.legs[2].mode='机场巴士';
  expect(checkoutTransfer(p,0,pin,'高德')?.back).toMatchObject({from:pin,time:'22:50',date:checkOut,mode:'机场巴士'});
  expect(checkoutTransfer(p,0,pin,'百度')).toBeUndefined();
  p.legs[1].until='2099-12-25T10:30';
  expect(checkoutTransfer(p,0,pin,'高德')).toBeUndefined();
});

it('仅匹配紧邻同一笔住宿的两段接驳，保护已选上车点、报价、订单和手动费用',()=>{
  const altered=(i:number,change:Partial<PlanLeg>)=>{
    const p=trip();p.legs[0].dropoff=point;
    Object.assign(p.legs[i],change);
    expect(canShareCheckout(p,0)).toBe(false);
    expect(checkoutTransfer(p,0,point,'高德')).toBeUndefined();
  };
  const entry={id:crypto.randomUUID(),updatedAt:new Date().toISOString()};
  altered(0,{to:'阿勒泰火车站'});
  altered(0,{entry});
  altered(1,{entry});altered(1,{hotel:undefined});altered(1,{mode:'步行'});
  for(const change of [{entry},{pickup:'原上车点'},{mode:'步行'},{estimate:40},{at:checkOut+'T11:00'},
    {charges:{scope:'已核对通行费',toll:4}},{quotes:[{seller:'保留报价'}]}] as Partial<PlanLeg>[])altered(2,change);
  const p=trip();
  p.legs.splice(1,0,{...newLeg(place),mode:'步行',travel:5});
  expect(canShareCheckout(p,0)).toBe(false);
  expect(canShareCheckout(p,1)).toBe(false);
});

it('只展示同一酒店同一供应商在离店段返回的候选，不自动选址或查询',()=>{
  const p=trip(),q=transferFor(p,0,'高德')!,out=transferFor(p,2,'高德')!;
  const first:TransferIssue={query:q,endpoint:'to',reason:'下车点需要核实'};
  const reverse:TransferIssue={query:out,endpoint:'from',reason:'上车点需要核实',candidates:[point]};
  const read=(issue:TransferIssue)=>transferIssue({results:[],transferIssues:[first,issue]},q,false,out);
  expect(read(reverse)).toMatchObject({...first,candidates:[point]});
  for(const query of [{...out,provider:'百度' as const},{...out,date:checkIn},{...out,from:'另一家酒店'}])
    expect(read({...reverse,query})?.candidates).toBeUndefined();
  expect(read({...reverse,blocked:true})?.candidates).toBeUndefined();
  expect(first.candidates).toBeUndefined();
  expect(post).not.toHaveBeenCalled();
});

it('normalises common hotel branch variants for map lookup only and preserves the booking name',()=>{
  const p=trip(),offer=p.legs[1].hotel!.offer;
  offer.name='示例酒店（阿勒泰藍灣美食城店）';
  expect(transferFor(p,0,'高德')?.to).toBe('阿勒泰示例酒店(阿勒泰蓝湾美食城店)');
  expect(transferFor(p,2,'高德')?.from).toBe('阿勒泰示例酒店(阿勒泰蓝湾美食城店)');
  expect(offer.name).toBe('示例酒店（阿勒泰藍灣美食城店）');
});
