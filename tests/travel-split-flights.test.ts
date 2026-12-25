import {expect,it,vi} from 'vitest';
import {separateFlightTickets,transferHubs} from '../src/server/travel/split-flights';
import {checkSplit} from '../src/shared/trip-split';
import type {ServiceOffer,TravelQuery} from '../src/shared/trip-services';

const q:TravelQuery={from:'成都天府国际机场',to:'KIX',mode:'飞机',date:'2099-01-30',people:4,bag:true};
const link=(id:string)=>'https://router.feizhu.com/multi/webview?url=https%3A%2F%2Frouter.feizhu.com%2Fws%2F'+id;
const a:ServiceOffer={date:q.date,number:'XY123',operator:'测试航空',depart:'12:30',arrive:'15:20',days:0,via:'直达',seat:'经济舱',
  from:'TFU T2',to:'PVG T2',fromZone:'Asia/Shanghai',toZone:'Asia/Shanghai',source:'飞猪',price:440,url:link('first')};
const b:ServiceOffer={...a,number:'XY456',from:'PVG T2',to:'KIX T1',toZone:'Asia/Tokyo',depart:'19:05',arrive:'22:00',
  source:'TourMind',price:2751.1,url:'https://www.google.com/travel/flights?q=test',taxIncluded:true};

it('checks the segment sum and elapsed minutes independently of client time zone or terminal',()=>{
  const pair=checkSplit(q,[a,b]);
  expect(pair).toMatchObject({price:3191.1,minutes:510,wait:225,overnight:false,change:false,hub:'PVG',legs:[a,b]});
  expect(checkSplit(q,[a,{...b,from:'PVG T1',date:'2099-01-31',depart:'06:15',arrive:'09:25'}])).toMatchObject({days:1,change:true,overnight:true});
  expect(checkSplit({...q,bag:false},[a,{...b,depart:'18:25'}])).toBeDefined();
  expect(checkSplit(q,[a,{...b,depart:'18:25'}])).toBeUndefined();
});
it('excludes changed airports, dates, inaccessible links, missing fares and impossible transfers',()=>{
  for(const change of [{price:null},{price:0},{from:'SHA'},{to:'ITM'},{toZone:'Asia/Shanghai'},{date:'2099-01-31'},
    {depart:'13:30'},{via:'中转'},{url:'https://example.test/'},{fromZone:undefined},{source:'无名'}])
    expect(checkSplit(q,[a,{...b,...change}])).toBeUndefined();
  expect(checkSplit({...q,from:'TFU T1'},[a,b])).toBeUndefined();
  expect(checkSplit({...q,to:'KIX T2'},[a,b])).toBeUndefined();
  expect(checkSplit({...q,date:'2099-01-29'},[a,b])).toBeUndefined();
  expect(checkSplit(q,[a,b],Date.parse('2099-01-30T04:30:00Z'))).toBeUndefined();
});
it('selects only a limited number of candidate hubs and never changes airports to complete a trip',()=>{
  expect(transferHubs(q)).toEqual(['PVG','HKG']);
  expect(transferHubs({...q,from:'上海虹桥机场'})).not.toContain('PVG');
  expect(transferHubs({...q,from:'成都',to:'双流机场'})).toEqual([]);
  expect(transferHubs({...q,from:'LHR',to:'JFK'})).toHaveLength(2);
  expect(transferHubs({...q,from:'东京',to:'大阪'})).toHaveLength(0);
});
it('does not retry rejected providers on other legs or present them as a separate ticket',async()=>{
  const blocked=vi.fn().mockRejectedValue(Object.assign(Error(),{httpStatus:429}));
  const good=vi.fn(async(part:TravelQuery)=>part.to==='PVG'?[a]:part.from==='PVG'?[b]:[]);
  const result=await separateFlightTickets(q,new AbortController().signal,[blocked,good]);
  expect(blocked).toHaveBeenCalledTimes(1);
  expect(result.pairs).toEqual([[a,b]]);
  expect(result.failed).toBe(true);
  expect(good).toHaveBeenCalledTimes(3);
});
