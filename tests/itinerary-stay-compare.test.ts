import {transferKey,type TripPlan} from '../src/shared/trip-plan';
import {transferQuery} from '../src/shared/trip-services';
import {withTravelSettings} from '../src/server/travel/source-context';
import {lookupTransfers} from '../src/server/travel/transit';
import {blankPlan,newLeg} from '../src/client/itinerary/planning';
import {applyTransfers,transferFor} from '../src/client/itinerary/transfer-plans';
import {fetchTransfers,transferId} from '../src/client/itinerary/transfer-queries';
import {beforeEach,expect,it,vi} from 'vitest';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {HotelChannels} from '../src/client/itinerary/HotelChoices';
import {hotelChoice,hotelOffer,type HotelOffer,type HotelQuery} from '../src/shared/trip-hotels';
import {matchesArea,rankedHotels} from '../src/client/itinerary/stays';
import {comparableHotelRates,hotelComparison,hotelDisplayName,hotelTerms} from '../src/client/itinerary/hotel-comparison';
import {publicPage} from '../src/server/travel/public-page';
import {hotels} from '../src/server/travel/hotels';
import {tourmindPost} from '../src/server/travel/tourmind';
import {tourmindChannels} from '../src/server/travel/tourmind-hotels';

vi.mock('../src/server/travel/public-page.js',()=>({publicPage:vi.fn()}));
vi.mock('../src/server/travel/tourmind.js',()=>({tourmindPost:vi.fn(),tourmindEnabled:()=>true}));
vi.mock('../src/server/travel/currency-rate.js',()=>({currencyRate:async()=>({rate:7,asOf:'2027-01-02'})}));
const fetchPage=vi.mocked(publicPage),post=vi.mocked(tourmindPost),signal=new AbortController().signal;
const q:HotelQuery={city:'上海',checkIn:'2099-01-19',checkOut:'2099-01-22',rooms:1,people:2,maxNight:500};
const conditions={address:'黄浦区中山东一路18号',room:'高级双床房',bed:'2 张单人床',breakfasts:2,cancellation:'nonrefundable' as const};
const a:HotelOffer={name:'上海外灘酒店（人民廣場店）',source:'Trip.com',total:990,nightly:330,kind:'exact',
  url:'https://hk.trip.com/hotels/',taxIncluded:true,terms:conditions};
const b:HotelOffer={...a,name:'上海外滩酒店(人民广场店)',source:'乙平台',total:1200,nightly:400,url:'https://www.google.com/travel/hotels'};
const product={max_occupancy:2,meal_type:'2',meal_count:0,cancellation_policy:{
  type:'free_cancel_before_deadline',free_cancel_deadline:'2099-01-16T12:00:00+08:00'},
  rate:{currency:'CNY',total_price:1230,per_night_price:410,is_on_request:false}};
const channel={source_type:'ota',source_name:'Agoda',total_price:197,currency:'USD',booking_url:'https://untrusted.invalid/?token=secret'};
const response={hotel_id:'17',check_in_date:q.checkIn,check_out_date:q.checkOut,room_count:1,adults:2,children:0,child_ages:[],
  nights:3,comparison_currency:'USD',price_basis:'stay_total',status:'ok',offers:[
    channel,{...channel,total_price:196},{...channel,source_name:'Booking',total_price:215},
    {...channel,currency:'EUR',source_name:'Other'},{...channel,source_type:'official',source_name:'Official'},
  ]};
beforeEach(()=>{
  post.mockReset();fetchPage.mockReset().mockResolvedValue('');
});

it('shows differences only for comparable, tax inclusive, same branch whole-stay rates',()=>{
  expect(hotelDisplayName(a)).toBe(hotelDisplayName(b));
  expect(comparableHotelRates(q,[b,a])).toBe(true);
  expect(hotelComparison(q,[b,a])).toContain('Trip.com 比 乙平台 整段低 ¥210');
  expect(hotelComparison(q,[a])).toBeUndefined();
  const invalid:HotelOffer[]=[
    {...b,source:a.source},{...b,total:800},{...b,name:'上海外滩酒店(另一家店)'},{...b,terms:undefined},
    {...b,kind:'reference',total:undefined},{...b,taxIncluded:undefined},
    ...[{room:'双床房'},{bed:'一张床'},{breakfasts:undefined},{breakfasts:1},{address:'其他路8号'},
      {cancellation:'freeUnspecified' as const}].map(x=>({...b,terms:{...conditions,...x}})),
  ];
  for(const o of invalid)expect(comparableHotelRates(q,[a,o])).toBe(false);
  expect(hotelComparison(q,[a,invalid[4]])).toContain('起价');
  expect(hotelComparison(q,[a,invalid[5]])).toContain('税费待核');
  expect(hotelChoice.safeParse({query:q,offer:{...a,terms:undefined},checkedAt:new Date().toISOString()}).success).toBe(true);
  expect(hotelOffer.safeParse({...a,terms:{...conditions,rateCode:'transient'}}).success).toBe(false);
});

