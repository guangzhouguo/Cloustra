import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {hotelCity,hotels} from '../src/server/travel/hotels';
import {publicPage} from '../src/server/travel/public-page';
import {hotelTotal,lodgingKey,type HotelQuery,type HotelResult} from '../src/shared/trip-hotels';
import {schedulePlan,tripPlan,type TripPlan} from '../src/shared/trip-plan';
import {blankPlan,newLeg} from '../src/client/itinerary/planning';
import {describeRoute} from '../src/client/itinerary/service-plans';
import {addHotels,alignStays,hotelQueries,prepareStays,roomSettings,setHotel} from '../src/client/itinerary/stays';

vi.mock('../src/server/travel/public-page.js',()=>({publicPage:vi.fn()}));
const get=vi.mocked(publicPage),signal=new AbortController().signal;
const q:HotelQuery={city:'拉萨',checkIn:'2027-01-08',checkOut:'2027-02-15',rooms:2,people:4,maxNight:500};
const example='平措康桑观景酒店(布达拉宫店)';
function card(){
  return {
    hotelInfo:{summary:{hotelId:'1446368'},statusInfo:{status:1},nameInfo:{name:'平措康桑觀景酒店（布達拉宮店）'},positionInfo:{cityId:41}},
    roomInfo:[{summary:{type:'saleRoom',saleRoomName:'观景大床房',roomQuantity:2,isHourRoom:false},
      statusInfo:{checkIn:'20270108',checkOut:'20270215'},guestInfo:{adultCount:2,childCount:0},
      priceInfo:{currency:'CNY',price:269,isHiddenPrice:false,priceExplanation:'總額：CNY21,680\n2間 x 38晚（連稅及附加費）'},
      priceInfoLayer:{payInfo:{roomQuantityDays:{title:'2間 x 38晚'},total:{content:'CNY21,680.00'}}}}],
  };
}
function tripData(){
  return {searchBarData:{
    destinationInfo:{cityId:41},calendarInfo:{checkIn:q.checkIn,checkOut:q.checkOut,nights:38},
    guestInfo:{roomsNum:2,adultsNum:4,childNum:0},
  },initListData:{hotelList:[card()]}};
}
function tripHtml(data=tripData()){
  const stream='Jb:'+JSON.stringify([['$','@d',null,data],false])+'\n';
  return '<script>throw Error("not executable")</script><script>self.__next_f.push('+JSON.stringify([1,stream])+')</script>';
}
function lyHtml(){
  const item={'@type':'Hotel',name:example,address:{addressCountry:'CN',addressLocality:'拉萨市'},
    offers:{'@type':'Offer',price:333,priceCurrency:'CNY',priceValidUntil:q.checkOut,
      url:'https://m.elong.com/hotel/hoteldetail?hotelId=02601002',
      priceSpecification:{price:333,priceCurrency:'CNY',description:'最低房型单晚起价，含税',valueAddedTaxIncluded:true}}};
  const schema={'@type':'ItemList',itemListElement:[{item}]};
  return '<input value="'+q.checkIn+'" type="date"><input value="'+q.checkOut+'" type="date">'+
    '<script type="application/ld+json">'+JSON.stringify(schema)+'</script>';
}
function provide(trip=tripHtml(),ly=lyHtml(),google=''){
  get.mockImplementation(async href=>{
    const host=new URL(href).hostname;
    if(host==='hk.trip.com')return trip;
    if(host==='m.ly.com')return ly;
    if(host==='serpapi.com')return google;
    throw Error('unexpected network origin');
  });
}
beforeEach(()=>{
  vi.useFakeTimers({toFake:['Date']});
  vi.setSystemTime(new Date('2026-12-14T04:30:00Z'));
  vi.stubEnv('CLOUSTRA_SERPAPI_KEY',undefined);
  provide();
});
afterEach(()=>{vi.useRealTimers();vi.unstubAllEnvs();get.mockReset();});

function stayPlan():TripPlan{
  const {people,...lodging}=q;
  return {...blankPlan(q.checkIn),origin:q.city,people,legs:[
    {...newLeg('拉萨市区酒店'),mode:'住宿',travel:0,until:q.checkOut+'T09:00',lodging},
  ]};
}

