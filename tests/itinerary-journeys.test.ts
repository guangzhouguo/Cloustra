import {expect,it} from 'vitest';
import {airAlternatives,pinReturn,roundIntent,returnsToOrigin} from '../src/client/itinerary/round-trip';
import {blankPlan,newLeg} from '../src/client/itinerary/planning';
import {applyTransfers,clearIncompatible,comparePlans,describeRoute,prepareRoute,queriesFor,queryFor,withOffer} from '../src/client/itinerary/service-plans';
import {alignStays,hotelQueries,prepareStays,roomSettings,rankedHotels,setHotel} from '../src/client/itinerary/stays';
import {moveTripDate} from '../src/client/itinerary/replan-date';
import {hotelTotal,type HotelOffer,type HotelResult} from '../src/shared/trip-hotels';
import {schedulePlan,tripPlan,type TripPlan} from '../src/shared/trip-plan';
import {serviceMinutes,type ServiceOffer,type TravelQuery,type TravelResponse} from '../src/shared/trip-services';

const day='2026-12-14',p=blankPlan(day);
const phrase='1月7号，从义乌市后宅街道出发去拉萨，4个人，2月15号回，住在拉萨市，一个房间日均房间价格别超过500';
const trip=roundIntent(phrase,day,p)!;
const routes=airAlternatives(p,trip);
const checkedAt=new Date().toISOString();
const room:HotelOffer={source:'Trip.com',name:'甲酒店',kind:'exact',nightly:200,total:15600,url:'https://hk.trip.com/hotels/'};
const fromRate:HotelOffer={source:'同程旅行',name:'乙酒店',kind:'reference',nightly:150,url:'https://m.ly.com/travel/hotel/346'};
const group:HotelResult={query:hotelQueries(routes)[0],offers:[fromRate,room,{...room,nightly:501,total:39078}],notices:[],checkedAt};
function offer(q:TravelQuery,number:string,depart:string,arrive:string,price:number):ServiceOffer{
  return {date:q.date,number,operator:'测试',seat:'经济舱',source:'同程旅行',url:'https://m.ly.com/',from:q.from,to:q.to,depart,arrive,price,days:0};
}

it('prices an entire 39-night return with 4 people once, even when the first market has no flights',()=>{
  expect(trip).toMatchObject({origin:'义乌市后宅街道',city:'拉萨',date:'2027-01-07',back:'2027-02-15',people:4,rooms:2,maxNight:500});
  expect(hotelQueries(routes)).toEqual([{city:'拉萨',checkIn:'2027-01-07',checkOut:'2027-02-15',people:4,rooms:2,maxNight:500}]);
  expect(rankedHotels(group)).toEqual([room,fromRate]);
  expect(hotelTotal(group.query,fromRate)).toBe(11700);
  const {queries}=queriesFor(routes,false,18);
  expect(queries).toHaveLength(12);
  const market:TravelResponse={hotels:[group],results:queries.map((query,i)=>{
    const times=[[],[],['09:30','15:50'],['14:30','19:45'],['08:00','10:40'],['13:15','16:10'],['14:30','16:40'],['20:15','22:10'],
      ['10:55','12:55'],['17:05','19:30']][i];
    const offers=times?.length?[offer(query,'AB10'+i,times[0],times[1],i<4?1500:300+i)]:[];
    return {query,notices:[],checkedAt,offers};
  })};
  const choices=comparePlans(routes,market);
  expect(choices).toHaveLength(3);
  expect(new Set(choices.map(c=>c.option.title)).size).toBe(3);
  expect(choices.some(c=>c.label==='不同住宿')).toBe(false);
  for(const {draft} of choices){
    const s=schedulePlan(draft);
    expect(tripPlan.safeParse(draft).success).toBe(true);
    const fares=draft.legs.flatMap(l=>l.ticket?[l.ticket.offer]:[]);
    expect(fares[0].date).toBe(trip.date);
    expect(fares.at(-1)!.date).toBe(trip.back);
    expect(draft.legs.filter(l=>l.mode==='飞机')).toHaveLength(fares.length);
    expect(s.subtotal).toBe(fares.reduce((sum,f)=>sum+f.price!*4,0)+15600+240);
    expect(s.missing).toBe(2);
    expect(s.transitMinutes).toBeLessThan(1800);
    expect(s.warnings).toEqual([]);
  }
  const a=choices[0].draft,i=a.legs.findIndex(l=>l.hotel);
  expect(schedulePlan(setHotel(a,i,group,fromRate)).subtotal).toBe(schedulePlan(a).subtotal-3900);
  const expired=setHotel(a,i,{...group,checkedAt:new Date(Date.now()-910000).toISOString()},room);
  expect(schedulePlan(expired).subtotal).toBe(schedulePlan(a).subtotal-15600);
  expect(clearIncompatible({...a,people:3},a).legs[i].hotel).toBeUndefined();
  const moved=moveTripDate(a,'2027-01-09');
  expect(moved.legs[i].lodging?.checkOut).toBe('2027-02-17');
  expect(moved.legs[i].until).toMatch(/^2027-02-17/);
  expect(moved.legs.some(l=>l.hotel||l.ticket)).toBe(false);
});

