import {afterAll,beforeAll,describe,expect,it,vi} from 'vitest';
import {reservations} from '../src/client/itinerary/booking-options';
import {blankPlan,newLeg} from '../src/client/itinerary/planning';
import {quoteSites} from '../src/client/itinerary/quote-sources';
import {airAlternatives,directIntent,railReturn,roundIntent} from '../src/client/itinerary/round-trip';
import {prepareRoute,queriesFor,queryFor,usableOffers,withOffer} from '../src/client/itinerary/service-plans';
import {hotelQueries} from '../src/client/itinerary/stays';
import {mappedLeg,transferFor} from '../src/client/itinerary/transfer-plans';
import {exactForeignFare} from '../src/shared/foreign-rides';
import {airportMatch} from '../src/shared/trip-airports';
import {hotelTotal,nightsBetween,withinCap} from '../src/shared/trip-hotels';
import {schedulePlan,tripPlan,type TripPlan} from '../src/shared/trip-plan';
import {isUpcoming,serviceMinutes,type ServiceOffer,type TravelQuery} from '../src/shared/trip-services';

// Offline regression matrix. The clock anchors relative dates and quote expiry.
// Service times and unit amounts below are synthetic, not historical observations.
const today='2026-12-16';
const checkedAt=today+'T03:00:00.000Z';
const unit=11.25;
beforeAll(()=>{
  vi.useFakeTimers({toFake:['Date']});
  vi.setSystemTime(new Date(checkedAt));
});
afterAll(()=>{vi.useRealTimers();});

describe('往返住宿',()=>{
  for(const [id,text,origin,city,checkIn,checkOut,nights,people,rooms,maxNight] of [
    [1,'本周五，从武汉出发去新疆阿勒泰，4人，下周6回，每晚住宿预算500元','武汉','阿勒泰','2026-12-18','2026-12-26',8,4,2,500],
    [2,'本周五，从武汉站出发去阿勒泰，4人，下周六回武汉站，住2间，每晚500元','武汉站','阿勒泰','2026-12-18','2026-12-26',8,4,2,500],
    [3,'本周五，从成都去昆明，2人，下周二回，每晚400元','成都','昆明','2026-12-18','2026-12-22',4,2,1,400],
    [4,'下周一，从上海虹桥站到杭州，2人，下周三回上海虹桥站，乘高铁，住一间酒店，每晚不超过400元','上海虹桥站','杭州','2026-12-21','2026-12-23',2,2,1,400],
    [5,'1月7日，从义乌市后宅街道出发去拉萨，4人，2月15日回，住两间，每晚预算500元','义乌市后宅街道','拉萨','2027-01-07','2027-02-15',39,4,2,500],
    [6,'12月21日，从上海虹桥站到杭州，2人，12月22日回上海虹桥站，乘高铁，住一间酒店，每晚不超过400元','上海虹桥站','杭州','2026-12-21','2026-12-22',1,2,1,400],
  ] as const)it(id+' '+origin+' ↔ '+city+' · '+nights+' 晚',()=>{
    const base=blankPlan(today);
    const intent=roundIntent(text,today,base);
    const routes=intent?airAlternatives(base,intent):railReturn(text,today,base);
    const plan=tripPlan.parse(routes[0].draft);
    expect(plan.origin).toBe(origin);
    expect(plan.legs.at(-1)?.to).toBe(origin);
    const {queries,transfers}=queriesFor(routes.slice(0,1),false);
    expect(transfers).toEqual([]);
    expect(queries[0].date).toBe(checkIn);
    expect(queries.at(-1)?.date).toBe(checkOut);
    const stays=hotelQueries(routes);
    expect(stays).toEqual([{city,checkIn,checkOut,people,rooms,maxNight}]);
    const q=stays[0];
    expect(nightsBetween(q.checkIn,q.checkOut)).toBe(nights);
    const room={source:'测试',name:'测试酒店',url:'https://hk.trip.com/',nightly:maxNight,kind:'reference' as const};
    expect(hotelTotal(q,room)).toBe(maxNight*rooms*nights);
    expect(withinCap(q,room)).toBe(true);
    expect(withinCap(q,{...room,nightly:maxNight+0.01})).toBe(false);
    const site=quoteSites('住宿','',city,checkIn,[],q).find(s=>s.name==='Trip.com')!;
    expect(Object.fromEntries(new URL(site.url).searchParams)).toMatchObject({
      checkin:checkIn,checkout:checkOut,adult:String(people),roomQuantity:String(rooms),
    });
  });
});

