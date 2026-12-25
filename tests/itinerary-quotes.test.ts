import {randomUUID} from 'node:crypto';
import {expect,it} from 'vitest';
import {quoteSites,draftPrice} from '../src/client/itinerary/quote-sources';
import {bestQuoteTotal,quoteExpired,quoteGroup,quoteLifetime,quoteOrigin,quotePrice,tripQuote,type TripQuote} from '../src/shared/trip-quotes';

const make=(fields:Partial<TripQuote>={}):TripQuote=>({
  id:randomUUID(),seller:'航司',product:'XY1200 经济舱',policy:'不可退改',people:2,base:1260,extra:0,baggage:0,checked:true,at:new Date().toISOString(),...fields,
});

it('按全员费用比价，切换一件行李会改变推荐，缺失费用不计为零',()=>{
  const direct=make(),agency=make({seller:'旅行平台',base:1180,baggage:120});
  expect(bestQuoteTotal([direct,agency],true)).toBe(1260);
  expect(bestQuoteTotal([direct,agency],false)).toBe(1180);
  expect(quotePrice(make({base:0.1,extra:0.2}),true)).toBe(.3);
  expect(quotePrice(make({base:null}),false)).toBeUndefined();
  expect(quotePrice(make({extra:null}),false)).toBeUndefined();
  expect(bestQuoteTotal([make({baggage:null})],true)).toBeUndefined();
  expect(bestQuoteTotal([make({baggage:null})],false)).toBe(1260);
});

it('只比较当前组中尚未过期且已核对的同品报价',()=>{
  const now=Date.now(),selected=make({checked:false});
  const past=make({base:1,at:new Date(now-quoteLifetime).toISOString()});
  const future=make({base:2,at:new Date(now+60000).toISOString()});
  const other=[make({people:1,base:20}),make({product:'商务舱',base:5}),make({policy:'可退改',base:10})];
  expect(quoteExpired(past,now-1)).toBe(false);
  expect(quoteExpired(past,now)).toBe(true);
  expect(quoteExpired(future,now)).toBe(true);
  for(const q of other)expect(quoteGroup(q)).not.toBe(quoteGroup(selected));
  expect(bestQuoteTotal([selected,past,future,...other],true)).toBeUndefined();
  expect(bestQuoteTotal([selected,past,...other,make()],true)).toBe(1260);
  expect(bestQuoteTotal([...other,make()],true)).toBe(20);
});

it('报价仅保留 https 站点，不持久化地址中的凭据、路径、查询、片段或原始粘贴内容',()=>{
  const origin=quoteOrigin('travel.example.org/orders/123456?token=private#ticket');
  expect(origin).toBe('https://travel.example.org');
  expect(tripQuote.safeParse(make({origin})).success).toBe(true);
  for(const raw of ['javascript:alert(1)','https://a:b@example.com','https://a@example.com','http://example.com','file:///tmp/a','https://abc.example:444/'])
    expect(quoteOrigin(raw)).toBeUndefined();
  for(const value of [make({origin:origin+'/?id=333'}),make({extra:-1}),make({base:.005}),make({seller:'手机号 12345678901'}),{...make(),raw:'源网页'}])
    expect(tripQuote.safeParse(value).success).toBe(false);
});

it('仅从单一明确的人民币报价提取金额，拒绝歧义、单人和非人民币报价',()=>{
  expect(draftPrice('共 2 人，应付：￥1,180.50')).toBe('1180.50');
  expect(draftPrice('总价 980 元')).toBe('980');
  for(const text of ['¥980 起','¥500/人','未含税 ¥300','USD 250','JPY ¥1,180','原价 ¥800 现价 ¥620',' ¥1200.018','无票 ¥680','¥0.00起售','800'])
    expect(draftPrice(text)).toBeUndefined();
});

it('在已识别的官方入口带入车站和日期，铁路只引导到官方渠道',()=>{
  const date='2026-12-18',custom=[{id:'demo',name:'某来源',url:'https://sample.example.org/login'}];
  const [rail,...rest]=quoteSites('高铁','上海虹桥站','杭州东',date,custom),url=new URL(rail.url);
  expect(rest).toHaveLength(0);
  expect(url.origin).toBe('https://kyfw.12306.cn');
  expect(Object.fromEntries(url.searchParams)).toMatchObject({fs:'上海虹桥,AOH',ts:'杭州东,HGH',date});
  expect(new URL(quoteSites('高铁','家里','未确认车站',date,[])[0].url).search).toBe('');
  const sites=quoteSites('飞机','杭州萧山国际机场','深圳宝安机场',date,custom);
  expect(sites[0].url).toBe('https://flights.ctrip.com/online/list/oneway-hgh-szx?depdate='+date);
  expect(sites.at(-1)?.url).toBe('https://sample.example.org');
  expect(quoteSites('飞机','不明确地点','深圳',date,[])[0].prefill).toBeUndefined();
  expect(quoteSites('住宿','','深圳市',date,[])[0].url).toBe('https://hotels.ctrip.com/list?city=30');
});