it('retains mandatory constraints, distinguishes local airports and covers multiple airports in a city',()=>{
  expect(roundIntent(phrase+'，必须途经昆明',day,p)).toBeUndefined();
  expect(roomSettings('住3间房，每晚不超过450元',5)).toEqual({rooms:3,maxNight:450});
  expect(roundIntent(phrase.replace('义乌市后宅街道','义乌机场'),day,p)?.origin).toBe('义乌机场');
  const specific=airAlternatives(p,roundIntent(phrase.replace('义乌市后宅街道','义乌机场'),day,p)!);
  expect(specific.some(r=>r.option.title.includes('杭州'))).toBe(false);
  const tokyo=airAlternatives(p,roundIntent('1月7日从上海到东京，1月12日回',day,p)!);
  expect(tokyo.some(t=>t.option.title.includes('浦东')&&t.option.title.includes('成田'))).toBe(true);
});

it('anchors later queries when a train duration is unknown, and avoids price loss on unrelated legs',()=>{
  const base:TripPlan={...p,date:trip.date,people:4,origin:trip.origin,legs:[
    {...newLeg('义乌站'),mode:'打车'},newLeg('重庆北站'),{...newLeg('重庆江北国际机场'),mode:'地铁'},
    {...newLeg('拉萨贡嘎机场'),mode:'飞机'}, {...newLeg('拉萨市区酒店'),mode:'打车'},
    {...newLeg('酒店'),mode:'住宿'}, {...newLeg('拉萨贡嘎机场'),mode:'机场巴士'},
    {...newLeg('重庆江北国际机场'),mode:'飞机'}, {...newLeg('义乌机场'),mode:'飞机'},
  ]};
  const route=prepareStays(prepareRoute(pinReturn(base,phrase,day)),phrase);
  const {queries}=queriesFor([describeRoute(route)],false);
  expect(queries.map(q=>q.date)).toEqual([trip.date,trip.date,trip.back,trip.back]);
  const priced=comparePlans([describeRoute(route)],{results:[{query:queries[2],notices:[],checkedAt,offers:[offer(queries[2],'XY123','12:00','14:00',500)]}]});
  expect(schedulePlan(priced[0].draft).subtotal).toBe(2000);
});

it('sorts by full cost and time, prevents missing prices from winning and honors per-vehicle transfers',()=>{
  const base:TripPlan={...p,origin:'北京首都机场',people:5,legs:[{...newLeg('上海虹桥机场'),mode:'飞机',travel:100},{...newLeg('酒店'),mode:'打车',travel:45}]};
  const q=queryFor(base,0)!;
  const market:TravelResponse={results:[{query:q,offers:[offer(q,'AB01','08:00','10:00',900),offer(q,'CD02','12:00','14:00',400)],notices:[],checkedAt}]};
  const choices=[describeRoute(base)];
  expect(comparePlans(choices,market,'费用优先')[0].draft.legs[0].ticket?.offer.number).toBe('CD02');
  expect(comparePlans(choices,market,'时间优先')[0].draft.legs[0].ticket?.offer.number).toBe('AB01');
  const t=queriesFor(choices,true).transfers[0];
  expect(t.taxi).toBe(true);
  expect(applyTransfers(base,{results:[],transfers:[{...t,detail:'高德',fare:42,minutes:23}]}).legs[1]).toMatchObject({mode:'打车',estimate:84,travel:23});
});

it('connects international flights using actual minutes across the date line, preserving both civil clocks',()=>{
  const plan:TripPlan={...p,start:'00:00',origin:'NRT',legs:[{...newLeg('HNL'),mode:'飞机'},{...newLeg('LAX'),mode:'飞机',buffer:120}]};
  const q=queryFor(plan,0)!;
  const flight={...offer(q,'AB888','00:30','12:30',1500),days:-1,fromZone:'Asia/Tokyo',toZone:'Pacific/Honolulu'};
  expect(serviceMinutes(flight)).toBe(420);
  const next=withOffer(plan,0,q,checkedAt,flight);
  expect(schedulePlan(next).rows[0].arrive).toBe('2026-12-13T12:30');
  expect(schedulePlan(next).rows[1].depart).toBe('2026-12-13T14:30');
  expect(queryFor(next,1)?.date).toBe('2026-12-13');
});

it('reprices only inferred overnight stays after a late flight changes the local arrival day',()=>{
  const route=routes[1].draft,i=route.legs.findIndex(l=>l.lodging);
  const overnight=structuredClone(route);
  overnight.legs[1].at='2027-01-07T23:30';
  const selected=setHotel(overnight,i,group,room);
  const moved=alignStays(selected,[i]);
  expect(alignStays(selected).legs[i].hotel).toBeDefined();
  expect(moved.legs[i].hotel).toBeUndefined();
  expect(hotelQueries([describeRoute(moved)])[0]).toMatchObject({checkIn:'2027-01-08',checkOut:'2027-02-15'});
  expect(schedulePlan(moved).rows[i].cost).toBeNull();
});

