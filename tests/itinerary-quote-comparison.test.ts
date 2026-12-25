import {expect,it,vi} from 'vitest';
import {blankPlan,newLeg} from '../src/client/itinerary/planning';
import {compareTickets,fareStatus} from '../src/client/itinerary/quote-comparison';
import {queryFor,withOffer} from '../src/client/itinerary/service-plans';
import {splitPlan} from '../src/client/itinerary/split-plan';
import {schedulePlan,tripPlan,type TripPlan} from '../src/shared/trip-plan';
import type {ServiceOffer,SplitTicket,TravelResult} from '../src/shared/trip-services';

const date='2099-12-18',checkedAt='2099-12-01T00:00:00.000Z',now=Date.parse(checkedAt);
const base:TripPlan={...blankPlan(date),origin:'武汉天河机场',start:'08:00',
  legs:[{...newLeg('乌鲁木齐地窝堡机场（URC）'),mode:'飞机',buffer:90}]};
const q=queryFor(base,0)!;
const fare:ServiceOffer={source:'同程旅行',operator:'测试航空',number:'IJ006',from:'天河 T3',to:'天山',
  url:'https://m.ly.com/',date,seat:'经济舱',depart:'10:00',arrive:'14:00',days:0,price:660};
const second:ServiceOffer={...fare,source:'飞猪',url:'https://www.fliggy.com/',from:'WUH',to:'URC',number:'IJ6',price:540};
const results=(...offers:ServiceOffer[]):TravelResult=>({query:q,offers,notices:[],checkedAt});

it('merges exact airport aliases and zero-padded flight numbers while keeping sellers and seats',()=>{
  const expensive={...fare,price:720},business={...fare,seat:'商务舱',price:1000};
  const group=results(expensive,business,second,fare,{...fare});
  const [item]=compareTickets(base,0,group,now);
  expect(item.offers).toEqual([second,fare,business]);
  expect(item.selected).toBe(false);
  expect(item.conflict).toBeUndefined();
  expect(group.offers[0]).toBe(expensive);
  const picked=withOffer(base,0,q,checkedAt,fare);
  const later={...second,number:'IJ20',price:380,depart:'11:00',arrive:'15:00'};
  const options=compareTickets(picked,0,results(later,second,fare),now);
  expect(options.map(g=>g.selected)).toEqual([true,false]);
  expect(options[1].conflict).toBeUndefined();
  expect(compareTickets(base,0,results(later,second,fare),now)[0].offers).toEqual([later]);
});

it('does not bridge two terminals via an unspecified reseller and requires explicitly requested terminals',()=>{
  const t2={...second,from:'WUH T2'},t3={...second,from:'WUH T3'};
  const groups=compareTickets(base,0,results(fare,second,t2,t3),now);
  expect(groups.map(g=>g.offers.length).sort()).toEqual([1,1,2]);
  expect(new Set(groups.map(g=>g.key)).size).toBe(3);
  const fixed={...base,origin:'武汉天河机场T3'};
  expect(compareTickets(fixed,0,results(fare,t2),now)).toEqual([]);
  const reply={...results(fare,t2,second,t3),query:{...q,from:'WUH T3'}};
  expect(compareTickets(fixed,0,reply,now).flatMap(g=>g.offers)).toEqual([t3,fare]);
});

it('separates different airports, arrival clocks and elapsed days under a shared city search',()=>{
  const plan={...base,origin:'上海'},query=queryFor(plan,0)!;
  const items=['SHA','PVG'].map(from=>({...fare,from}));
  const reply={...results(...items,{...items[0],arrive:'14:05'},{...items[0],days:1},fare),query};
  expect(compareTickets(plan,0,reply,now)).toHaveLength(4);
  const pinned={...plan,origin:'上海浦东机场'};
  expect(compareTickets(pinned,0,{...reply,query:queryFor(pinned,0)!},now).flatMap(g=>g.offers)).toEqual([items[1]]);
});