it('revises explicit room counts and nightly caps without treating a unit price or whole budget as a new constraint',()=>{
  const plan=stayPlan();
  expect(prepareStays(plan,'订一个房间，450元/间/晚').legs[0].lodging).toMatchObject({rooms:1,maxNight:450});
  expect(prepareStays(plan,'改订三间房，住宿总预算30000元').legs[0].lodging).toMatchObject({rooms:3,maxNight:500});
  expect(prepareStays(plan,'四人一人一间，单间限价399.50元').legs[0].lodging).toMatchObject({rooms:4,maxNight:399.5});
  expect(roomSettings('四人，住一间每晚不超过450元',4)).toEqual({rooms:1,maxNight:450});
  expect(roomSettings('五个人，两人住一间，450元/间/晚',5)).toEqual({rooms:3,maxNight:450});
  expect(roomSettings('四人，一个房间日均房间价格别超过500',4)).toEqual({rooms:2,maxNight:500});
  plan.legs[0].lodging!.rooms=3;
  expect(prepareStays(plan,'一间房日均不超过480元').legs[0].lodging).toMatchObject({rooms:3,maxNight:480});
});

it('includes new local arrival dates after six previously searched stays, with a maximum of six new searches per batch',()=>{
  const routes=Array.from({length:13},(_,i)=>{
    const plan=stayPlan();
    plan.date='2027-01-'+String(8+i).padStart(2,'0');
    return describeRoute(alignStays(plan,[0]));
  });
  const seen=new Set(hotelQueries(routes).map(lodgingKey));
  expect(seen.size).toBe(6);
  const next=hotelQueries(routes,seen);
  expect(next.map(r=>r.checkIn)).toEqual(['2027-01-14','2027-01-15','2027-01-16','2027-01-17','2027-01-18','2027-01-19']);
  expect(next[0]).toMatchObject({rooms:2,people:4,maxNight:500,checkOut:q.checkOut});
});

it('rechecks an inferred return date and drops old room totals, preserving stays with explicit dates',()=>{
  const plan=stayPlan();
  const result=stayGroup();
  const selected=setHotel(plan,0,result,result.offers[0]);
  selected.legs[0].until='2027-02-13T08:00';
  expect(alignStays(selected).legs[0].hotel).toBeDefined();
  const moved=alignStays(selected,[0]);
  expect(moved.legs[0].lodging?.checkOut).toBe('2027-02-13');
  expect(addHotels(moved,{results:[],hotels:[result]}).plan.legs[0].hotel).toBeUndefined();
  expect(schedulePlan(moved).subtotal).toBe(0);
  const updated=stayGroup();
  updated.query={...q,checkOut:'2027-02-13'};
  updated.offers[0].total=21600;
  expect(schedulePlan(addHotels(moved,{results:[],hotels:[result,updated]}).plan).subtotal).toBe(21600);
});

function stayGroup():HotelResult{
  return {query:q,checkedAt:new Date().toISOString(),notices:[],offers:[
    {name:example,source:'Trip.com',url:'https://hk.trip.com/hotels/',kind:'exact',nightly:300,total:22800},
  ]};
}

it('falls back from an inconsistent whole-stay quote and does not retain a price after the provider stops confirming it',()=>{
  const group=stayGroup();
  group.offers.unshift({...group.offers[0],name:'错误总价',nightly:180,total:180});
  const {plan}=addHotels(stayPlan(),{results:[],hotels:[group]});
  expect(plan.legs[0].hotel?.offer.name).toBe(example);
  expect(tripPlan.safeParse(plan).success).toBe(true);
  expect(schedulePlan(plan).subtotal).toBe(22800);
  const expired={...group,checkedAt:new Date(Date.now()-16*60_000).toISOString()};
  const stale=addHotels(plan,{results:[],hotels:[expired]});
  expect(stale.plan.legs[0].hotel).toBeUndefined();
  expect(stale.notes.join('')).toContain('过期');
  const missing=addHotels(plan,{results:[],hotels:[{...group,offers:[]}]});
  expect(schedulePlan(missing.plan).missing).toBe(1);
});

