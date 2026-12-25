import {expect,it} from 'vitest';
import {blankPlan,newLeg} from '../src/client/itinerary/planning';
import {airAlternatives,parseReturn,pinReturn,railReturn,returnsToOrigin,roundIntent} from '../src/client/itinerary/round-trip';
import {describeRoute,prepareRoute,queriesFor} from '../src/client/itinerary/service-plans';
import {hotelQueries,prepareStays} from '../src/client/itinerary/stays';
import {airportMatch} from '../src/shared/trip-airports';
import {tripPlan,type TripPlan} from '../src/shared/trip-plan';

const today='2026-12-15',base=blankPlan(today);
const text='本周五，从武汉出发，去新疆阿勒泰，4人，下周6回，每晚住宿预算500元';
const dates={date:'2026-12-18',back:'2026-12-26'};

it('anchors all week expressions to the same civil Monday across months and years',()=>{
  expect(parseReturn(text,today)).toEqual(dates);
  expect(parseReturn('这星期五出发，下个礼拜六回',today)).toEqual(dates);
  expect(parseReturn('下周一出发，下周三回',today)).toEqual({date:'2026-12-21',back:'2026-12-23'});
  expect(parseReturn('本周日出发，下周１回','2026-12-20')).toEqual({date:'2026-12-20',back:'2026-12-21'});
  expect(parseReturn('本周三出发，下周天回','2026-12-29')).toEqual({date:'2026-12-30',back:'2027-01-10'});
  expect(parseReturn('12月18号出发，下周六回',today)).toEqual(dates);
  expect(parseReturn('明天出发，后天回',today)).toEqual({date:'2026-12-16',back:'2026-12-17'});
  for(const q of ['本周一出发，下周二回','本周五出发，本周五回','下周二出发，本周日回','本周五去下周末回','本周五去，下周二到，下周六回'])
    expect(parseReturn(q,today)).toBeUndefined();
});

it('keeps the dates, room cap and party across direct, transfer and mixed Altay alternatives',()=>{
  const intent=roundIntent(text,today,base)!;
  expect(intent).toMatchObject({...dates,origin:'武汉',city:'阿勒泰',people:4,rooms:2,maxNight:500});
  const routes=airAlternatives(base,intent);
  expect(hotelQueries(routes)).toEqual([{city:'阿勒泰',checkIn:dates.date,checkOut:dates.back,people:4,rooms:2,maxNight:500}]);
  const all=queriesFor(routes,false,18).queries;
  expect(all).toHaveLength(10);
  expect(queriesFor(routes.slice(0,2),false).queries).toHaveLength(6);
  expect(queriesFor(routes.slice(0,3),false,18).queries).toEqual(all);
  expect(all.every(q=>q.people===4&&[dates.date,dates.back].includes(q.date))).toBe(true);
  const combinations=routes.map(({draft,option})=>{
    expect(tripPlan.safeParse(draft).success).toBe(true);
    expect(draft.legs.every(l=>!l.ticket&&!l.hotel&&l.estimate===null)).toBe(true);
    expect(draft.legs.at(-1)?.to).toBe('武汉');
    expect(option.title).not.toMatch(/undefined/);
    return draft.legs.filter(l=>l.mode==='飞机').map(l=>airportMatch(l.to)?.airport).join('/');
  });
  expect(new Set(combinations).size).toBe(combinations.length);
  expect(combinations).toEqual(expect.arrayContaining(['AAT/WUH','URC/AAT/URC/WUH','XIY/AAT/XIY/WUH',
    'URC/AAT/XIY/WUH','XIY/AAT/URC/WUH','AAT/URC/WUH','URC/AAT/WUH']));
  const direct=airAlternatives({...base,preferences:{direct:true}},intent);
  expect(direct).toHaveLength(1);
  expect(queriesFor(direct,false).queries).toHaveLength(2);
  expect(airAlternatives({...base,preferences:{excluded:['飞机']}},intent)).toEqual([]);
});