function sample(q:TravelQuery,depart:string,arrive:string):ServiceOffer{
  const air=q.mode==='飞机';
  return {source:'离线测试',operator:'测试',number:air?'ZZ0001':'G0001',seat:air?'经济舱':'二等座',
    url:air?'https://flights.ctrip.com/':'https://www.12306.cn/',date:q.date,from:q.from,to:q.to,
    fromZone:air?airportMatch(q.from)?.zone:undefined,toZone:air?airportMatch(q.to)?.zone:undefined,
    price:unit,depart,arrive,days:0,taxIncluded:true};
}

for(const [id,category,from,to,origin,destination,date,people,arrive,minutes,bag=false] of [
  [7,'高铁','上海虹桥站','杭州东站','AOH','HGH','2026-12-21',2,'11:00',60],
  [8,'高铁','北京南站','天津站','VNP','TJP','2026-12-23',1,'10:35',35],
  [9,'高铁','广州南站','深圳北站','IZQ','IOQ','2026-12-24',2,'10:45',45],
  [10,'高铁','西安北站','郑州东站','EAY','ZAF','2026-12-23',2,'12:25',145],
  [11,'高铁','济南西站','北京南站','JGK','VNP','2026-12-22',3,'11:45',105],
  [12,'高铁','广州南站','珠海站','IZQ','ZHQ','2026-12-23',1,'11:10',70],
  [13,'国内航班','成都天府国际机场','南京禄口国际机场','TFU','NKG','2027-01-07',1,'12:00',120],
  [14,'国内航班','北京首都机场','上海虹桥机场','PEK','SHA','2027-01-08',2,'12:00',120],
  [15,'国内航班','上海浦东国际机场','深圳宝安国际机场','PVG','SZX','2027-01-09',1,'12:00',120],
  [16,'国内航班','成都双流机场','杭州萧山机场','CTU','HGH','2027-01-11',1,'12:00',120],
  [17,'国内航班','昆明长水机场','西安咸阳机场','KMG','XIY','2027-01-08',3,'12:00',120],
  [18,'国内航班','义乌机场','重庆江北机场','YIW','CKG','2027-01-12',2,'12:00',120],
  [19,'境外航班','上海浦东机场','东京成田机场','PVG','NRT','2027-01-12',1,'14:00',180],
  [20,'境外航班','大阪关西机场','韩国仁川机场','KIX','ICN','2027-01-14',2,'12:00',120],
  [21,'境外航班','新加坡樟宜机场','曼谷素万那普机场','SIN','BKK','2027-01-20',1,'11:30',150],
  [22,'境外航班','伦敦希思罗机场','法兰克福机场','LHR','FRA','2027-01-18',1,'12:30',90,true],
  [23,'境外航班','洛杉矶国际机场','纽约肯尼迪机场','LAX','JFK','2027-01-19',1,'18:00',300],
  [24,'境外航班','东京羽田机场','洛杉矶国际机场','HND','LAX','2027-01-17',1,'03:00',600],
] as const)it(id+' '+category+' '+from+' → '+to,()=>{
  const mode=category==='高铁'?'高铁':'飞机';
  const when=Number(date.slice(5,7))+'月'+Number(date.slice(8))+'日';
  const route=directIntent(when+'，'+people+'人从'+from+(mode==='高铁'?'到'+to+'，高铁':'飞'+to)+(bag?'，需托运行李':''),today,blankPlan(today))!;
  const {queries}=queriesFor([route],false);
  expect(queries).toEqual([{from,to,date,mode,people,bag}]);
  const q=queries[0],offer=sample(q,'10:00',arrive);
  expect(isUpcoming(q,today)).toBe(true);
  expect(serviceMinutes(offer)).toBe(minutes);
  const plan=tripPlan.parse(withOffer(route.draft,0,q,checkedAt,offer));
  const schedule=schedulePlan(plan);
  expect(schedule.rows[0].arrive).toBe(date+'T'+arrive);
  expect(schedule).toMatchObject({subtotal:unit*people,missing:0});
  const sites=quoteSites(mode,from,to,date,[]);
  if(mode==='高铁'){
    const url=new URL(sites[0].url);
    expect(url.hostname).toBe('kyfw.12306.cn');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({fs:from.slice(0,-1)+','+origin,ts:to.slice(0,-1)+','+destination,date});
  }else{
    const search=sites.find(s=>s.name==='Google Flights')!;
    expect(new URL(search.url).searchParams.get('q')).toBe('One way flights from '+origin+' to '+destination+' on '+date);
  }
  const stale=withOffer(route.draft,0,q,new Date(Date.now()-15*60000).toISOString(),offer);
  expect(schedulePlan(stale)).toMatchObject({subtotal:0,missing:1});
  expect(reservations(plan)[0]).toMatchObject({past:false,expired:false,target:{direct:false}});
  expect(reservations(stale)[0]).toMatchObject({past:false,expired:true,reference:null});
  const [past]=reservations(plan,undefined,Date.parse('2027-03-01T00:00:00Z'));
  expect(past.past).toBe(true);
  expect(past.target).toBeUndefined();
  expect(past.alternative).toBeUndefined();
});