it('checks 38 nights and two rooms against the tax-inclusive total and links the requested hotel and party',async()=>{
  const {offers}=await hotels(q,signal);
  expect(offers).toHaveLength(2);
  expect(offers[0]).toMatchObject({source:'Trip.com',kind:'exact',total:21680,nightly:285.26});
  expect(hotelTotal(q,offers[0])).toBe(21680);
  const buy=new URL(offers[0].url);
  expect(buy.origin+buy.pathname).toBe('https://hk.trip.com/hotels/detail/');
  expect(Object.fromEntries(buy.searchParams)).toMatchObject({
    hotelId:'1446368',checkin:q.checkIn,checkout:q.checkOut,adult:'4',roomquantity:'2',curr:'CNY',
  });
  expect(offers[1]).toMatchObject({name:example,source:'同程旅行',kind:'reference',nightly:333});
  expect(offers[1].total).toBeUndefined();
  expect(offers[1].detail).toContain('未确认');
  const urls=get.mock.calls.map(([url])=>new URL(url));
  expect(urls).toHaveLength(2);
  expect(Object.fromEntries(urls[0].searchParams)).toMatchObject({city:'41',checkin:q.checkIn,checkout:q.checkOut,adult:'4',roomQuantity:'2'});
  expect(urls[1].pathname).toBe('/travel/hotel/346');
  expect(Object.fromEntries(urls[1].searchParams)).toEqual({checkIn:q.checkIn,checkOut:q.checkOut});
});

it('skips rows with conflicting stay, city, occupancy, availability, currency, hidden rates or tax-inclusive totals',async()=>{
  for(const mutate of [
    (t:ReturnType<typeof tripData>)=>t.searchBarData.guestInfo.roomsNum=1,
    (t:ReturnType<typeof tripData>)=>t.searchBarData.guestInfo.adultsNum=2,
    (t:ReturnType<typeof tripData>)=>t.searchBarData.calendarInfo.nights=37,
    (t:ReturnType<typeof tripData>)=>t.searchBarData.calendarInfo.checkOut='2027-02-16',
    (t:ReturnType<typeof tripData>)=>t.initListData.hotelList[0].hotelInfo.positionInfo.cityId=4,
    (t:ReturnType<typeof tripData>)=>t.initListData.hotelList[0].hotelInfo.statusInfo.status=0,
    (t:ReturnType<typeof tripData>)=>t.initListData.hotelList[0].roomInfo[0].summary.roomQuantity=1,
    (t:ReturnType<typeof tripData>)=>t.initListData.hotelList[0].roomInfo[0].statusInfo.checkIn='20270109',
    (t:ReturnType<typeof tripData>)=>t.initListData.hotelList[0].roomInfo[0].priceInfo.currency='HKD',
    (t:ReturnType<typeof tripData>)=>t.initListData.hotelList[0].roomInfo[0].priceInfo.isHiddenPrice=true,
    (t:ReturnType<typeof tripData>)=>t.initListData.hotelList[0].roomInfo[0].priceInfoLayer.payInfo.total.content='CNY800',
  ]){
    const data=tripData();mutate(data);provide(tripHtml(data));
    const result=await hotels(q,signal);
    expect(result.offers).toMatchObject([{kind:'reference'}]);
    expect(result.notices.join('')).toContain('Trip.com');
  }
});

it('到店另收的金额与整段含税总额相符时仅记一次，存在其他收费提示则保留待核状态',async()=>{
  const data=tripData(),room=data.initListData.hotelList[0].roomInfo[0];
  const total=room.priceInfoLayer.payInfo.total;
  Object.assign(total,{content:'CNY21,679.70',contentBottom:[{title:'額外需於酒店支付 CNY0.1'},{title:'額外需於酒店支付 CNY0.20'}]});
  // The whole-yuan caption also matches the amount before the extra fee.
  provide(tripHtml(data),'');
  expect((await hotels(q,signal)).offers).toEqual([]);
  room.priceInfo.priceExplanation=room.priceInfo.priceExplanation.replace('21,680','21,680.00');
  provide(tripHtml(data),'');
  const [quote]=(await hotels(q,signal)).offers;
  expect(quote).toMatchObject({taxIncluded:true,kind:'exact',total:21680});
  expect(quote.detail).toContain('其中 ¥0.3 需到店支付');
  room.priceInfo.priceExplanation+='\n或需額外收費';
  provide(tripHtml(data),'');
  const [warn]=(await hotels(q,signal)).offers;
  expect(warn.total).toBe(21680);
  expect(warn.taxIncluded).toBeUndefined();
  total.content='CNY21,679.69';
  provide(tripHtml(data),'');
  expect((await hotels(q,signal)).offers).toEqual([]);
});

it('同程酒店只声明含增值税时其余附加费仍待核，未含增值税时记录为未含税',async()=>{
  provide('',lyHtml());
  const [hotel]=(await hotels(q,signal)).offers;
  expect(hotel.detail).toContain('含增值税，其他费用待核');
  expect(hotel.taxIncluded).toBeUndefined();
  provide('',lyHtml().replace('，含税','').replace('TaxIncluded":true','TaxIncluded":false'));
  expect((await hotels(q,signal)).offers).toMatchObject([{kind:'reference',taxIncluded:false}]);
});

