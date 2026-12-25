import {afterEach,expect,it,vi} from 'vitest';
import {changeStop,readStops,stopKey,stopLimit,stopList,stopName} from '../src/client/itinerary/saved-stops';
import {setAccountScope,setPairedRoomScope} from '../src/client/computer-scope';
import {blankPlan,newLeg} from '../src/client/itinerary/planning';
import {setHotel} from '../src/client/itinerary/stays';
import type {TripPlan} from '../src/shared/trip-plan';
const archive='a'.repeat(64);
afterEach(()=>{vi.unstubAllGlobals();setAccountScope(null);setPairedRoomScope(false);});
it('isolates explicitly saved places by host, archive and account and never exposes them in a shared room',()=>{
  const entries=new Map();
  vi.stubGlobal('window',new EventTarget());
  vi.stubGlobal('localStorage',{getItem:(k:string)=>entries.get(k)??null,setItem:(k:string,v:string)=>entries.set(k,v),removeItem:(k:string)=>entries.delete(k)});
  const key=stopKey(archive);
  expect(stopKey()).toBeUndefined();
  expect(changeStop(archive,key,'义乌市后宅街道','义乌市后宅街道办事处')).toBe(true);
  expect(stopList(readStops(key))).toEqual([{name:'义乌市后宅街道',place:'义乌市后宅街道办事处'}]);
  expect(stopList(readStops(stopKey('b'.repeat(64))))).toEqual([]);
  setAccountScope('11111111-1111-1111-1111-111111111111');
  expect(readStops(stopKey(archive))).toBeNull();
  expect(changeStop(archive,key,'义乌市后宅街道')).toBe(false);
  setPairedRoomScope(true);
  expect(stopKey(archive)).toBeUndefined();
  setPairedRoomScope(false);setAccountScope(null);
  expect(changeStop(archive,key,'义乌市后宅街道')).toBe(true);
  expect(entries.size).toBe(0);
  for(let i=0;i<=stopLimit;i++)changeStop(archive,key,'博物馆'+i,'东门');
  const list=stopList(readStops(key));
  expect(list).toHaveLength(stopLimit);
  expect(list[0].name).toBe('博物馆'+stopLimit);
  expect(stopList('not JSON')).toEqual([]);
});
it('does not learn generic hotel labels and preserves the branch and gate when simplifying',()=>{
  expect(stopName('杭州市区酒店')).toBe('');
  expect(stopName('杭州市区酒店','杭州鉑思灣酒店（湖濱店）')).toBe('杭州铂思湾酒店(湖滨店)');
  expect(stopName('杭州市区酒店','杭州鉑思灣酒店（湖濱店）')).not.toBe(stopName('杭州市区酒店','杭州鉑思灣酒店（南站店）'));
});
it('discards only the two old hotel pins when a different property replaces a selected branch',()=>{
  const query={city:'杭州',checkIn:'2099-12-22',checkOut:'2099-12-23',people:1,rooms:1,maxNight:500};
  const offer={source:'Trip.com',name:'杭州酒店（南站店）',url:'https://hk.trip.com/hotels/',kind:'exact' as const,nightly:200,total:200};
  const checkedAt=new Date().toISOString(),group={query,offers:[offer],notices:[],checkedAt};
  const p:TripPlan={...blankPlan(query.checkIn),origin:'杭州东站',legs:[
    {...newLeg('杭州市区酒店'),mode:'打车',pickup:'杭州东站东门',dropoff:'旧酒店西门'},
    {...newLeg('杭州市区酒店'),mode:'住宿',hotel:{query,offer,checkedAt}},
    {...newLeg('杭州东站'),mode:'打车',pickup:'旧酒店东门',dropoff:'杭州东站西门'},
  ]};
  expect(setHotel(p,1,group,offer).legs[0].dropoff).toBe('旧酒店西门');
  const result=setHotel(p,1,group,{...offer,name:'杭州酒店（火车东站店）'}).legs;
  expect(result[0].pickup).toBe('杭州东站东门');
  expect(result[2].dropoff).toBe('杭州东站西门');
  expect([result[0].dropoff,result[2].pickup]).toEqual([undefined,undefined]);
});