it('refuses an inconsistent all-room price and preserves a declared one-room request',()=>{
  expect(roomSettings('4人，订一个房间，500元以内',4)).toEqual({rooms:1,maxNight:500});
  const draft=routes[0].draft,i=draft.legs.findIndex(l=>l.lodging);
  const wrong=setHotel(draft,i,group,{...room,total:200});
  expect(tripPlan.safeParse(wrong).success).toBe(false);
});

it('does not add an airport-to-itself taxi for spelling differences, and prices the actual city',()=>{
  const text='2027年1月22日从东京成田机场到上海浦东机场，2人，1月26日返回东京成田机场，上海住1间每晚不超过650元。';
  const options=airAlternatives(p,roundIntent(text,day,p)!);
  expect(options).toHaveLength(1);
  const {draft}=options[0];
  expect(draft.legs.map(l=>l.mode)).toEqual(['飞机','打车','住宿','打车','飞机']);
  expect(draft.legs.at(-1)?.to).toBe('东京成田机场');
  expect(draft.legs[2].to).toBe('上海市区酒店');
  expect(hotelQueries(options)).toMatchObject([{city:'上海',checkIn:'2027-01-22',checkOut:'2027-01-26',rooms:1,people:2,maxNight:650}]);
});

it('compares three different whole-stay hotels on a fixed itinerary without duplicates or teaser prices',()=>{
  const hotel={...newLeg('拉萨市区酒店'),mode:'住宿' as const,travel:0,until:trip.back+'T10:00',lodging:group.query};
  const draft={...p,date:trip.date,origin:'拉萨',people:4,legs:[hotel]};
  const rates=[room,{...room},fromRate,...[210,220,230].map(nightly=>({...room,name:'酒店'+nightly,nightly,total:nightly*78}))];
  const picks=comparePlans([describeRoute(draft)],{results:[],hotels:[{...group,offers:rates}]},'费用优先');
  expect(picks.map(c=>c.draft.legs[0].hotel?.offer.name)).toEqual([room.name,'酒店210','酒店220']);
  expect(picks.map(c=>schedulePlan(c.draft).subtotal)).toEqual([15600,16380,17160]);
});

it('keeps cheaper airport properties available for manual selection but excludes them from a downtown stay',()=>{
  const offers=[{...room,name:'美蘭國際機場店'}, {...room,name:'机场店'}, {...room,name:'度假酒店',detail:'海口機場周邊 · 标间'},room];
  const stay={...group,offers};
  expect(rankedHotels(stay,'海口市区酒店')).toEqual([room]);
  expect(rankedHotels(stay)).toEqual(offers);
});

it('matches an Astra airport alias to the same return and quotes the route once without changing the saved endpoints',()=>{
  expect(returnsToOrigin('东京成田机场（NRT）','东京成田机场')).toBe(true);
  expect(returnsToOrigin('东京羽田机场','东京成田机场')).toBe(false);
  expect(returnsToOrigin('东京','东京成田机场')).toBe(false);
  expect(returnsToOrigin('义乌机场','义乌市后宅街道')).toBe(false);
  const route=(from:string,to:string)=>describeRoute({...p,origin:from,date:trip.date,legs:[{...newLeg(to),mode:'飞机',travel:200}]});
  const plans=[route('东京成田机场（NRT）','上海浦东机场（PVG）'),route('NRT','PVG'),route('HND','PVG')];
  const {queries}=queriesFor(plans,false);
  expect(queries).toHaveLength(2);
  const q=queries[0],ticket=offer(q,'AB23','12:00','15:00',700);
  const result=comparePlans([plans[1]],{results:[{query:q,notices:[],checkedAt,offers:[ticket]}]})[0].draft;
  expect(result.legs[0].ticket?.query).toMatchObject({from:'NRT',to:'PVG'});
  expect(tripPlan.safeParse(result).success).toBe(true);
});

it('reads a previously saved 火车 ticket marked as 高铁, then searches all rail services on refresh',()=>{
  const plan:TripPlan={...p,date:trip.date,origin:'杭州东站',legs:[{...newLeg('宁波站'),mode:'火车',travel:60}]};
  const query=queryFor(plan,0)!;
  expect(query.mode).toBe('火车');
  const old={...query,mode:'高铁' as const};
  const saved=withOffer(plan,0,old,checkedAt,offer(old,'G123','12:00','13:00',70));
  expect(tripPlan.safeParse(saved).success).toBe(true);
  expect(queriesFor([describeRoute(prepareRoute(saved))],false).queries[0].mode).toBe('火车');
});