it('keeps public starting rates distinct and rejects altered dates, invalid links, mismatched cities and currencies',async()=>{
  for(const changed of [lyHtml().replace(q.checkIn,'2027-02-03'),lyHtml().replace('m.elong.com','m.elong.com.evil.example'),
    lyHtml().replace('拉萨市','重庆市'),lyHtml().replace('CNY','USD'),lyHtml().replace('333','0')]){
    provide(tripHtml(),changed);
    expect((await hotels(q,signal)).offers).toMatchObject([{kind:'exact'}]);
  }
});

it('keeps both sellers of the same hotel adjacent, deduplicates hotel IDs and applies the per-room cap',async()=>{
  const data=tripData(),cheaper=card();
  cheaper.hotelInfo.nameInfo.name='另一家酒店';cheaper.hotelInfo.summary.hotelId='210';
  cheaper.roomInfo[0].priceInfo.priceExplanation='總額：CNY15,200\n2間 x 38晚（連稅及附加費）';
  cheaper.roomInfo[0].priceInfoLayer.payInfo.total.content='CNY15,200.00';
  data.initListData.hotelList.unshift(cheaper,card());
  provide(tripHtml(data));
  expect((await hotels(q,signal)).offers.map(o=>o.nightly)).toEqual([285.26,333,200]);
  expect((await hotels({...q,maxNight:250},signal)).offers.map(o=>o.nightly)).toEqual([200]);
  const none=await hotels({...q,maxNight:80},signal);
  expect(none.offers).toEqual([]);
  expect(none.notices.join('')).toContain('限价');
});

it('never sends the local address and skips unsupported input, invalid parties and past dates',async()=>{
  expect(hotelCity('西藏自治区拉萨市八廓街附近酒店')).toBe('拉萨');
  expect(hotelCity('重庆江北国际机场')).toBe('重庆');
  expect(hotelCity('重庆江北')).toBe('重庆');
  expect(hotelCity('拉萨贡嘎')).toBe('拉萨');
  expect(hotelCity('日本东京')).toBe('东京');
  for(const input of [{city:'未识别家庭地址'},{checkIn:'2026-12-12'},{rooms:5},{checkOut:q.checkIn}]){
    expect((await hotels({...q,...input},signal)).offers).toEqual([]);
  }
  expect(get).not.toHaveBeenCalled();
  await hotels({...q,city:'重庆市某街道私人住址110号'},signal);
  const urls=get.mock.calls.map(([s])=>new URL(s));
  expect(urls[0].searchParams.get('city')).toBe('4');
  expect(urls[1].pathname).toBe('/travel/hotel/394');
  expect(decodeURIComponent(JSON.stringify(urls))).not.toContain('私人');
});

it('uses authenticated Google Hotels totals only for a single room and never exposes the key or a provider-supplied link',async()=>{
  const key='secret-fixture';vi.stubEnv('CLOUSTRA_SERPAPI_KEY',key);
  const data={search_metadata:{status:'Success'},search_parameters:{engine:'google_hotels',q:'拉萨酒店',adults:2,
    check_in_date:q.checkIn,check_out_date:q.checkOut,currency:'CNY'},properties:[{type:'hotel',name:'测试酒店',link:'https://example.org/'+key,
    total_rate:{extracted_after_taxes_fees:11400}}]};
  provide('','',JSON.stringify(data));
  const result=await hotels({...q,rooms:1,people:2},signal);
  expect(result.offers).toMatchObject([{source:'Google Hotels',kind:'exact',total:11400,nightly:300}]);
  expect(new URL(result.offers[0].url).origin).toBe('https://www.google.com');
  expect(JSON.stringify(result)).not.toContain(key);
  const multi=await hotels(q,signal);
  expect(multi.offers).toMatchObject([{kind:'reference',nightly:300}]);
  expect(multi.offers[0].total).toBeUndefined();
  data.search_parameters.check_in_date='2027-01-09';
  provide('','',JSON.stringify(data));
  expect((await hotels(q,signal)).offers).toEqual([]);
});

it('preserves results if one site fails, redacts upstream errors and honours an aborted request',async()=>{
  get.mockRejectedValueOnce(Error('sensitive URL'));
  const result=await hotels(q,signal);
  expect(result.offers).toMatchObject([{source:'同程旅行'}]);
  expect(JSON.stringify(result)).not.toContain('sensitive');
  await expect(hotels(q,AbortSignal.abort())).rejects.toThrow();
});

