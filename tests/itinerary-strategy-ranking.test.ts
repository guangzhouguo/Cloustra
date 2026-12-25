import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {StrategyCards} from '../src/client/itinerary/StrategyCards';
import {expect,it} from 'vitest';
import {blankPlan,newLeg} from '../src/client/itinerary/planning';
import {airAlternatives,roundIntent} from '../src/client/itinerary/round-trip';
import {comparePlans,describeRoute,queriesFor,rerank,type Choice,type Draft} from '../src/client/itinerary/service-plans';
import {hotelQueries} from '../src/client/itinerary/stays';
import {airportMatch} from '../src/shared/trip-airports';
import {setCharge} from '../src/shared/trip-charges';
import {schedulePlan,tripPlan,type PlanLeg,type TripPlan} from '../src/shared/trip-plan';
import type {ServiceOffer,TravelQuery,TravelResponse} from '../src/shared/trip-services';

const date='2099-03-09',checkedAt=new Date().toISOString();
const base={...blankPlan(date),origin:'WUH',start:'07:00'};
const flight=(to:string,buffer=60):PlanLeg=>({...newLeg(to),mode:'飞机',travel:120,buffer});
const route=(hub?:string)=>describeRoute({...base,legs:hub?[flight(hub),flight('AAT',120)]:[flight('AAT')]},hub??'直达');
type Fare=[number:string,depart:string,arrive:string,price:number,detail?:Partial<ServiceOffer>];
function fares(q:TravelQuery,values:Fare[]){
  return {query:q,checkedAt,notices:[],offers:values.map(([number,depart,arrive,price,detail]):ServiceOffer=>({
    number,depart,arrive,price,days:0,source:'同程旅行',url:'https://m.ly.com/',seat:'经济舱',operator:'测试',
    date:q.date,from:q.from,to:q.to,taxIncluded:true,...detail,
  }))};
}
function market(routes:Draft[],data:Record<string,Fare[]>):TravelResponse{
  return {results:queriesFor(routes,false,18).queries.map(q=>fares(q,data[q.from+'/'+q.to]??[]))};
}
const tagged=(list:Choice[],tag:string)=>list.find(c=>c.strategies?.some(s=>s===tag));
const numbers=(c:Choice|undefined)=>c?.draft.legs.flatMap(l=>l.ticket?[l.ticket.offer.number]:[]);
const direct:Fare=['AB100','08:00','12:00',500];
const routes=[route(),route('URC'),route('XIY')];
const via:Record<string,Fare[]>={
  'WUH/URC':[['AB201','08:00','10:00',200]],'URC/AAT':[['AB202','12:30','13:30',200]],
  'WUH/XIY':[['AB301','08:00','09:30',230]],'XIY/AAT':[['AB302','12:00','13:00',220]],
};

it('keeps a third genuinely different routing ahead of near-identical departure times',()=>{
  const data={...via,'WUH/AAT':[direct,['AB101','08:10','12:10',500],['AB102','08:20','12:15',500]] as Fare[]};
  for(const seeds of [routes,[...routes].reverse()]){
    const picks=comparePlans(seeds,market(seeds,data));
    expect(picks.map(c=>c.option.title).sort()).toEqual(['URC','XIY','直达']);
    expect(numbers(tagged(picks,'价格优先'))).toEqual(['AB201','AB202']);
    expect(numbers(tagged(picks,'时间优先'))).toEqual(['AB100']);
    expect(tagged(picks,'时间优先')).toBe(tagged(picks,'舒适优先'));
  }
});

it('does not fill the third slot with a much longer and more expensive connection',()=>{
  const reply=market(routes,{...via,'WUH/AAT':[direct],'XIY/AAT':[['AB302','18:30','21:00',700]]});
  expect(comparePlans(routes,reply,'综合推荐',{candidates:true})).toHaveLength(3);
  expect(comparePlans(routes,reply).map(c=>c.option.title).sort()).toEqual(['URC','直达']);
});

