import {afterEach,expect,it,vi} from 'vitest';
import {airPort,airSearchLink,tongcheng} from '../src/server/travel/tongcheng';
import {publicPage} from '../src/server/travel/public-page';
import {serviceOffer,type TravelQuery} from '../src/shared/trip-services';

vi.mock('../src/server/travel/public-page',()=>({publicPage:vi.fn()}));
afterEach(()=>{vi.resetAllMocks();});
const query:TravelQuery={mode:'飞机',from:'成都天府国际机场',to:'南京禄口机场',date:'2026-12-25',people:2,bag:true};
const signal=new AbortController().signal;
const search='https://m.ly.com/travel/flight/CTU-NKG?date=2026-12-25';
// A synthetic card with separate savings, premium cabin and referral parameters.
function card(number='3U6911'){
  const params=new URLSearchParams({
    tt:'1',dcn:'成都',acn:'南京',dcc:'CTU',acc:'NKG',dac:'TFU',aac:'NKG',dd:query.date,
    depDateTime:query.date+' 08:05',fn:number,pt:'0',dct:'1',an:'1',cn:'0',baby:'0',cabin:'0',
    refId:'referral',clickIndex:'1',platcode:'test',extra:'tracking',
  });
  return `<a class="flight-card" href="https://m.ly.com/ft/touch/book15?${params.toString().replaceAll('&','&amp;')}">
    <div class="flight-time-col"><span class="time">08:05</span><span class="airport">天府 T2</span></div>
    <span class="airline-tag">川航 ${number}</span><span class="duration">2h5m</span>
    <div class="flight-time-col"><span class="time">10:10</span><span class="airport">禄口 T1</span></div>
    <span class="tag">有早餐</span>
    <div class="cabin-row"><span class="cabin-name">公务/头等舱</span><em class="price">¥1000</em></div>
    <div class="cabin-row"><span class="cabin-name">经济舱</span>
    <span class="cabin-save">省¥7</span><em class="price">¥393</em></div></a>`;
}
function read(html:string,params=query){
  vi.mocked(publicPage).mockResolvedValueOnce(html);
  return tongcheng(params,signal);
}

it('resolves cities and specific airports without guessing rail stations or inconsistent airport codes',async()=>{
  expect(airPort('成都市')).toEqual({city:'CTU'});
  for(const label of ['成都天府国际机场（TFU）T2','TFU','天府机场','成都市天府机场 T2航站楼'])
    expect(airPort(label)).toEqual({city:'CTU',airport:'TFU'});
  expect(airPort('CTU')).toEqual({city:'CTU',airport:'CTU'});
  expect(airPort('北京首都')).toEqual({city:'BJS',airport:'PEK'});
  expect(airPort('上海浦东')).toEqual({city:'SHA',airport:'PVG'});
  expect(airPort('成都天府机场（CTU）')).toBeUndefined();
  expect(airSearchLink(query)).toBe(search);
  expect(airSearchLink({...query,from:'南京'})).toBeUndefined();
  expect(airSearchLink({...query,date:'2026-02-31'})).toBeUndefined();
  expect(await tongcheng({...query,from:'成都东站'},signal)).toEqual([]);
  expect(publicPage).not.toHaveBeenCalled();
});

it('accepts public airport aliases and sends only supported mainland routes to the domestic site',async()=>{
  for(const [name,code] of [['义乌机场','YIW'],['重庆江北国际机场','CKG'],['江北','CKG'],['拉萨贡嘎国际机场','LXA'],['贡嘎','LXA'],['萧山','HGH']])
    expect(airPort(name)?.airport).toBe(code);
  expect(airSearchLink({...query,from:'金华市',to:'江北',date:'2027-01-07'})).toBe('https://m.ly.com/travel/flight/YIW-CKG?date=2027-01-07');
  expect(airSearchLink({...query,from:'重庆江北机场',to:'贡嘎',date:'2027-01-08'})).toBe('https://m.ly.com/travel/flight/CKG-LXA?date=2027-01-08');
  for(const to of ['东京成田','香港国际机场','澳门','NRT','SIN'])
    expect(await tongcheng({...query,to},signal)).toEqual([]);
  expect(publicPage).not.toHaveBeenCalled();
});