it('keeps rail sellers together only when both actual boarding stations match',()=>{
  const p:TripPlan={...base,origin:'武汉',legs:[{...newLeg('长沙南站'),mode:'高铁'}]};
  const rail:ServiceOffer={...fare,number:'G111',operator:'中国铁路',from:'武昌',to:'长沙南',seat:'二等座'};
  const other={...rail,source:'携程火车票',from:'武昌站',to:'长沙南站',price:600};
  const reply={...results(rail,other,{...rail,from:'汉口'},{...rail,to:'长沙'},{...rail,number:'K12'}),query:queryFor(p,0)!};
  expect(compareTickets(p,0,reply,now).map(g=>g.offers.length)).toEqual([2,1]);
  const pinned={...p,origin:'武昌站'};
  expect(compareTickets(pinned,0,{...reply,query:queryFor(pinned,0)!},now).flatMap(g=>g.offers)).toEqual([other,rail]);
});

it('keeps unusable departures visible and respects the prior ride, onward booking and arrival deadline',()=>{
  const p:TripPlan={...base,origin:'武汉站',legs:[{...newLeg(base.origin),mode:'打车',travel:30},base.legs[0],
    {...newLeg('酒店'),mode:'打车',at:date+'T15:00',buffer:30,travel:30}]};
  const early={...fare,depart:'09:59',price:1},late={...second,arrive:'14:31',price:2};
  const groups=compareTickets(p,1,results(early,late,fare),now);
  expect(groups.map(g=>g.offers[0])).toEqual([fare,early,late]);
  expect(groups[1].conflict).toContain('早于可出发时间');
  expect(groups[2].conflict).toContain('后续');
  const allLate=compareTickets({...base,deadline:date+'T13:00'},0,results(fare,late),now);
  expect(allLate).toHaveLength(2);
  expect(allLate.every(g=>g.conflict?.includes('晚于'))).toBe(true);
  const fixed={...base,legs:[{...base.legs[0],at:date+'T12:00'}]};
  expect(compareTickets(fixed,0,results(fare),now)[0].conflict).toContain('固定');
  expect(compareTickets({...base,preferences:{direct:true}},0,results({...fare,via:'经停'}),now)[0].conflict).toContain('偏好');
});

it('rejects stale and unrelated results without altering an order or accepting an untrusted booking link',()=>{
  const reply=results(fare);
  for(const change of [{date:'2099-12-19'},{people:2},{bag:true},{from:'PVG'},{to:'AAT'}])
    expect(compareTickets(base,0,{...reply,query:{...q,...change}},now)).toEqual([]);
  for(const at of [now-1,now+900000])expect(compareTickets(base,0,reply,at)).toEqual([]);
  expect(compareTickets(base,0,results({...fare,date:'2099-12-19'},{...fare,url:'https://example.org/'}),now)).toEqual([]);
  expect(compareTickets({...base,legs:[{...base.legs[0],entry:{id:crypto.randomUUID(),updatedAt:checkedAt}}]},0,reply,now)).toEqual([]);
  expect(compareTickets(base,2,reply,now)).toEqual([]);
});

it('never treats historical, timetable-only or unconverted foreign amounts as purchasable prices',()=>{
  const p:TripPlan={...base,origin:'HND',legs:[{...newLeg('CTS'),mode:'飞机'}]},query=queryFor(p,0)!;
  const flight={...second,from:'HND',to:'CTS',price:null};
  const foreign:ServiceOffer={...flight,source:'LCCjp',url:'https://dsk.ne.jp/HND-CTS/20991218/',
    foreign:{currency:'JPY',amount:12500}};
  const past:ServiceOffer={...flight,source:'Aviasales',number:'AB801',url:'https://www.aviasales.com/search/HND1812CTS1',
    historical:{seenOn:'2099-11-30',price:420}};
  const groups=compareTickets(p,0,{...results(foreign,past,{...flight,number:'AB802'}),query},now);
  expect(groups).toHaveLength(3);
  expect(groups.every(g=>g.conflict)).toBe(true);
  expect(fareStatus(query,foreign).join('')).toContain('汇率待核');
  expect(fareStatus(query,past).join('')).toContain('历史参考');
  const converted={...foreign,price:625,foreign:{...foreign.foreign!,rate:0.05,asOf:'2099-11-30'}};
  const first=compareTickets(p,0,{...results(past,converted),query},now)[0];
  expect(first.conflict).toBeUndefined();
  expect(fareStatus(query,converted).join('')).toContain('折算');
});