it('matches Bund position tags, including traditional forms and alternate zone fields, without false positives from room names',async()=>{
  const room={summary:{type:'saleRoom',saleRoomName:'外灘江景房',roomQuantity:1,isHourRoom:false},
    statusInfo:{checkIn:'20990119',checkOut:'20990122'},guestInfo:{adultCount:2,childCount:0},
    priceInfo:{currency:'CNY',isHiddenPrice:false,priceExplanation:'總額：CNY990\n1間 x 3晚（連稅及附加費）'},
    priceInfoLayer:{payInfo:{roomQuantityDays:{title:'1間 x 3晚'},total:{content:'CNY990.00'}}},
    bedInfo:{contentList:['1張大床']},roomTags:{advantageTags:[{tagTitle:'免費取消'},{tagTitle:'含2份早餐'}]}};
  const cards=['外灘核心區','北外灘','靜安寺'].map((area,i)=>({
    hotelInfo:{summary:{hotelId:String(12+i)},nameInfo:{name:a.name},statusInfo:{status:1},positionInfo:{
      cityId:2,address:'人民廣場',zoneNames:[area]}},roomInfo:[room]}));
  const data={searchBarData:{destinationInfo:{cityId:2},calendarInfo:{checkIn:q.checkIn,checkOut:q.checkOut,nights:3},
    guestInfo:{adultsNum:2,roomsNum:1,childNum:0}},initListData:{hotelList:cards}};
  fetchPage.mockImplementation(async url=>url.startsWith('https://hk.trip.com/')?
    '<script>self.__next_f.push('+JSON.stringify([1,'Jb:'+JSON.stringify([['$','@d',null,data]])])+')</script>':'');
  const result=await hotels(q,signal);
  expect(result.offers).toHaveLength(3);
  const matching=rankedHotels(result,'上海外滩');
  expect(matching).toHaveLength(1);
  expect(matching[0].terms?.propertyId).toBe('12');
  expect(hotelTerms(matching[0])).toContain('1张大床 · 每间含 2 份早餐 · 可免费取消，截止时间待核');
  expect(result.offers.some(o=>matchesArea(o,'静安寺'))).toBe(true);
  expect(matchesArea({...a,terms:{address:'Shijō, Kyoto'}},'四条')).toBe(true);
});

function mockSupplier(available=true){
  post.mockImplementation(async op=>{
    if(op==='search_location')return {ok:true,data:{
      regions:[{region_id:45,name_cn:'上海',region_type:'City',country:'China'}],
      hotels:[{hotel_id:'17',name_cn:b.name,country:'China',region_id:45,address:'人民广场街道3号'}],
    }};
    if(op==='query_ota_hotel_rates'){
      if(!available)throw Error('timeout');
      return {ok:true,data:response};
    }
    if(op==='batch_query_room_rates')return {ok:true,data:{results:[{
      ok:true,hotel_id:17,data:{room_types:[{name:'Twin',name_cn:'双床房',products:[product]}]},
    }]}};
    throw Error('Unexpected operation');
  });
}