it('merges a shared minimum instead of splitting tied times to manufacture more winners',()=>{
  const reply=market(routes,{...via,'WUH/AAT':[['AB101','08:15','12:00',380],['AB102','08:00','12:00',340]]});
  const picks=comparePlans(routes,reply);
  const both=tagged(picks,'价格优先');
  expect(numbers(both)).toEqual(['AB102']);
  expect(both?.strategies?.sort()).toEqual(['价格优先','时间优先','舒适优先'].sort());
  expect(picks.filter(p=>p.strategies?.length)).toHaveLength(1);
});

it('prefers the first comparable total over a smaller fare missing tax, then counts a verified zero',()=>{
  const one=[route()];
  const reply=market(one,{'WUH/AAT':[['AB101','08:00','12:00',350,{taxIncluded:false}],
    ['AB102','08:30','12:30',400],['AB103','09:00','13:00',450]]});
  const picks=comparePlans(one,reply,'费用优先');
  expect(numbers(picks[0])).toEqual(['AB102']);
  expect(tagged(picks,'价格优先')).toBe(picks[0]);
  const updated=picks.map(c=>numbers(c)?.[0]==='AB101'?{...c,draft:setCharge(c.draft,0,'tax',0)}:c);
  expect(numbers(rerank(updated,'费用优先')[0])).toEqual(['AB101']);
});

it('does not compare one unresolved airline fee on a direct flight with one on a two-flight itinerary',()=>{
  const seeds=routes.slice(0,2);
  const reply=market(seeds,{...via,'WUH/AAT':[['AB101','08:00','12:00',450,{taxIncluded:false}]],
    'WUH/URC':[['AB201','08:00','10:00',200,{taxIncluded:false}]]});
  const picks=comparePlans(seeds,reply);
  expect(picks.map(c=>schedulePlan(c.draft).unconfirmed)).toEqual([1,1]);
  expect(tagged(picks,'价格优先')).toBeUndefined();
});

it('retains a different hotel when several departures use one route and leaves branch-specific taxi gaps incomparable',()=>{
  const lodging={city:'阿勒泰',checkIn:date,checkOut:'2099-03-12',rooms:1,maxNight:500};
  const stop='阿勒泰市区酒店';
  const plan:TripPlan={...base,legs:[flight('AAT'),{...newLeg(stop),mode:'打车',travel:30},
    {...newLeg(stop),mode:'住宿',travel:0,lodging}]};
  const seeds=[describeRoute(plan)];
  const offers=['甲酒店','乙酒店'].map((name,i)=>({name,nightly:280+10*i,total:840+30*i,
    kind:'exact' as const,taxIncluded:true,source:'Trip.com',url:'https://hk.trip.com/hotels/'}));
  const hotels=[{query:hotelQueries(seeds)[0],offers,notices:[],checkedAt}];
  const reply={...market(seeds,{'WUH/AAT':[direct,['AB101','08:05','12:05',500],['AB102','08:10','12:10',500]]}),hotels};
  const picks=comparePlans(seeds,reply);
  expect(new Set(picks.map(c=>c.draft.legs[2].hotel?.offer.name))).toEqual(new Set(['甲酒店','乙酒店']));
  expect(tagged(picks,'价格优先')).toBeUndefined();
});

