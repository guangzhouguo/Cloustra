import {expect,it} from 'vitest';
import {watchBatches,watchMessage,watchTargets} from '../src/client/itinerary/TripAlerts';
import {blankPlan,newLeg} from '../src/client/itinerary/planning';
import {schedulePlan,tripPlan} from '../src/shared/trip-plan';
import type {TicketChoice,TravelResponse} from '../src/shared/trip-services';
import type {HotelChoice} from '../src/shared/trip-hotels';

const checkedAt='2026-12-14T00:00:00.000Z',now=Date.parse(checkedAt);
const date='2026-12-15';
const ticket:TicketChoice={
  query:{mode:'高铁',from:'义乌站',to:'杭州东站',date,people:1,bag:false},checkedAt,
  offer:{source:'去哪儿',url:'https://www.qunar.com/',operator:'中国铁路',from:'义乌',to:'杭州东',number:'G1234',date,depart:'09:00',arrive:'10:00',days:0,seat:'二等座',price:60},
};
const hotel:HotelChoice={
  query:{city:'杭州市西湖区测试路1号',checkIn:date,checkOut:'2026-12-17',people:1,rooms:1,maxNight:350},checkedAt,
  offer:{source:'Trip.com',url:'https://hk.trip.com/hotels/detail/?hotelId=1',name:'某连锁酒店',kind:'exact',nightly:300,total:600,detail:'标准间'},
};
const response=(offer=ticket.offer):TravelResponse=>({results:[{query:ticket.query,offers:[offer],checkedAt,notices:[]}]});
const saved=tripPlan.parse({...blankPlan(date),origin:ticket.query.from,version:1,legs:[
  {...newLeg(ticket.query.to),at:date+'T09:00',travel:60,ticket},
  {...newLeg('家人居住地址'),mode:'打车',travel:20,estimate:80},
  {...newLeg('某连锁酒店'),mode:'住宿',travel:0,hotel,lodging:{city:hotel.query.city,checkIn:date,checkOut:'2026-12-17',rooms:1,maxNight:350}},
]});
it('limits a watch to upcoming unbooked services, without addresses, hotel names or order details',()=>{
  const targets=watchTargets(saved,schedulePlan(saved),true,now);
  const batches=watchBatches([...targets,...targets]);
  expect(batches).toEqual([{queries:[ticket.query],hotels:[{...hotel.query,city:'杭州',maxNight:null}]}]);
  expect(watchTargets(saved,schedulePlan(saved),false,now)).toHaveLength(1);
  expect(watchTargets(saved,schedulePlan(saved),true,now+4*86400000)).toEqual([]);
  const other=structuredClone(saved);
  other.origin=other.legs[0].ticket!.query.from='义乌市幸福路小区3单元';
  expect(watchTargets(other,schedulePlan(other),false,now)).toEqual([]);
  other.legs[0]= {...saved.legs[0],entry:{id:crypto.randomUUID(),updatedAt:checkedAt}};
  other.origin=saved.origin;
  expect(watchTargets(other,schedulePlan(other),false,now)).toEqual([]);
  const many=Array.from({length:9},(_,i)=>({i,ticket:{...ticket,query:{...ticket.query,people:i+1}}}));
  expect(watchBatches(many).map(b=>b.queries.length)).toEqual([6,3]);
});
it('only compares equivalent tickets and keeps stale, missing and changed schedules distinct',()=>{
  const message=(offer:TicketChoice['offer'])=>watchMessage({i:0,ticket},[response(offer)],now);
  expect(message({...ticket.offer,price:40})).toContain('降 ¥20');
  expect(message({...ticket.offer,price:null})).toContain('暂无');
  expect(message({...ticket.offer,price:90,seat:'一等座'})).toContain('暂无');
  expect(message({...ticket.offer,price:90,source:'携程火车票'})).toContain('暂无');
  expect(message({...ticket.offer,price:90,taxIncluded:true})).toContain('暂无');
  expect(message({...ticket.offer,price:90,bag:'含一件托运行李'})).toContain('暂无');
  expect(message({...ticket.offer,depart:'09:30'})).toContain('时刻与保存时不同');
  expect(watchMessage({i:0,ticket},[response()],now+900000)).toContain('已过期');
  const old={...ticket,offer:{...ticket.offer,price:null}};
  expect(watchMessage({i:0,ticket:old},[response()],now)).toContain('新查到 ¥60');
});
it('matches international airport aliases locally and never rechecks departing flights based on the browser time zone',()=>{
  const flight:TicketChoice={checkedAt,query:{...ticket.query,mode:'飞机',from:'东京成田机场',to:'上海浦东国际机场'},
    offer:{...ticket.offer,from:'NRT',to:'PVG',fromZone:'Asia/Tokyo',toZone:'Asia/Shanghai',number:'9C6218'}};
  const p=tripPlan.parse({...saved,origin:flight.query.from,legs:[{...newLeg(flight.query.to),mode:'飞机',at:date+'T09:00',travel:120,ticket:flight}]});
  expect(watchTargets(p,schedulePlan(p),true,Date.parse(date+'T00:00:00Z')-1)).toHaveLength(1);
  expect(watchTargets(p,schedulePlan(p),true,Date.parse(date+'T00:00:00Z'))).toHaveLength(0);
});
it('compares whole stays even when a price crosses the original cap, excluding other properties and room types',()=>{
  const message=(offer:HotelChoice['offer'])=>watchMessage({i:1,hotel},[{results:[],hotels:[{query:{...hotel.query,maxNight:null},offers:[offer],checkedAt,notices:[]}]}],now);
  expect(message({...hotel.offer,total:740,nightly:370})).toContain('涨 ¥140，超过原房价上限');
  expect(message({...hotel.offer,url:'https://hk.trip.com/hotels/detail/?hotelId=2'})).toContain('暂无');
  expect(message({...hotel.offer,detail:'商务套房'})).toContain('暂无');
});