it('repairs a model checkout one day early while keeping the hotel and the return city specific',()=>{
  const model:TripPlan={...base,date:dates.date,origin:'武汉',people:4,legs:[
    {...newLeg('武汉天河机场'),mode:'地铁'},{...newLeg('阿勒泰机场（AAT）'),mode:'飞机',travel:300},
    {...newLeg('阿勒泰市区酒店'),mode:'机场巴士'},{...newLeg('阿勒泰市区酒店'),mode:'住宿',until:'2026-12-25T09:00'},
    {...newLeg('阿勒泰机场（AAT）'),mode:'机场巴士'},{...newLeg('武汉天河机场'),mode:'飞机',travel:300},
    {...newLeg('武汉出发地'),mode:'地铁'},
  ]};
  const prepared=prepareStays(prepareRoute(pinReturn(model,text,today)),text);
  expect(prepared.legs[3].until?.slice(0,10)).toBe(dates.back);
  expect(prepared.legs[3].lodging).toEqual({city:'阿勒泰',checkIn:dates.date,checkOut:dates.back,rooms:2,maxNight:500});
  expect(queriesFor([describeRoute(prepared)],false).queries.map(q=>q.date)).toEqual([dates.date,dates.back]);
  expect(returnsToOrigin('武汉出发地','武汉市')).toBe(true);
  for(const origin of ['武汉天河机场','武汉站','武汉市洪山区','武汉东湖宾馆','长沙'])
    expect(returnsToOrigin('武汉出发地',origin)).toBe(false);
});

it('recognizes other provinces, pinned airports and same-week train returns',()=>{
  const other='本周五，从成都出发，去云南昆明，2个人，下周二回来，住宿每晚不超过400元。';
  expect(roundIntent(other,today,base)).toMatchObject({city:'昆明',people:2,rooms:1,maxNight:400,back:'2026-12-22'});
  const detailed=text.replace('武汉','湖北省武汉市').replace('新疆阿勒泰','新疆维吾尔自治区阿勒泰市').replace('4人','四个人');
  expect(roundIntent(detailed,today,base)).toMatchObject({city:'阿勒泰',people:4,rooms:2,maxNight:500});
  const airport=roundIntent(text.replace('武汉','湖北武汉天河机场'),today,base)!;
  expect(airAlternatives(base,airport).every(r=>r.draft.legs[0].mode==='飞机'&&r.draft.legs.at(-1)?.to==='武汉天河机场')).toBe(true);
  const point='湖北省武汉市武昌区中山路';
  const address=roundIntent(text.replace('武汉',point).replace('4人','4位成人，2人一间'),today,base)!;
  expect(address).toMatchObject({origin:point,people:4,rooms:2});
  const [first]=airAlternatives(base,address);
  expect(first.draft.legs.at(-1)?.to).toBe(point);
  const trains=railReturn('下周一，从上海虹桥站到杭州，2人，下周三回上海虹桥站，乘高铁，住一间酒店，每晚不超过400元。',today,base);
  expect(trains.length).toBeGreaterThan(0);
  expect(queriesFor([trains[0]],false).queries.map(q=>q.date)).toEqual(['2026-12-21','2026-12-23']);
});

it('does not drop required stops, mismatched provinces, unsupported party rules or other return cities',()=>{
  for(const extra of ['，只坐高铁','，必须经过西安','，再去喀纳斯','，住在乌鲁木齐','，不住酒店','，仅直飞','，不坐飞机','，指定机型'])
    expect(roundIntent(text+extra,today,base)).toBeUndefined();
  for(const q of [text.replace('6回','6回长沙'),text.replace('新疆','海南'),text.replace('阿勒泰','阿勒泰地区布尔津县'),
    text.replace('4人','100人'),text.replace('4人','2成人2儿童')])
    expect(roundIntent(q,today,base)).toBeUndefined();
});