it('keeps verified Jinhua/Yiwu flight links and falls back on a mismatched public city name',async()=>{
  const c=card().replace('dcc=CTU','dcc=YIW').replace('dac=TFU','dac=YIW')
    .replace(encodeURIComponent('成都'),encodeURIComponent('金华')).replace('天府 T2','义乌');
  const q={...query,from:'义乌机场'};
  expect((await read(c,q))[0].url).toContain('/book15?');
  const other=c.replace(encodeURIComponent('金华'),encodeURIComponent('杭州'));
  expect((await read(other,q))[0].url).toBe(airSearchLink(q));
});

it('uses SIA only for Tongcheng city fields while verifying the XIY airport and exact Chengdu origin',async()=>{
  expect(airPort('西安咸阳机场')).toEqual({city:'XIY',airport:'XIY'});
  const inbound={...query,to:'XIY'};
  const c=card().replace('acc=NKG','acc=SIA').replace('aac=NKG','aac=XIY')
    .replace(encodeURIComponent('南京'),encodeURIComponent('西安')).replace('禄口 T1','咸阳 T5');
  expect(airSearchLink(inbound)).toBe('https://m.ly.com/travel/flight/CTU-SIA?date='+query.date);
  const [offer]=await read(c,inbound);
  expect(offer).toMatchObject({from:'天府 T2',to:'咸阳 T5',price:393});
  expect(Object.fromEntries(new URL(offer.url).searchParams)).toMatchObject({acc:'SIA',aac:'XIY',an:'2'});
  expect(await read(c,{...inbound,from:'CTU'})).toEqual([]);
  for(const altered of [c.replace('aac=XIY','aac=SIA'),c.replace('aac=XIY','aac=NKG'),c.replace('acc=SIA','acc=NKG')])
    expect(await read(altered,inbound)).toEqual([]);
  const outbound={...query,from:'西安'};
  const departure=card().replace('dcc=CTU','dcc=SIA').replace('dac=TFU','dac=XIY')
    .replace(encodeURIComponent('成都'),encodeURIComponent('西安')).replace('天府 T2','咸阳 T5');
  expect(airSearchLink(outbound)).toBe('https://m.ly.com/travel/flight/SIA-NKG?date='+query.date);
  expect((await read(departure,outbound))[0].url).toContain('dcc=SIA');
});

it('can reuse airport terminal labels on a multi-city itinerary without changing the airport or year',()=>{
  const places=[
    ['成都天府国际机场','天府 T2','TFU'],['广州白云国际机场','白云 T3','CAN'],['海口美兰机场','美兰 T2','HAK'],
  ];
  for(const [name,short,airport] of places){
    expect(airPort(name)?.airport).toBe(airport);
    expect(airPort(short)).toEqual(airPort(name));
  }
  for(const [from,to,path] of [['天府 T2','白云 T3','CTU-CAN'],['白云 T3','美兰 T2','CAN-HAK'],['天府 T2','美兰 T2','CTU-HAK']]){
    expect(airSearchLink({...query,from,to,date:'2027-01-27'})).toBe('https://m.ly.com/travel/flight/'+path+'?date=2027-01-27');
  }
  expect(airPort('白云')).toBeUndefined();
  expect(airPort('美兰 T2（CAN）')).toBeUndefined();
  expect(airPort('成都白云 T3')).toBeUndefined();
  expect(airPort('成都 T2')).toBeUndefined();
  expect(airPort('成都 T2（TFU）')).toEqual({city:'CTU',airport:'TFU'});
});

