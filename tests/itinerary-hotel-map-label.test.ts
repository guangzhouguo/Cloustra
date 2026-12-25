import {expect,it} from 'vitest';
import {blankPlan,newLeg} from '../src/client/itinerary/planning';
import {applyTransfers,transferFor} from '../src/client/itinerary/transfer-plans';
import type {TripPlan} from '../src/shared/trip-plan';

const checkedAt=new Date().toISOString();
function trip(city:string,name:string):TripPlan{
  const lodging={city,checkIn:'2030-05-09',checkOut:'2030-05-10',rooms:1,maxNight:500};
  const hotel={query:{...lodging,people:1},checkedAt,offer:{kind:'exact' as const,name,
    source:'Trip.com',url:'https://hk.trip.com/hotels/',nightly:240,total:240}};
  const to=city+'市区酒店',station=city+'站';
  return {...blankPlan(lodging.checkIn),origin:station,legs:[
    {...newLeg(to),mode:'打车',travel:30},
    {...newLeg(to),mode:'住宿',lodging,hotel,travel:0,until:lodging.checkOut+'T09:00'},
    {...newLeg(station),mode:'打车',travel:30},
  ]};
}

it.each([
  ['杭州','五星灣酒店（杭州西湖湖濱吳山廣場店）','杭州五星湾酒店(杭州西湖湖滨吴山广场店)'],
  ['阿勒泰','博爾登酒店（阿勒泰樺林公園店）','阿勒泰博尔登酒店(阿勒泰桦林公园店)'],
  ['杭州','杭州鉑思灣酒店（杭州西湖湖濱湧金廣場店）','杭州铂思湾酒店(杭州西湖湖滨涌金广场店)'],
  ['上海','松江滬華名都酒店','上海松江沪华名都酒店'],
  ['拉萨','拉薩瑞景酒店（藏遊壇城八一北路店）','拉萨瑞景酒店(藏游坛城八一北路店)'],
  ['海口','海口仟那酒店（萬綠園友誼陽光城店）','海口仟那酒店(万绿园友谊阳光城店)'],
])('uses the entire simplified %s branch on both map legs and retains the booking label',(city,name,address)=>{
  const plan=trip(city,name);
  const outbound=transferFor(plan,0,'高德')!;
  expect(outbound.to).toBe(address);
  expect(transferFor(plan,2,'百度')?.from).toBe(address);
  const result=applyTransfers(plan,{results:[],transfers:[{...outbound,minutes:20,fare:32,checkedAt,detail:'高德估价'}]});
  expect(result.legs[0].estimate).toBe(32);
  expect(result.legs[1].hotel?.offer.name).toBe(name);
  expect(result.legs[1].to).toBe(city+'市区酒店');
});

it.each(['大阪','香港','澳门','台北','未知城市'])('keeps original hotel characters outside confirmed mainland cities (%s)',city=>{
  const name=city+'格蘭貝爾酒店（東門店）';
  const plan=trip(city,name);
  expect(transferFor(plan,0)?.to).toBe(name);
  expect(transferFor(plan,2)?.from).toBe(name);
});

it('preserves manual endpoints, ticket addresses and linked bookings',()=>{
  const plan=trip('杭州','杭州鉑思灣酒店（西湖店）');
  plan.legs[0].dropoff='杭州鉑思灣酒店（西湖店南門）';
  plan.legs[2].pickup='杭州鉑思灣酒店（西湖店東門）';
  expect(transferFor(plan,0)?.to).toBe(plan.legs[0].dropoff);
  expect(transferFor(plan,2)?.from).toBe(plan.legs[2].pickup);
  const booked=trip('杭州','杭州鉑思灣酒店（西湖店）');
  booked.legs[1].entry={id:crypto.randomUUID(),updatedAt:checkedAt};
  booked.legs[0].to=booked.legs[1].to='杭州鉑思灣酒店（車站店）';
  expect(transferFor(booked,0)?.to).toBe(booked.legs[0].to);
  expect(transferFor(booked,2)?.from).toBe(booked.legs[1].to);
});