it('combines the available airports in each direction without expanding the flight query set',()=>{
  const empty=blankPlan('2099-02-01');
  const input='3月9日从上海到东京，2人，3月12日回，住宿每晚预算500元';
  const seeds=airAlternatives(empty,roundIntent(input,empty.date,empty)!);
  expect(seeds.length).toBeLessThanOrEqual(16);
  const {queries}=queriesFor(seeds,false,32);
  expect(queries).toHaveLength(8);
  const results=queries.map(q=>{
    const key=airportMatch(q.from)?.airport+'/'+airportMatch(q.to)?.airport;
    return fares(q,key==='PVG/HND'?[['AB01','10:00','14:00',800]]:key==='NRT/SHA'?[['AB02','13:00','16:00',700]]:[]);
  });
  const picked=comparePlans(seeds,{results})[0];
  expect(numbers(picked)).toEqual(['AB01','AB02']);
  expect(tripPlan.safeParse(picked.draft).success).toBe(true);
  const stops=picked.draft.legs.map(l=>airportMatch(l.to)?.airport).filter(Boolean);
  expect(stops).toEqual(['PVG','HND','NRT','SHA']);
  const fixed=airAlternatives(empty,roundIntent(input.replace('上海','上海浦东机场'),empty.date,empty)!);
  expect(queriesFor(fixed,false,32).queries.every(q=>![q.from,q.to].some(s=>airportMatch(s)?.airport==='SHA'))).toBe(true);
});

it('retains the late but short flexible departure when both the early and cheap queues are full',()=>{
  const seeds=[{...route(),flexibleStart:true}];
  const pool:Fare[]=Array.from({length:24},(_,i)=>[
    'AB'+(100+i),String(8+Math.floor(i/10)).padStart(2,'0')+':0'+(i%10),
    String(13+Math.floor(i/10)).padStart(2,'0')+':0'+(i%10),600-i*10,
  ]);
  pool.push(['AB890','16:00','18:00',700]);
  const picks=comparePlans(seeds,market(seeds,{'WUH/AAT':pool}),'时间优先');
  expect(numbers(picks[0])).toEqual(['AB890']);
  expect(schedulePlan(picks[0].draft).transitMinutes).toBe(210);
});

it('separates explicitly excluded tax from an unknown tax policy and compares equal unresolved rules',()=>{
  const one=[route()];
  const quote=(included?:boolean):Fare=>['AB102','08:30','12:30',400,{taxIncluded:included}];
  const build=(state?:boolean)=>comparePlans(one,market(one,{'WUH/AAT':[
    ['AB101','08:00','12:00',350,{taxIncluded:false}],quote(state),
  ]}));
  expect(tagged(build(),'价格优先')).toBeUndefined();
  expect(numbers(tagged(build(false),'价格优先'))).toEqual(['AB101']);
});

it('keeps a timed ride as the time winner without using the unknown amount as a price advantage',()=>{
  const local=(to:string,travel:number,estimate:number|null)=>describeRoute({...base,legs:[
    {...newLeg(to),mode:'打车',travel,estimate},{...newLeg('会场'),mode:'步行',travel:5},
  ]},to);
  const picks=comparePlans([local('东门',45,50),local('南门',40,70),local('西门',20,null)],{results:[]});
  expect(tagged(picks,'时间优先')?.option.title).toBe('西门');
  expect(tagged(picks,'价格优先')?.option.title).toBe('东门');
});

it('keeps the measured shorter walk as a comfort advantage when time and fare are tied',()=>{
  const local=(via:string)=>describeRoute({...base,legs:[
    {...newLeg(via),mode:'公交',travel:20},{...newLeg('会场'),mode:'打车',estimate:20,travel:10},
  ]},via);
  const seeds=[local('东门'),local('南门')];
  const transfers=queriesFor(seeds,true).transfers.filter(q=>!q.taxi).map(q=>({...q,
    walkMeters:q.to==='东门'?800:100,fare:2,detail:'测试',minutes:20,changes:0,modes:['公交' as const]}));
  const picks=comparePlans(seeds,{results:[],transfers});
  expect(tagged(picks,'舒适优先')?.option.title).toBe('南门');
  expect(tagged(picks,'时间优先')).toBeUndefined();
  expect(tagged(picks,'价格优先')).toBeUndefined();
});