it('checks the local stay day, queries international Trip.com only and includes separately payable tax',async()=>{
  vi.setSystemTime(new Date('2026-12-14T16:30:00Z'));
  const start='2026-12-14',end='2026-12-15';
  const data=tripData();
  data.searchBarData.calendarInfo={checkIn:start,checkOut:end,nights:1};
  data.searchBarData.guestInfo={roomsNum:1,adultsNum:2,childNum:0};
  data.searchBarData.destinationInfo.cityId=633;
  const hotel=data.initListData.hotelList[0];
  hotel.hotelInfo.positionInfo.cityId=633;
  hotel.hotelInfo.nameInfo.name='纽约示例酒店';
  const room=hotel.roomInfo[0];
  room.summary.roomQuantity=1;
  room.statusInfo={checkIn:'20261214',checkOut:'20261215'};
  room.priceInfo.priceExplanation='總額（連稅及附加費）：CNY1,485';
  room.priceInfoLayer.payInfo.roomQuantityDays.title='1間 x 1晚';
  Object.assign(room.priceInfoLayer.payInfo.total,{content:'CNY1,177.88',contentBottom:[{title:'額外需於酒店支付 CNY306.74 '}]});
  provide(tripHtml(data));
  const one={city:'纽约',checkIn:start,checkOut:end,people:2,rooms:1,maxNight:null};
  const ny=await hotels(one,signal);
  expect(ny.offers).toMatchObject([{nightly:1484.62,total:1484.62,detail:expect.stringContaining('¥306.74')}]);
  expect((await hotels({...one,city:'东京'},signal)).notices[0]).toContain('当地入住日期已过');
  expect(get).toHaveBeenCalledTimes(1);
  expect(new URL(get.mock.calls[0][0]).searchParams.get('city')).toBe('633');
});

it('supports common Asian, European, North American and Australian destinations and the Yiwu city subdistrict',async()=>{
  for(const city of ['东京','大阪','新加坡','曼谷','首尔','巴黎','伦敦','纽约','洛杉矶','悉尼','香港','义乌'])
    expect(hotelCity(city)).toBe(city);
  provide('',lyHtml().replace('"addressLocality":"拉萨市"','"addressLocality":"金华市","addressDistrict":"义乌市"'));
  expect((await hotels({...q,city:'义乌市'},signal)).offers).toMatchObject([{kind:'reference'}]);
  expect(new URL(get.mock.calls[1][0]).pathname).toBe('/travel/hotel/575');
});

it('uses the Kyoto city ID for legacy Shijo queries and keeps verified position tags and the exact 22 room-night total',async()=>{
  const stay={city:'京都四条',people:4,rooms:2,checkIn:'2027-01-30',checkOut:'2027-02-10',maxNight:null};
  const data=tripData(),hotel=data.initListData.hotelList[0],room=hotel.roomInfo[0];
  data.searchBarData.destinationInfo.cityId=734;
  data.searchBarData.calendarInfo={checkIn:stay.checkIn,checkOut:stay.checkOut,nights:11};
  Object.assign(hotel.hotelInfo.positionInfo,{cityId:734,address:'二條城',positionDescs:['二條城','四條']});
  hotel.hotelInfo.nameInfo.name='京都测试酒店';
  room.statusInfo={checkIn:'20270130',checkOut:'20270210'};
  room.priceInfo.priceExplanation='總額：CNY8,502\n2間 x 11晚（連稅及附加費）';
  room.priceInfoLayer.payInfo.roomQuantityDays.title='2間 x 11晚';
  room.priceInfoLayer.payInfo.total.content='CNY8,502.36';
  provide(tripHtml(data));
  const result=await hotels(stay,signal);
  expect(result.query).toEqual(stay);
  expect(result.offers).toMatchObject([{source:'Trip.com',total:8502.36,nightly:386.47,kind:'exact',detail:expect.stringMatching(/^二條城 \/ 四條 · /u)}]);
  expect(hotelTotal(stay,result.offers[0])).toBe(8502.36);
  const url=new URL(get.mock.calls[0][0]);
  expect(Object.fromEntries(url.searchParams)).toMatchObject({city:'734',checkin:stay.checkIn,checkout:stay.checkOut,adult:'4',roomQuantity:'2'});
  expect(decodeURIComponent(url.href)).not.toContain('四条');
  data.searchBarData.guestInfo.roomsNum=1;
  provide(tripHtml(data));
  expect((await hotels(stay,signal)).offers).toHaveLength(0);
});
