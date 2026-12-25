import {expect,it} from 'vitest';
import {blankPlan,newLeg} from '../src/client/itinerary/planning';
import {choiceStrengths,comparePlans,describeRoute,fitStart,queriesFor,type Choice,type Draft} from '../src/client/itinerary/service-plans';
import {hotelQueries} from '../src/client/itinerary/stays';
import {schedulePlan,tripPlan,type PlanLeg,type TripPlan} from '../src/shared/trip-plan';
import type {TravelQuery,TravelResponse,ServiceOffer} from '../src/shared/trip-services';

// Simulated one-way fares are per passenger. All options leave the same
// origin at the same time with four adults and no unchecked fees.
const date='2099-01-02',back='2099-01-10',people=4,checkedAt=new Date().toISOString();
type Fare=[number:string,depart:string,arrive:string,price:number|null];
function group(query:TravelQuery,...fares:Fare[]){
  const offers:ServiceOffer[]=fares.map(([number,depart,arrive,price])=>({
    source:'同程旅行',operator:'示例航空',url:'https://m.ly.com/',number,depart,arrive,price,
    date:query.date,from:query.from,to:query.to,seat:'经济舱',days:0,taxIncluded:true,
  }));
  return {query,offers,checkedAt,notices:[]};
}
const taxi=(to:string):PlanLeg=>({...newLeg(to),mode:'打车',travel:45});
const flight=(to:string,buffer:number):PlanLeg=>({...newLeg(to),mode:'飞机',travel:150,buffer});
const strategies=(choice:Choice&{strategies?:string[]})=>choice.strategies??[];
const numbers=(choice:Choice)=>choice.draft.legs.flatMap(l=>l.ticket?[l.ticket.offer.number]:[]);
function verify(choices:Choice[]){
  const labels=choices.flatMap(strategies);
  expect(new Set(labels).size).toBe(labels.length);
  for(const c of choices){
    expect(c.draft.people).toBe(people);
    expect(tripPlan.safeParse(c.draft).success).toBe(true);
  }
}

it('地图无报价时，两组往返航班仍可搭配不同酒店，形成三套可核对的行程',()=>{
  const lodging={city:'阿勒泰',checkIn:date,checkOut:back,rooms:2,maxNight:500};
  const hotel='阿勒泰市区酒店';
  const p:TripPlan={...blankPlan(date),origin:'武汉站',start:'06:00',people,legs:[
    taxi('WUH'),flight('URC',90),flight('AAT',120),taxi(hotel),
    {...newLeg(hotel),mode:'住宿',travel:0,until:back+'T06:00',lodging},
    taxi('AAT'),flight('URC',90),flight('WUH',120),taxi('武汉站'),
  ]};
  const routes=[describeRoute(p)];
  const [a,b,c,d]=queriesFor(routes,false).queries;
  expect([a.date,b.date,c.date,d.date]).toEqual([date,date,back,back]);
  const results=[group(a,['AB101','08:30','13:00',670],['AB102','09:00','13:40',610]),
    group(b,['AB103','16:00','17:20',310]),group(c,['AB104','10:00','11:20',290]),group(d,['AB105','14:00','18:20',630])];
  const offers=['甲酒店','乙酒店','丙酒店'].map((name,i)=>({
    name,nightly:280+i*30,total:(280+i*30)*16,source:'Trip.com',url:'https://hk.trip.com/hotels/'+i,kind:'exact' as const,taxIncluded:true,
  }));
  const hotels=[{query:hotelQueries(routes)[0],offers,notices:[],checkedAt}];
  const candidates=comparePlans(routes,{results,hotels},'综合推荐',{candidates:true});
  expect(candidates.length).toBeGreaterThanOrEqual(3);
  const choices=comparePlans(routes,{results,hotels});
  expect(choices).toHaveLength(3);
  verify(choices);
  const names=choices.map(c=>c.draft.legs[4].hotel!.offer.name);
  expect(new Set(names).size).toBeGreaterThan(1);
  expect(new Set(choices.map((v,i)=>numbers(v).join('/')+names[i])).size).toBe(3);
  for(const choice of choices){
    const {legs}=choice.draft;
    expect(numbers(choice)).toHaveLength(4);
    const tickets=legs.reduce((sum,l)=>sum+(l.ticket?.offer.price??0),0)*people;
    expect(schedulePlan(choice.draft)).toMatchObject({missing:4,subtotal:tickets+legs[4].hotel!.offer.nightly*16,warnings:[]});
  }
});

// A common unpriced ride cannot make any of the competing air fares cheaper.
// Each connection allows at least two hours at the same airport.
function route(via?:string):Draft{
  const legs=[taxi('WUH'),...(via?[flight(via,90),flight('URC',120)]:[flight('URC',90)])];
  return describeRoute({...blankPlan(date),origin:'武汉站',start:'07:00',people,legs},via??'直达');
}
const routes=[route('LHW'),route('CKG'),route('XIY'),route()];
const fares:Record<string,Fare>={
  'WUH-LHW':['AB201','09:35','11:30',380],'LHW-URC':['AB202','13:30','16:50',450],
  'WUH-CKG':['AB301','09:40','11:15',290],'CKG-URC':['AB302','14:30','18:45',430],
  'WUH-XIY':['AB401','09:30','11:00',480],'XIY-URC':['AB402','13:00','16:10',580],
  'WUH-URC':['AB501','12:40','17:00',1300],
};
function market(overrides:Record<string,Fare>={}):TravelResponse{
  const results=queriesFor(routes,false,18).queries.map(q=>{
    const key=q.from+'-'+q.to;
    return group(q,overrides[key]??fares[key]);
  });
  return {results};
}