it('排除售罄、余量不足和未开售等状态，即使旧价格仍在',()=>{
  for(const issue of ['已售罄','余量不足','未开售','查询超时','需重新登录'] as const){
    const offer=make({issue,base:12});
    expect(tripQuote.safeParse(offer).success).toBe(false);
    expect(tripQuote.safeParse({...offer,checked:false}).success).toBe(true);
    expect(bestQuoteTotal([offer,make()],false)).toBe(1260);
  }
});

it('国际航班查询只带标准机场或城市码和日期，不创建价格或覆盖国内订票入口',()=>{
  const date='2027-02-16';
  const sites=quoteSites('飞机','东京羽田机场 T2','纽约肯尼迪国际机场',date,[]);
  const google=sites.find(s=>s.name==='Google Flights')!;
  const url=new URL(google.url);
  expect(url.origin+url.pathname).toBe('https://www.google.com/travel/flights');
  expect(Object.fromEntries(url.searchParams)).toEqual({q:'One way flights from HND to JFK on '+date,curr:'CNY',hl:'zh-CN'});
  expect(google.prefill).toBeTruthy();
  expect(google).not.toHaveProperty('price');
  expect(sites[0].url).toBe('https://flights.ctrip.com/online/list/oneway-hnd-jfk?depdate='+date);
  expect(sites.map(s=>s.name)).toEqual(expect.arrayContaining(['飞猪','去哪儿','南航官网','东航官网']));
  const city=quoteSites('飞机','上海','伦敦',date,[]).find(s=>s.name==='Google Flights')!;
  expect(new URL(city.url).searchParams.get('q')).toContain('from SHA to LON');
  expect(quoteSites('飞机','PEK','上海浦东机场T1',date,[])[0].url).toBe('https://flights.ctrip.com/online/list/oneway-bjs-sha?depdate='+date);
});

it('国际机票入口遇到歧义、矛盾代码、无效日期或同城时保留空白查询',()=>{
  for(const [from,to,date] of [['奥克兰','伦敦','2027-02-01'],['香港机场（PEK）','HND','2027-01-22'],
    ['东京','罗马','2027-02-29'],['上海','PVG','2028-02-29'],['我的秘密住址','LAX','2027-02-01']]){
    const google=quoteSites('飞机',from,to,date,[]).find(s=>s.name==='Google Flights')!;
    expect(google.url).toBe('https://www.google.com/travel/flights');
    expect(google.prefill).toBeUndefined();
  }
});

it('在更换目的地和跨国旅行后带入规范的机场、住宿日期和人数，不发送详细地址',()=>{
  const date='2027-01-07';
  expect(quoteSites('飞机','义乌机场','拉萨贡嘎机场',date,[])[0].url).toBe('https://flights.ctrip.com/online/list/oneway-yiw-lxa?depdate='+date);
  expect(quoteSites('飞机','东京羽田机场','纽约肯尼迪机场',date,[])[0].url).toContain('oneway-hnd-jfk?depdate=');
  expect(quoteSites('飞机','成都','北京','2027-02-29',[])[0].prefill).toBeUndefined();
  expect(quoteSites('火车','西宁站','拉萨站',date,[])).toEqual(quoteSites('高铁','西宁站','拉萨站',date,[]));
  const stay={city:'拉萨市区酒店',checkIn:date,checkOut:'2027-02-15',rooms:2,people:4,maxNight:500};
  const links=quoteSites('住宿','机场','拉萨市区酒店',date,[],stay);
  expect(links[0].url).toBe('https://hotels.ctrip.com/list?city=41');
  const page=new URL(links.find(l=>l.name==='Trip.com')!.url);
  expect(page.origin).toBe('https://hk.trip.com');
  expect(Object.fromEntries(page.searchParams)).toEqual({city:'41',checkin:date,checkout:stay.checkOut,roomQuantity:'2',adult:'4',curr:'CNY'});
});