it('describes tax, starting prices and one checked 20 kg bag without inferring coverage from a piece count',()=>{
  const query={...q,bag:true};
  expect(fareStatus(query,{...fare,taxIncluded:false,bag:'不含免费托运'})).toEqual(['未含税','托运另付']);
  expect(fareStatus(query,{...fare,bag:'含托运 1 件'})).toEqual(['税费待核','20 公斤托运费用待核']);
  expect(fareStatus(query,{...fare,taxIncluded:true,bag:'含托运 20 公斤'})).toEqual(['含税','含托运 20 公斤']);
  expect(fareStatus({...q,mode:'高铁'},{...fare,seat:'单人起价 · 席别待核'})).toEqual(['起价']);
});

it('keeps each leg and interchange of a cross-zone overnight through fare and respects direct-only trips',()=>{
  const p:TripPlan={...base,origin:'成都天府国际机场',legs:[{...newLeg('大阪关西国际机场'),mode:'飞机',buffer:90}]};
  const through:ServiceOffer={...second,number:'HU7448 + HU473',via:'经 PEK 转机 · 停留 11小时50分',
    operator:'海南航空',days:1,from:'TFU',to:'KIX',fromZone:'Asia/Shanghai',toZone:'Asia/Tokyo',
    depart:'17:40',arrive:'11:15',seat:'经济舱',policy:'原站核价'};
  const offers=[through,{...through,number:'HU7448+HU0473',source:'同程旅行',price:610},
    {...through,number:'HU7021 + HU330',via:'经 HAK 转机 · 停留 11小时50分'},
    {...through,via:'经 CAN 转机 · 停留 11小时50分'}];
  const result={...results(...offers),query:queryFor(p,0)!};
  const groups=compareTickets(p,0,result,now);
  expect(groups).toHaveLength(3);
  expect(groups.find(g=>g.offers.length===2)?.offers).toEqual(offers.slice(0,2));
  expect(groups.every(g=>!g.conflict)).toBe(true);
  expect(compareTickets({...p,deadline:'2099-12-19T11:14'},0,result,now).every(g=>g.conflict?.includes('晚于'))).toBe(true);
  expect(compareTickets({...p,preferences:{direct:true}},0,result,now).every(g=>g.conflict?.includes('偏好'))).toBe(true);
});

it('preserves the planned airport shuttle duration even if its quoted fare has expired',()=>{
  const plan:TripPlan={...base,origin:'市区',legs:[{
    ...newLeg(base.origin),mode:'机场巴士',travel:135,transfer:{key:'expired',originalTravel:60,checkedAt:'2020-01-01T03:00:00.000Z'},
  },base.legs[0]]};
  const reply={...results({...fare,depart:'10:30',arrive:'15:30'}),query:queryFor(plan,1)!};
  expect(compareTickets(plan,1,reply,now)[0].conflict).toContain('预留不足 75 分钟');
  expect(plan.legs[0].travel).toBe(135);
});

const tomorrow='2099-12-19';
const journey:TripPlan={...base,origin:'市区',people:4,legs:[
  {...newLeg('成都天府国际机场'),mode:'机场巴士',travel:135,transfer:{key:'expired',originalTravel:60}},
  {...newLeg('大阪关西国际机场'),mode:'飞机',bag:true,buffer:90,notBefore:date+'T11:30',travel:300,
    stay:30,until:tomorrow+'T07:00',estimate:3000,charges:{scope:'old',tax:700}},
  {...newLeg('酒店'),mode:'打车',travel:35,buffer:15,transfer:{key:'previous',amount:80,originalTravel:20},estimate:80},
  {...newLeg('集合点'),mode:'步行',at:tomorrow+'T08:00',travel:5,entry:{id:crypto.randomUUID(),updatedAt:checkedAt}},
]};
const request={query:queryFor(journey,1)!,checkedAt};
const section={...fare,operator:'测试航司',via:'直飞',source:'TourMind',url:'https://www.google.com/travel/flights',
  fromZone:'Asia/Shanghai',toZone:'Asia/Shanghai'};
const pair:SplitTicket=[
  {...section,from:'TFU T2',to:'PVG T1',number:'XY1001',price:440,depart:'20:00',arrive:'22:00'},
  {...section,from:'PVG T2',to:'KIX T1',number:'XY1002',price:2751.1,depart:'02:30',arrive:'06:00',
    date:tomorrow,toZone:'Asia/Tokyo',taxIncluded:true,bag:'含托运 2 件 23 公斤'},
];