describe('市内接驳',()=>{
  for(const [id,origin,to,date,start,people,cars,transit,pickup] of [
    [25,'北京南站','北京西站','2026-12-22','10:00',2,1,true],
    [26,'广州南站','广州塔','2026-12-23','09:00',3,1,true],
    [27,'义乌市后宅街道','义乌机场','2026-12-22','08:00',4,1,false,'义乌市后宅街道办事处'],
    [28,'义乌站','义乌机场','2026-12-22','08:00',4,1,false],
    [29,'深圳北站','深圳宝安国际机场','2026-12-22','15:00',5,2,false],
  ] as const)it(id+' '+origin+' → '+to,()=>{
    for(const mode of (transit?['地铁','打车'] as const:['打车'] as const)){
      const plan:TripPlan={...blankPlan(date),origin,start,people,legs:[{...newLeg(to),mode,travel:35,pickup}]};
      const q=transferFor(plan,0,'高德')!;
      expect(q).toMatchObject({from:pickup??origin,to,date,time:start,provider:'高德'});
      expect(!!q.taxi).toBe(mode==='打车');
      expect(schedulePlan(plan).missing).toBe(1);
      const quote={...q,minutes:20,fare:unit,detail:'测试'+mode,checkedAt};
      const result=mappedLeg(plan,0,{results:[],transfers:[quote]});
      expect(schedulePlan(result).subtotal).toBe(unit*(mode==='打车'?cars:people));
      expect(mappedLeg(plan,0,{results:[],transfers:[{...quote,time:'23:01'}]})).toBe(plan);
      if(pickup)expect(mappedLeg(plan,0,{results:[],transfers:[{...quote,from:origin}]})).toBe(plan);
    }
  });
  it('30 大阪关西国际机场 → 南海难波站',()=>{
    const plan:TripPlan={...blankPlan('2026-12-25'),origin:'大阪关西国际机场',people:2,start:'10:00',
      legs:[{...newLeg('南海难波站'),mode:'公交',travel:45}]};
    const q=transferFor(plan,0)!;
    expect(exactForeignFare(q)).toMatchObject({currency:'JPY',row:{kind:'rail'}});
    expect(exactForeignFare({...q,time:'02:00'})).toBeUndefined();
  });
});

describe('多段行程',()=>{
  for(const [id,date,origin,via,to,people,first,second,stay,bag,departure] of [
    [31,'2026-12-22','上海虹桥站','杭州东站','杭州西湖音乐喷泉',2,'高铁','地铁',0,false,'09:00'],
    [32,'2027-01-08','成都天府国际机场','南京禄口机场','南京大学仙林校区东门',1,'飞机','打车',0,false,'10:25'],
    [33,'2027-01-10','成都天府机场','广州白云机场','海口美兰机场',2,'飞机','飞机',0,false,'12:00'],
    [34,'2026-12-23','杭州东站','上海虹桥站','南京南站',2,'高铁','高铁',90,false,'10:30'],
    [35,'2027-01-13','杭州萧山机场','重庆江北国际机场','重庆北站',2,'飞机','打车',0,true,'10:40'],
    [36,'2027-01-11','上海浦东机场','大阪关西国际机场','南海难波站',1,'飞机','公交',0,false,'11:25'],
  ] as const)it(id+' '+origin+' → '+via+' → '+to,()=>{
    const plan=prepareRoute({...blankPlan(date),origin,start:'08:00',people,legs:[
      {...newLeg(via),mode:first,travel:first==='高铁'?60:120,stay,bag},
      {...newLeg(to),mode:second,travel:60},
    ]});
    expect(schedulePlan(plan).rows[1]).toMatchObject({from:via,depart:date+'T'+departure});
    if(second==='飞机'||second==='高铁'){
      const query=queryFor(plan,1)!;
      expect(query).toMatchObject({from:via,to,date,mode:second,people});
      const tooSoon=sample(query,'10:15','12:30'),allowed=sample(query,departure,'13:00');
      const results=[{query,checkedAt,offers:[tooSoon,allowed],notices:[]}];
      expect(usableOffers(plan,1,{results})?.offers).toEqual([allowed]);
    }else{
      expect(transferFor(plan,1)).toMatchObject({from:via,to,date,time:departure});
    }
  });
});
