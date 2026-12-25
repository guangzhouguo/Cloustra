import {expect,it} from 'vitest';
import {hotelLocation} from '../src/shared/trip-hotel-cities';
import {blankPlan,newLeg} from '../src/client/itinerary/planning';
import {comparePlans,describeRoute} from '../src/client/itinerary/service-plans';
import {addHotels,prepareStays,rankedHotels,setHotel} from '../src/client/itinerary/stays';
import {transferFor} from '../src/client/itinerary/transfer-plans';
import type {HotelOffer,HotelResult} from '../src/shared/trip-hotels';
import {schedulePlan,type TripPlan} from '../src/shared/trip-plan';

const query={city:'长沙',checkIn:'2099-12-25',checkOut:'2099-12-27',rooms:1,maxNight:400,people:2};
const stop='长沙五一广场附近酒店';
const request='住在五一广场附近，1间房每晚不超过400元';
const raw:TripPlan={...blankPlan(query.checkIn),origin:'长沙南站',people:2,legs:[
  {...newLeg(stop),mode:'地铁',travel:40},
  {...newLeg(stop+'（住宿）'),mode:'住宿',travel:0,until:query.checkOut+'T12:00'},
  {...newLeg('长沙南站'),mode:'地铁',travel:40},
]};
function room(name:string,district:string,nightly:number):HotelOffer{
  return {name,source:'Trip.com',kind:'exact',url:'https://hk.trip.com/hotels/',nightly,total:nightly*2,
    taxIncluded:true,detail:district+' · 雙床房 · 2 成人，1 间 × 2 晚，含已列税费。'};
}
const outside=room('甲酒店（長沙五一廣場東塘地鐵站店）','恰同學少年廣場/南郊公園',192);
const ambiguous={...room('乙酒店（五一广场店）','五一广场',130),source:'TourMind'};
const inside=room('丙酒店（五一廣場店）','五一廣場/橘子洲景區',273.5);
const second=room('丁酒店','五一廣場/橘子洲景區',345.95);
const over=room('戊酒店','五一廣場/橘子洲景區',410);
const hotels:HotelResult={query,offers:[outside,ambiguous,inside,second,over],notices:[],checkedAt:new Date().toISOString()};

it('ranks only confirmed area offers under the nightly cap without mistaking a marketing name for location',()=>{
  const draft=prepareStays(raw,request);
  expect(draft.legs[1].to).toBe(stop);
  expect(raw.legs[1].to).toBe(stop+'（住宿）');
  expect(rankedHotels(hotels,raw.legs[1].to)).toEqual([inside,second]);
  const picks=comparePlans([describeRoute(draft)],{results:[],hotels:[hotels]});
  expect(picks.map(p=>p.draft.legs[1].hotel?.offer.name)).toEqual([inside.name,second.name]);
  const selected=picks[0].draft;
  expect(schedulePlan(selected).subtotal).toBe(547);
  expect(transferFor(selected,0)?.to).toBe('长沙丙酒店(五一广场店)');
  expect(transferFor(selected,2)?.from).toBe('长沙丙酒店(五一广场店)');
  expect(setHotel(selected,1,hotels,outside).legs[1].hotel?.offer).toBe(outside);
  expect(hotels.offers).toHaveLength(5);
});

it('explains an unsupported landmark without auto-selecting a cheaper unrelated city hotel',()=>{
  const group={...hotels,offers:[outside,ambiguous,{...inside,detail:'五一廣場景觀大床房 · 2 成人，1 间 × 2 晚。'}]};
  const {plan,notes}=addHotels(prepareStays(raw,request),{results:[],hotels:[group]});
  expect(plan.legs[1].hotel).toBeUndefined();
  expect(notes.join()).toContain('五一广场附近');
  expect(rankedHotels(group)).toHaveLength(3);
});

it('applies other explicit districts but preserves ordinary city and downtown searches',()=>{
  const hub=room('西湖甲酒店','西湖湖濱商圈/龍翔橋',280);
  const group={...hotels,query:{...query,city:'杭州'},offers:[hub,room('乙酒店','武林廣場',100)]};
  expect(rankedHotels(group,'杭州市西湖周边酒店')).toEqual([hub]);
  for(const place of ['','杭州市区酒店','杭州市中心附近酒店','杭州附近酒店','杭州商务酒店'])
    expect(rankedHotels(group,place)).toHaveLength(2);
  expect(prepareStays({...raw,version:1},request).legs[1].to).toBe(raw.legs[1].to);
});

it('separates compact city and neighbourhood names without treating a street or a different city as the destination',()=>{
  for(const [input,city,area] of [
    ['京都四条','京都','四条'],['日本京都市四條附近酒店','京都','四条'],['Kyoto Shijō','京都','四条'],
    ['大阪難波','大阪','难波'],['大阪心齋橋','大阪','心斋桥'],['東京都新宿','东京','新宿'],
    ['上海外滩','上海','外滩'],['杭州西湖','杭州','西湖'],['台北西门町','台北','西门町'],
  ])expect(hotelLocation(input),input).toEqual({city,area});
  for(const input of ['四条','北京路','未识别家庭地址','京都大阪','北京到上海','阿勒泰地区布尔津县禾木村酒店'])
    expect(hotelLocation(input),input).toBeUndefined();
});

it('keeps Shijo for selection on saved and new stays even when the city-wide lowest price is elsewhere',()=>{
  const kyoto={city:'京都',people:4,rooms:2,checkIn:'2099-01-30',checkOut:'2099-02-10',maxNight:500};
  const offer=(district:string,name:string,nightly:number)=>({...room(name,district,nightly),total:nightly*22});
  const matching=offer('二條城 / 四條','甲旅馆',380);
  const other=offer('京都站及周邊','京都四条测试酒店',200);
  const g={...hotels,query:kyoto,offers:[other,matching,offer('四條','超过上限',501)]};
  const seed=prepareStays({...blankPlan(kyoto.checkIn),origin:'京都站',people:4,legs:[
    {...newLeg('京都四条'),mode:'住宿',travel:0,until:kyoto.checkOut+'T10:00'},
  ]},'4人住两间，每间每晚不超过500元');
  expect(seed.legs[0].lodging).toEqual({city:'京都',rooms:2,checkIn:kyoto.checkIn,checkOut:kyoto.checkOut,maxNight:500});
  const result=addHotels(seed,{results:[],hotels:[g]}).plan;
  expect(result.legs[0].hotel?.offer).toEqual(matching);
  expect(schedulePlan(result).subtotal).toBe(8360);
  const legacy={...g,query:{...kyoto,city:'京都四条'}};
  expect(rankedHotels(legacy,'酒店')).toEqual([matching]);
  expect(rankedHotels({...legacy,offers:[other]},'酒店')).toEqual([]);
});