it('checks terminal numbers only when both the request and public card specify them',async()=>{
  const q={...query,from:'天府 T2',to:'南京禄口机场1号航站楼'};
  expect(await read(card(),q)).toHaveLength(1);
  expect(await read(card(),{...q,from:'天府 T1'})).toEqual([]);
  expect(await read(card(),{...q,to:'禄口 T2'})).toEqual([]);
  expect(await read(card().replace('禄口 T1','禄口'),q)).toHaveLength(1);
  expect(await read(card().replace('禄口 T1','禄口 T2'),query)).toHaveLength(1);
});

it('takes only displayed economy fares, strips tracking and keeps the requested party for booking',async()=>{
  const html='<b>最低价 ¥100</b>'+card()+card()+card('MU3341').replace('有早餐','共享');
  const offers=await read(html);
  expect(publicPage).toHaveBeenCalledWith(search,signal);
  expect(offers).toHaveLength(1);
  const offer=serviceOffer.parse(offers[0]);
  expect(offer).toMatchObject({number:'3U6911',date:query.date,from:'天府 T2',to:'禄口 T1',price:393,depart:'08:05',arrive:'10:10',days:0,seat:'经济舱'});
  expect(offer.taxIncluded).toBeUndefined();expect(offer.bag).toBeUndefined();
  expect(offer.policy).toContain('优惠');
  const url=new URL(offer.url);
  expect(url.origin+url.pathname).toBe('https://m.ly.com/ft/touch/book15');
  expect(Object.fromEntries(url.searchParams)).toMatchObject({an:'2',fn:'3U6911',dd:query.date,dac:'TFU',aac:'NKG',depDateTime:query.date+' 08:05'});
  expect(offer.url).not.toMatch(/refId|clickIndex|platcode|tracking/);
});

it('仅采用所选经济舱税费及托运条款，冲突、手提额和相邻舱位不能视作已含',async()=>{
  const c=card().replace('¥1000</em>','¥1000</em><b>含税</b><b>含托运2件</b>');
  const add=(extra:string)=>read(c.replace('¥393</em>','¥393</em>'+extra));
  expect(await add('<i>已含税费</i><i>免费托运行李 20kg</i>')).toMatchObject([{price:393,taxIncluded:true,bag:'含托运 20 公斤'}]);
  expect(await add('<i>机建燃油另付</i><i>无免费托运行李额</i>')).toMatchObject([{taxIncluded:false,bag:'不含免费托运'}]);
  for(const extra of ['<i>含手提行李1件</i><b hidden>含税</b>','<i>含税</i><b>未含税</b><i>含托运20kg</i><b>不含免费托运</b>']){
    const [offer]=await add(extra);
    expect(offer.taxIncluded).toBeUndefined();
    expect(offer.bag).toBeUndefined();
  }
});

it('rejects a different airport, day, time, cabin, origin or undocumented restricted fare',async()=>{
  const c=card(),other=c.replace('dac=TFU','dac=CTU').replace('天府','双流');
  for(const altered of [other,c.replace('dd='+query.date,'dd=2026-12-24'),c.replace('天府','双流'),
    c.replace('aac=NKG','aac=PVG'),c.replace('08:05','08:30'),c.replace('经济舱','超级经济舱'),
    c.replace('¥393','会员专享 ¥290'),c.replace('m.ly.com','invalid.example'),c.replace('dac=TFU','dac=TFU&amp;dac=CTU')])
    expect(await read(altered)).toEqual([]);
  expect(await read(other,{...query,from:'成都'})).toHaveLength(1);
  expect(await read('<div>请进行验证</div>')).toEqual([]);
});

it('handles overnight flights and falls back to the dated list if a booking link is incomplete',async()=>{
  const html=card().replace('08%3A05','23%3A05').replace('08:05','23:05').replace('10:10','01:10')
    .replace('有早餐','经停').replace('dct=1','dct=');
  expect(await read(html)).toMatchObject([{days:1,via:'经停',url:search}]);
  expect(await read(html.replace('2h5m','1h5m'))).toEqual([]);
});