it('shows separate same-property OTA prices while retaining the direct room, meal, deadline and occupancy',async()=>{
  mockSupplier();
  const r=await hotels(q,signal);
  expect(r.offers).toHaveLength(1);
  expect(r.offers[0]).toMatchObject({total:1230,terms:{propertyId:'17',room:'双床房',breakfasts:2,
    deadline:'2099-01-16T12:00:00+08:00'}});
  expect(post.mock.calls.find(x=>x[0]==='query_ota_hotel_rates')?.[1]).toEqual({
    hotel_id:'17',check_in_date:q.checkIn,check_out_date:q.checkOut,room_count:1,adults:2,children:0,
  });
  expect(hotelTerms(r.offers[0])).toContain('2099-01-16 12:00:00+08:00 前免费取消');
  expect(matchesArea(r.offers[0],'人民广场')).toBe(true);
  expect(r.channels).toMatchObject({propertyId:'17',currency:'USD',prices:[{source:'Agoda',total:196},{source:'Booking',total:215}],conversion:{rate:7}});
  expect(JSON.stringify(r)).not.toContain('secret');
  const markup=renderToStaticMarkup(createElement(HotelChannels,{group:r,offers:r.offers}));
  for(const expected of ['USD 196','Agoda','Booking','¥1,372','不计入预算'])expect(markup).toContain(expected);
  expect(markup).not.toContain('href=');
  expect(renderToStaticMarkup(createElement(HotelChannels,{group:r,offers:[a]}))).toBe('');
  const stale={...r,checkedAt:new Date(Date.now()-20*60_000).toISOString()};
  expect(renderToStaticMarkup(createElement(HotelChannels,{group:stale,offers:r.offers}))).toBe('');
  expect(hotelChoice.safeParse({query:q,offer:r.offers[0],checkedAt:r.checkedAt}).success).toBe(true);
});

it('never compares altered dates, hotel IDs, party sizes or multi-room rates, and keeps direct prices on timeouts',async()=>{
  expect(await tourmindChannels({...q,rooms:2},'17',signal)).toBeUndefined();
  expect(await tourmindChannels({...q,people:16},'17',signal)).toBeUndefined();
  expect(post).not.toHaveBeenCalled();
  for(const change of [{hotel_id:18},{check_in_date:'2099-01-21'},{adults:1},{nights:2}]){
    post.mockResolvedValueOnce({ok:true,data:{...response,...change}});
    expect(await tourmindChannels(q,'17',signal)).toBeUndefined();
  }
  mockSupplier(false);
  const direct=await hotels(q,signal);
  expect(direct.offers[0].total).toBe(1230);
  expect(direct.channels).toBeUndefined();
});

it('hides reference channels if the matching property is over budget',async()=>{
  mockSupplier();
  const r=await hotels({...q,maxNight:390},signal);
  expect(r.channels).toBeUndefined();
  expect(r.offers).toHaveLength(0);
});

it('keeps the primary price and cancels a slow optional channel lookup promptly',async()=>{
  vi.useFakeTimers();
  try{
    mockSupplier();
    const normal=post.getMockImplementation()!;
    let secondary:AbortSignal|undefined;
    post.mockImplementation(async(op,body,signal)=>{
      if(op!=='query_ota_hotel_rates')return normal(op,body,signal);
      secondary=signal;
      return new Promise<never>((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));
    });
    const pending=hotels(q,signal);
    await vi.advanceTimersByTimeAsync(810);
    expect(secondary?.aborted).toBe(true);
    const result=await pending;
    expect(result.offers[0].total).toBe(1230);
    expect(result.channels).toBeUndefined();
  }finally{vi.useRealTimers();}
});

const branch='阿勒泰温州大酒店(将军山团结路店)',door='团结路10区242栋';
function trip(address:string,name=branch):TripPlan{
  const {people,...lodging}={...q,city:'阿勒泰'};
  const hotel={query:{...lodging,people},checkedAt:new Date().toISOString(),offer:{...a,name,source:'TourMind',
    terms:{propertyId:'17',address},url:'https://www.google.com/travel/hotels?q=Altay'}};
  const stay='阿勒泰市区酒店',airport='阿勒泰机场';
  return {...blankPlan(q.checkIn),people,origin:airport,legs:[
    {...newLeg(stay),mode:'打车',travel:30},
    {...newLeg(stay),mode:'住宿',hotel,lodging,travel:0,until:q.checkOut+'T09:00'},
    {...newLeg(airport),mode:'打车',travel:30},
  ]};
}