it('creates two independently priced tickets, carrying only the matching constraints, orders and segments',()=>{
  vi.useFakeTimers({now});
  try{
    const original=structuredClone(journey);
    const {draft,split}=splitPlan(journey,1,request,pair);
    expect(split).toMatchObject({overnight:true,change:true,wait:270});
    expect(tripPlan.safeParse(draft).success).toBe(true);
    expect(draft!.legs[1]).toMatchObject({to:'PVG',stay:0,buffer:90,notBefore:date+'T11:30',
      ticket:{query:{from:journey.legs[0].to,to:'PVG',bag:true,date},offer:pair[0]}});
    expect(draft!.legs[1].until).toBeUndefined();
    expect(draft!.legs[2]).toMatchObject({to:journey.legs[1].to,stay:30,until:tomorrow+'T07:00',buffer:210,
      ticket:{query:{from:'PVG',to:journey.legs[1].to,date:tomorrow,people:4,bag:true},offer:pair[1]}});
    expect(draft!.legs[2].notBefore).toBeUndefined();
    expect(draft!.legs.slice(1,3).every(l=>l.estimate===null&&!l.charges&&!l.quotes.length)).toBe(true);
    expect(draft!.legs[0]).toEqual(journey.legs[0]);
    expect(draft!.legs[4]).toEqual(journey.legs[3]);
    const times=schedulePlan(draft!);
    expect(times.rows[2]).toMatchObject({arrive:tomorrow+'T06:00',margin:60,leave:tomorrow+'T07:00'});
    expect(times).toMatchObject({subtotal:12764.4,unconfirmed:2,arrival:tomorrow+'T08:05'});
    expect(splitPlan({...journey,budget:12000},1,request,pair).conflict).toContain('预算');
    expect(journey).toEqual(original);
  }finally{vi.useRealTimers();}
});

it('cannot save stale, altered, locked or infeasible split tickets, including incompatible overnight onward flights',()=>{
  const change=(patch:Partial<TripPlan['legs'][number]>)=>({...journey,
    legs:journey.legs.map((l,i)=>i===1?{...l,...patch}:l)});
  const rejected=(p:TripPlan,s:SplitTicket=pair)=>splitPlan(p,1,request,s,now).conflict;
  expect(splitPlan(journey,1,request,pair,now+900000).conflict).toContain('过期');
  expect(rejected({...journey,people:2})).toContain('条件');
  expect(rejected(change({entry:{id:crypto.randomUUID(),updatedAt:checkedAt}}))).toContain('订单');
  expect(rejected(change({at:date+'T19:00'}))).toContain('固定出发');
  expect(rejected(change({until:tomorrow+'T05:30'}))).toContain('后续');
  expect(rejected({...journey,deadline:tomorrow+'T08:00'})).toContain('到达时间');
  expect(rejected({...journey,preferences:{redEyeAvoid:true}})).toContain('偏好');
  expect(rejected({...journey,preferences:{direct:true}})).toContain('偏好');
  expect(rejected({...journey,legs:[...journey.legs,...Array(12).fill(newLeg('行程点'))]})).toContain('上限');
  expect(rejected(journey,[{...pair[0],depart:'11:30'},pair[1]])).toContain('预留不足 15 分钟');
  expect(rejected(journey,[pair[0],{...pair[1],from:'SHA'}])).toContain('无法核实');
  const lodging={city:'大阪',checkIn:date,checkOut:tomorrow,rooms:2,maxNight:500};
  expect(rejected({...journey,legs:[...journey.legs,{...newLeg('酒店'),mode:'住宿',travel:0,lodging}]})).toContain('住宿日期');
});

it('only exposes usable split drafts and drops pickup prices tied to an obsolete arrival time',()=>{
  const p={...journey,legs:[journey.legs[0],{...journey.legs[1],until:undefined},journey.legs[2]]};
  const groups=compareTickets(p,1,{...request,offers:[],notices:[],splitTickets:[
    [{...pair[0],depart:'11:30'},pair[1]],pair,
  ]},now);
  expect(groups).toHaveLength(2);
  expect(groups[1].conflict).toContain('预留不足');
  expect(groups[1].splitDraft).toBeUndefined();
  const last=groups[0].splitDraft!.legs.at(-1)!;
  expect(last).toMatchObject({estimate:null,travel:35});
  expect(last.transfer).toBeUndefined();
  expect(p.legs.at(-1)!.estimate).toBe(80);
});