it('keeps useful departure windows ahead of near-duplicates and strictly worse transfers',()=>{
  const seeds=routes.slice(0,2);
  const reply=market(seeds,{'WUH/AAT':[direct,['AB101','08:10','12:10',500],['AB102','11:00','15:00',500],
    ['AB103','15:00','19:00',500]],'WUH/URC':[['AB201','08:00','10:00',300]],'URC/AAT':[['AB202','12:30','13:30',250]]});
  const picks=comparePlans(seeds,reply);
  expect(picks.flatMap(c=>numbers(c)!).sort()).toEqual(['AB100','AB102','AB103']);
  expect(tagged(picks,'时间优先')).toBe(picks[0]);
  expect(tagged(picks,'舒适优先')).toBe(picks[0]);
});

it('does not use an unknown transit transfer count to win comfort over a measured trip',()=>{
  const seeds=['西门','东门'].map(via=>describeRoute({...base,legs:[
    {...newLeg(via),mode:'公交',travel:30},{...newLeg('会场'),mode:'步行',travel:5},
  ]},via));
  const transfers=queriesFor(seeds,true).transfers.map(q=>({...q,minutes:30,detail:'测试',fare:2,
    changes:q.to==='西门'?1:undefined,modes:['公交' as const]}));
  const picks=comparePlans(seeds,{results:[],transfers},'舒适优先');
  expect(tagged(picks,'舒适优先')).toBeUndefined();
  expect(picks[0].option.title).toBe('西门');
});

it('does not rank an itinerary that omits admission to a scheduled visit as cheaper',()=>{
  const walk={...newLeg('车站'),mode:'打车' as const,travel:20,estimate:60};
  const stop={...newLeg('博物馆'),mode:'门票' as const,travel:0,stay:60,estimate:90};
  const picks=comparePlans([describeRoute({...base,legs:[walk]}),describeRoute({...base,legs:[stop,walk]})],{results:[]});
  expect(picks).toHaveLength(2);
  expect(tagged(picks,'价格优先')).toBeUndefined();
});

it('distinguishes a night spent at a connection from a daytime transfer even when wait time is identical',()=>{
  const one=[route('URC')];
  const reply=market(one,{'WUH/URC':[['AB201','08:00','10:00',300],['AB202','20:00','22:40',220]],
    'URC/AAT':[['AB301','18:00','19:30',240],['AB302','06:40','08:10',210]]});
  const dated=reply.results[1].offers.pop()!;
  const tomorrow='2099-03-10';
  reply.results.push({...reply.results[1],query:{...reply.results[1].query,date:tomorrow},offers:[{...dated,date:tomorrow}]});
  const picks=comparePlans(one,reply);
  expect(numbers(tagged(picks,'舒适优先'))).toEqual(['AB201','AB301']);
});

function cards(choices:Choice[],current=0){
  return renderToStaticMarkup(createElement(StrategyCards,{choices,current,disabled:false,onSelect:()=>{}}));
}

it('compares every other card to the current choice and moves the baseline on selection',()=>{
  const picks=comparePlans(routes,market(routes,{...via,'WUH/AAT':[direct]}),'时间优先');
  const i=picks.findIndex(c=>c.option.title==='URC');
  const directCard=cards(picks);
  expect(directCard).toContain('较 A · 参考价少 ¥100 · 多用 1小时30分 · 多换乘 1 次');
  expect(directCard).toContain('较 A · 参考价少 ¥50 · 多用 1小时 · 多换乘 1 次');
  expect(cards(picks,i)).toContain('参考价多 ¥100 · 少用 1小时30分 · 少换乘 1 次');
});