it('binds public street evidence to eligible hotel legs only, invalidating changed same-name transfers',()=>{
  const p=trip(door),other=trip('团结路98号');
  const start=transferFor(p,0,'高德')!,end=transferFor(p,2,'高德')!;
  expect(start).toMatchObject({to:branch,toHotel:door});
  expect(end).toMatchObject({from:branch,fromHotel:door});
  expect(transferQuery.safeParse(start).success).toBe(true);
  expect(transferFor(p,0,'百度')?.toHotel).toBeUndefined();
  expect(transferFor(p,0)?.toHotel).toBeUndefined();
  expect(transferKey(p,0,'')).not.toBe(transferKey(other,0,''));
  expect(transferId(start)).not.toBe(transferId(transferFor(other,0,'高德')!));
  const r={results:[],transfers:[{...start,minutes:20,fare:32,checkedAt:new Date().toISOString(),detail:'高德估价'}]};
  expect(applyTransfers(p,r).legs[0].estimate).toBe(32);
  expect(applyTransfers(other,r).legs[0].estimate).toBeNull();
  for(const address of ['陈某 13900000000','团结路','团结路98号1单元201室','团结路附近99号'])
    expect(transferFor(trip(address),0,'高德')?.toHotel).toBeUndefined();
  p.legs[0].dropoff='用户选点';
  expect(transferFor(p,0,'高德')?.toHotel).toBeUndefined();
  p.legs[1].hotel!.offer.source='自填';
  expect(transferFor(p,2,'高德')?.fromHotel).toBeUndefined();
});

it('resolves verified hotel buildings locally, separating duplicate names, wrong doors and truncated lists',async()=>{
  const area={cityname:'阿勒泰地区',citycode:'0906',adname:'阿勒泰市',adcode:'654301'};
  const airport={...area,name:'阿勒泰雪都机场',typecode:'150104',location:'88.089479,47.752192'};
  const lodging={...area,name:'温州大酒店',typecode:'100100',address:door,location:'88.131812,47.838842'};
  function fixture(hotels:typeof lodging[],count=hotels.length){
    fetchPage.mockImplementation(async url=>{
      const {pathname,searchParams}=new URL(url);
      if(pathname.endsWith('place/text')){
        const hotel=searchParams.get('keywords')!=='阿勒泰机场';
        return JSON.stringify({status:'1',pois:hotel?hotels:[airport],count:String(hotel?count:1)});
      }
      if(pathname.endsWith('driving'))return JSON.stringify({status:'1',route:{taxi_cost:25,paths:[{duration:960}]}});
      throw Error('unexpected query');
    });
  }
  const p=trip(door),a=transferFor(p,0,'高德')!,b=transferFor(p,2,'高德')!;
  const run=(...queries:typeof a[])=>withTravelSettings({CLOUSTRA_MAP_PROVIDER:'amap',CLOUSTRA_AMAP_KEY:'test'},()=>
    lookupTransfers(queries,signal,'2026-12-15'));
  fixture([lodging]);
  const result=await run(a,b,{...a,toHotel:'团结路8号'});
  expect(result.transfers).toHaveLength(2);
  expect(result.transferIssues?.[0].candidates).toEqual(['阿勒泰市温州大酒店']);
  expect(fetchPage.mock.calls.some(([url])=>decodeURIComponent(url).includes(door))).toBe(false);
  fixture([lodging,lodging]);
  expect((await run(a)).transfers).toHaveLength(0);
  fixture([{...lodging,name:'温州大酒店(机场店)'},{...lodging,adcode:'654321'},{...lodging,address:'团结路10区2420栋'}]);
  expect((await run(a)).transfers).toHaveLength(0);
  fixture([lodging],2);
  expect((await run(a)).transfers).toHaveLength(0);
  const shorter=trip('东风路2区蓝湾美食城将军城3期10栋1室','喆啡酒店(阿勒泰雪都不夜城蓝湾美食城店)');
  fixture([{...lodging,name:'喆啡酒店(阿勒泰市雪都不夜城店)',address:'东风路2区蓝湾美食城将军城3期10栋'}]);
  expect((await run(transferFor(shorter,0,'高德')!)).transfers).toHaveLength(1);
});


it('never submits address fields to a legacy host',async()=>{
  const t=transferFor(trip(door),0,'高德')!;
  const result=await fetchTransfers({mapSearch:true,serviceSearch:true,mapProvider:'高德',revision:1,archive:'abc',sources:[],entries:[]},[t],signal);
  expect(result.transferIssues?.[0].reason).toContain('当前主机无法核对酒店门牌');
});