it('同一首段接驳待核时，综合推荐保留用时最短、四人已知费用最低与少换乘三种选择',()=>{
  const choices=comparePlans(routes,market());
  verify(choices);
  expect(choices).toHaveLength(3);
  expect(choices.flatMap(strategies).sort()).toEqual(['时间优先','价格优先','舒适优先'].sort());
  const tagged=(tag:string)=>choices.find(c=>strategies(c).includes(tag))!;
  expect(numbers(tagged('时间优先'))).toEqual(['AB401','AB402']);
  expect(numbers(tagged('价格优先'))).toEqual(['AB301','AB302']);
  expect(numbers(tagged('舒适优先'))).toEqual(['AB501']);
  expect(schedulePlan(tagged('时间优先').draft).transitMinutes).toBe(550);
  expect(schedulePlan(tagged('价格优先').draft).subtotal).toBe(2880);
  expect(schedulePlan(tagged('舒适优先').draft).changes).toBe(1);
  for(const choice of choices){
    const t=schedulePlan(choice.draft);
    expect(t.rows.filter(r=>r.cost===null).map(r=>r.from)).toEqual(['武汉站']);
    expect(t.warnings).toEqual([]);
  }
  expect(choiceStrengths(choices).flat()).not.toContain('参考总价最低');
});

it('同一班次组合既最快又最便宜时合并两项倾向，不重复展示，也不把落选项改称最优',()=>{
  const reply=market({'WUH-XIY':['AB401','09:30','11:00',260],'XIY-URC':['AB402','13:00','16:10',390]});
  const choices=comparePlans(routes,reply);
  verify(choices);
  const winners=choices.filter(c=>numbers(c).join('/')==='AB401/AB402');
  expect(winners).toHaveLength(1);
  expect(strategies(winners[0])).toEqual(expect.arrayContaining(['时间优先','价格优先']));
  expect(schedulePlan(winners[0].draft)).toMatchObject({subtotal:2600,transitMinutes:550});
  expect(choices.length).toBeGreaterThan(1);
  const alone=comparePlans([routes[2]],reply);
  expect(alone).toHaveLength(1);
  expect(strategies(alone[0])).toEqual([]);
});

it('全部航班都赶不上最晚到达时间时，不把冲突票段当作价格或时间优势',()=>{
  const late=routes.map(r=>describeRoute({...r.draft,deadline:date+'T16:00'},r.option.title));
  const choices=comparePlans(late,market());
  verify(choices);
  for(const c of choices)expect(schedulePlan(c.draft).left).toBeLessThan(0);
  expect(choices.flatMap(strategies)).toEqual([]);
});

it('只有时刻、全程缺价时不产生价格优先，且不会挤掉另一条已核价方案',()=>{
  const reply=market();
  const timetable={results:reply.results.map(r=>({...r,offers:r.offers.map(o=>({...o,price:null}))}))};
  const unknown=comparePlans(routes,timetable);
  expect(unknown.length).toBeGreaterThan(1);
  verify(unknown);
  for(const c of unknown)expect(schedulePlan(c.draft).missing).toBe(c.draft.legs.length);
  expect(unknown.flatMap(strategies)).not.toContain('价格优先');
  const partial=market({'WUH-URC':['AB501','12:40','17:00',null]});
  const mixed=comparePlans([routes[1],routes[3]],partial,'费用优先');
  verify(mixed);
  expect(numbers(mixed[0])).toEqual(['AB301','AB302']);
  expect(mixed.filter(c=>schedulePlan(c.draft).subtotal===0).flatMap(strategies)).not.toContain('价格优先');
});

it('the first unmatched pickup does not suppress an equally complete, comparable pair of fares',()=>{
  const railPickup:Draft={...routes[0],draft:{...routes[0].draft,legs:[
    {...routes[0].draft.legs[0],mode:'地铁'},...routes[0].draft.legs.slice(1),
  ]}};
  for(const seeds of [[railPickup,...routes.slice(1)],[...routes.slice(1),railPickup]]){
    const choices=comparePlans(seeds,market());
    const cheapest=choices.find(c=>strategies(c).includes('价格优先'));
    expect(cheapest&&numbers(cheapest)).toEqual(['AB301','AB302']);
  }
});

it('compares overnight travel against a longer daylight connection with leeway for check-in',()=>{
  const choice=route('LHW');
  const [a,b]=queriesFor([choice],false).queries;
  const results=[group(a,['AB101','09:35','11:30',360],['AB102','10:40','12:50',290]),
    group(b,['AB103','15:00','19:20',620],['AB104','21:10','00:35',300])];
  results[1].offers[1].days=1;
  const choices=comparePlans([choice],{results});
  const winner=(tag:string)=>numbers(choices.find(c=>strategies(c).includes(tag))!);
  expect(winner('价格优先')).toEqual(['AB102','AB104']);
  expect(winner('舒适优先')).toEqual(['AB101','AB103']);
});

it('only shifts a flexible, unsaved feeder to reduce idle time and keeps all boarding buffers',()=>{
  const offer=market(),fixed=comparePlans([routes[3]],offer)[0].draft;
  expect(fixed.start).toBe('07:00');
  const flex=comparePlans([{...routes[3],flexibleStart:true}],offer)[0].draft;
  expect(flex.start).toBe('09:55');
  expect(schedulePlan(flex).rows[1].margin).toBe(30);
  expect(fitStart({...fixed,version:1}).start).toBe('07:00');
  expect(fitStart({...fixed,legs:[{...fixed.legs[0],at:date+'T07:00'},fixed.legs[1]]}).start).toBe('07:00');
});