it('shows the difference in known subtotals only for like-for-like missing fees and suppresses expired comparisons',()=>{
  const one=[route()];
  const quote=(taxIncluded:boolean)=>market(one,{'WUH/AAT':[
    ['AB101','08:00','12:00',350,{taxIncluded:false}],['AB102','09:00','13:00',390,{taxIncluded}],
  ]});
  const picks=comparePlans(one,quote(false),'时间优先');
  const same=cards(picks);
  expect(same).toContain('已知小计多 ¥40');
  expect(same).toContain('价格优先仅比较相同缺项的已知小计');
  const different=cards(comparePlans(one,quote(true)));
  expect(different).toContain('费用缺项不同');
  expect(different).not.toContain('¥40 ');
  const stale=structuredClone(picks);
  stale[1].draft.legs[0].ticket!.checkedAt='2000-01-01T00:00:00Z';
  expect(cards(stale)).not.toContain('tc-delta');
});

it('keeps hotel teaser prices out of total-price deltas and the budget recommendation',()=>{
  const lodging={city:'阿勒泰',checkIn:date,checkOut:'2099-03-10',rooms:1,maxNight:500};
  const visit=(name:string,nightly:number,exact:boolean):Choice=>{
    const hotel={query:{...lodging,people:1},checkedAt,offer:{
      name,source:'Trip.com',url:'https://hk.trip.com/',nightly,taxIncluded:true,
      ...(exact?{kind:'exact' as const,total:nightly}:{kind:'reference' as const}),
    }};
    const draft={...base,legs:[{...newLeg('阿勒泰酒店'),mode:'住宿' as const,travel:0,hotel,lodging}]};
    return {...describeRoute(draft),label:'备选路线',notes:[]};
  };
  const picks=rerank([visit('甲酒店',90,false),visit('乙酒店',140,true)],'费用优先');
  expect(picks[0].draft.legs[0].hotel?.offer.kind).toBe('exact');
  expect(tagged(picks,'价格优先')).toBeUndefined();
  expect(cards(picks)).toContain('房费仅有起价');
  expect(cards(picks)).not.toContain('参考价少');
});

it('explains the missing third card when candidates are filtered out',()=>{
  const reply=market(routes,{...via,'WUH/AAT':[direct],'XIY/AAT':[['AB302','18:30','21:00',700]]});
  const picks=comparePlans(routes,reply);
  expect(cards(picks)).toContain('明显更贵或更慢');
  const limited=routes.map(r=>({...r,draft:{...r.draft,deadline:date+'T12:15'}}));
  const one=comparePlans(limited,reply);
  expect(one).toHaveLength(1);
  expect(cards(one)).toContain('班次、时间或预算');
});

it('keeps distinct departure times and warns about independently priced transfers before opening details',()=>{
  const seeds=routes.slice(1,2);
  const picks=comparePlans(seeds,market(seeds,via));
  const initial=cards(picks);
  expect(initial).toContain('AB201 08:00 · AB202 12:30');
  expect(initial).toContain('联程保障待核');
  picks[0].draft.legs[0].detail='分开购票，前段延误可能导致后段误机。';
  expect(cards(picks)).toContain('分开购票，需核对中转保障');
  const nonstop=comparePlans([route()],market([route()],{'WUH/AAT':[direct]}));
  expect(cards(nonstop)).not.toContain('保障');
});

it('explains each objective and discloses rooms or charges excluded from comparisons',()=>{
  const html=cards(comparePlans(routes,market(routes,{...via,'WUH/AAT':[direct]})));
  expect(html).toContain('时间、价格和舒适度怎么选');
  expect(html).toContain('含等候和接驳');
  expect(html).toContain('全员参考');
});

it('can compare two known subtotals when a third, lower headline excludes another fee',()=>{
  const one=[route()];
  const picks=comparePlans(one,market(one,{'WUH/AAT':[
    ['AB101','08:00','12:00',350,{taxIncluded:false}],['AB102','09:00','13:00',390,{taxIncluded:false}],
    ['AB103','10:00','14:00',320,{taxIncluded:undefined}],
  ]}));
  expect(numbers(tagged(picks,'价格优先'))).toEqual(['AB101']);
  expect(cards(picks)).toContain('本次仅比较');
  expect(cards(picks)).toContain('未参与比价');
});
