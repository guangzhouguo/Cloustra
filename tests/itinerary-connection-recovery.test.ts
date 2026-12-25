import {expect,it} from 'vitest';
import {connectionRequests,recoverConnections} from '../src/client/itinerary/connection-recovery';
import {comparePlans,describeRoute,prepareRoute} from '../src/client/itinerary/service-plans';
import {blankPlan,newLeg} from '../src/client/itinerary/planning';
import {schedulePlan,tripPlan,type TripPlan} from '../src/shared/trip-plan';
import {type ServiceOffer,type TravelQuery,type TravelResult,type SplitTicket} from '../src/shared/trip-services';

const q:TravelQuery={from:'成都天府国际机场',to:'KIX',mode:'飞机',date:'2099-01-30',people:4,bag:true};
const a:ServiceOffer={date:q.date,number:'XY123',operator:'测试航空',depart:'12:30',arrive:'15:20',days:0,via:'直达',seat:'经济舱',
  from:'TFU T2',to:'PVG T2',fromZone:'Asia/Shanghai',toZone:'Asia/Shanghai',source:'飞猪',price:440,
  url:'https://router.feizhu.com/multi/webview?url=https%3A%2F%2Frouter.feizhu.com%2Fws%2Ftest'};
const b:ServiceOffer={...a,number:'XY456',from:'PVG T2',to:'KIX T1',toZone:'Asia/Tokyo',depart:'19:05',arrive:'22:00',
  source:'TourMind',price:2751.1,url:'https://www.google.com/travel/flights?q=test',taxIncluded:true,bag:'含托运 2 件 23 公斤'};
const flight={...newLeg(q.to),mode:'飞机' as const,bag:true,buffer:90,travel:210};
const p:TripPlan={...blankPlan(q.date),people:q.people,origin:'成都市区',legs:[
  {...newLeg(q.from),mode:'公交',travel:135},flight,{...newLeg('酒店'),mode:'打车',travel:50},
]};
const routes=[describeRoute(p)];
const empty:TravelResult={query:q,offers:[],notices:[],checkedAt:new Date().toISOString()};
const via:TravelResult={...empty,splitTickets:[[a,b]]};
const market={results:[empty]};
const run=(result=via,plan=p)=>{
  const resultSet=recoverConnections([describeRoute(prepareRoute(plan))],market,[result]);
  return comparePlans(resultSet.routes,resultSet.market);
};
it('limits connection lookup to flexible legs with empty direct fare inventory',()=>{
  expect(connectionRequests([...routes,...routes],market,'飞大阪')).toEqual([q]);
  for(const text of ['只要直飞','不要转机','不接受中转','必须经过北京','不经停','保留原路线'])expect(connectionRequests(routes,market,text)).toEqual([]);
  expect(connectionRequests([describeRoute({...p,version:1})],market,'')).toEqual([]);
  expect(connectionRequests(routes,{results:[{...empty,offers:[a]}]},'')).toEqual([]);
  expect(connectionRequests(routes,{results:[{...empty,checkedAt:'2000-01-01T00:00:00Z'}]},'')).toEqual([]);
});
it('preserves two independently priced tickets and check-in time through full plan ranking and save validation',()=>{
  const list=run();
  expect(list).toHaveLength(1);
  const draft=tripPlan.parse(list[0].draft);
  expect(draft.legs.map(l=>l.ticket?.offer.number)).toEqual([undefined,'XY123','XY456',undefined]);
  expect(list[0].option.reason).toContain('分开购票');
  expect(schedulePlan(draft)).toMatchObject({subtotal:12764.4,missing:2,unconfirmed:2,arrival:'2099-01-30T23:30'});
  expect(p.legs).toHaveLength(3);
});
it('rejects expired or mismatched quotes, unreachable departures, stale return dates and conflicting budgets',()=>{
  for(const r of [{...via,checkedAt:'2000-01-01T00:00:00Z'},{...via,query:{...q,people:1}},
    {...via,splitTickets:[[{...a,depart:'10:55'},b] as SplitTicket]}])expect(run(r)).toEqual([]);
  expect(run(via,{...p,deadline:q.date+'T22:00'})).toEqual([]);
  expect(run(via,{...p,budget:12000})).toEqual([]);
});
it('keeps a through quote as one ticket, without giving it the direct quote timestamp',()=>{
  const checkedAt=new Date(Date.now()-60000).toISOString();
  const offer={...b,depart:a.depart,from:a.from,via:'经 PVG 转机',number:a.number+'+'+b.number,price:3000};
  const result=recoverConnections(routes,market,[{...empty,checkedAt,offers:[offer]}]);
  expect(result.routes).toEqual([]);
  expect(comparePlans(routes,result.market)[0].draft.legs[1].ticket).toMatchObject({offer,checkedAt});
  expect(market.results[0].offers).toEqual([]);
});

it('checks a connection when every priced direct flight departs before check-in can finish',()=>{
  const early={...b,number:'XY999',from:a.from,depart:'10:55',arrive:'15:00'};
  const unavailable={results:[{...empty,offers:[early]}]};
  expect(connectionRequests(routes,unavailable,'飞大阪')).toEqual([q]);
  expect(connectionRequests(routes,unavailable,'只要直飞')).toEqual([]);
  expect(connectionRequests(routes,{results:[{...empty,offers:[early,{...early,depart:'12:00'}]}]},'')).toEqual([]);
  const recovered=recoverConnections(routes,unavailable,[via]);
  expect(recovered.routes[0].draft.legs.flatMap(l=>l.ticket?[l.ticket.offer.number]:[])).toEqual(['XY123','XY456']);
});
