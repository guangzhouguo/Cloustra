import type {TripSource} from '../../shared/itinerary';
import {airportMatch} from '../../shared/trip-airports';
import {hotelLocation,providerIds} from '../../shared/trip-hotel-cities';
import {hotelQuery,type HotelQuery} from '../../shared/trip-hotels';
import {quoteOrigin} from '../../shared/trip-quotes';

export type QuoteSite={name:string;url:string;prefill?:string};

// Exact names only. Unrecognised places open the site's search form without guessing.
// Official station selector: kyfw.12306.cn/otn/resources/js/framework/station_name.js
function index(pairs:string){
  return new Map(pairs.trim().split(/\s+/u).map(pair=>pair.split(':') as [string,string]));
}
const stationCodes=index(`
北京北:VAP 北京:BJP 北京南:VNP 北京西:BXP 北京朝阳:IFP 北京丰台:FTP 重庆北:CUW 重庆东:COE 重庆:CQW 重庆西:CXW
上海:SHH 上海南:SNH 上海虹桥:AOH 上海西:SXH 天津:TJP 天津南:TIP 天津西:TXP 长春:CCT 长春西:CRT 成都东:ICW 成都南:CNW 成都:CDW 成都西:CMW
长沙:CSQ 长沙南:CWQ 福州:FZS 福州南:FYS 贵阳:GIW 贵阳北:KQW 贵阳东:KEW 广州东:GGQ 广州:GZQ 广州南:IZQ 广州白云:GBA
哈尔滨:HBB 哈尔滨西:VAB 合肥:HFH 合肥南:ENH 海口东:HMQ 海口:VUQ 杭州东:HGH 杭州:HZH 杭州西:HVU 济南:JNK 济南东:MDK 济南西:JGK
昆明:KMM 昆明南:KOM 拉萨:LSO 兰州:LZJ 兰州西:LAJ 南昌:NCG 南昌西:NXG 南京:NJH 南京南:NKH 南宁东:NFZ 南宁:NNZ 石家庄:SJP
沈阳:SYT 沈阳北:SBT 太原南:TNV 太原:TYV 武汉:WHN 乌鲁木齐:WAR 西安北:EAY 西安:XAY 西宁:XNO 郑州东:ZAF 郑州:ZZF 潮汕:CBQ
常州北:ESH 常州:CZH 大连北:DFT 大理:DKM 大连:DLT 福田:NZQ 桂林北:GBZ 桂林:GLZ 汉口:HKN 景德镇北:JDG 金华:JBH 江门:JOQ
嘉兴南:EPH 丽江:LHM 龙岩:LYS 洛阳:LYF 宁波:NGH 南通:NUH 南通西:NXU 青岛:QDK 青岛北:QHK 泉州:QYS 汕头:OTQ 绍兴北:SLH
三亚:SEQ 深圳北:IOQ 苏州北:OHH 深圳东:BJQ 深圳:SZQ 苏州:SZH 武昌:WCN 无锡东:WGH 无锡:WXH 香港西九龙:XJA 厦门北:XKS
厦门:XMS 徐州东:UUH 徐州:XCH 义乌:YWH 扬州东:YDU 扬州:YLH 珠海:ZHQ 桂林西:GEZ`);

// Use Ctrip's city code for mainland searches and the requested airport
// when available for international routes. Never include free-form place text.
function airCode(port:ReturnType<typeof airportMatch>,domestic:boolean){
  if(!port)return;
  return (domestic?port.city:port.airport??port.city).toLowerCase();
}

// Official search entry points, not evidence of service or availability.
// Match the selected airports/region, never send an address, PNR or account.
const airlineSites:[zoneOrAirport:string,name:string,url:string][]=[
  ['MFM','澳门航空官网','https://www.airmacau.com.mo/'],
  ['Europe/London','英国航空官网','https://www.britishairways.com/'],
  ['Europe/Berlin','汉莎航空官网','https://www.lufthansa.com/'],
  ['Asia/Tokyo','日本航空官网','https://www.jal.co.jp/'],
  ['Asia/Singapore','新加坡航空官网','https://www.singaporeair.com/'],
  ['Asia/Dubai','阿联酋航空官网','https://www.emirates.com/'],
  ['America/Los_Angeles','达美航空官网','https://www.delta.com/'],
  ['America/New_York','美国航空官网','https://www.aa.com/'],
  ['JFK','捷蓝航空官网','https://www.jetblue.com/'],
];

export function quoteSites(mode:string,from:string,to:string,date:string,sources:TripSource[],stay?:HotelQuery):QuoteSite[]{
  const dated=/^\d{4}-\d\d-\d\d$/.test(date)&&Number.isFinite(Date.parse(date))&&new Date(date).toISOString().slice(0,10)===date;
  if(mode==='高铁'||mode==='火车'){
    const url=new URL('https://kyfw.12306.cn/otn/leftTicket/init');
    const a=from.trim().replace(/(?:火车站|站|市)$/,''),b=to.trim().replace(/(?:火车站|站|市)$/,'');
    if(dated&&a!==b&&stationCodes.has(a)&&stationCodes.has(b)){
      url.search=new URLSearchParams({linktypeid:'dc',fs:a+','+stationCodes.get(a),ts:b+','+stationCodes.get(b),date,flag:'N,N,Y'}).toString();
    }
    return [{name:'铁路 12306',url:url.href,prefill:url.search?'站点和日期':undefined}];
  }
  const sites:QuoteSite[]=[];
  if(mode==='飞机'){
    const origin=airportMatch(from),destination=airportMatch(to);
    const domestic=origin?.zone==='Asia/Shanghai'&&destination?.zone==='Asia/Shanghai';
    const a=airCode(origin,domestic),b=airCode(destination,domestic);
    sites.push(dated&&a&&b&&origin?.city!==destination?.city?
      {name:'携程机票',url:'https://flights.ctrip.com/online/list/oneway-'+a+'-'+b+'?depdate='+date,prefill:domestic?'城市和日期':'出发地、目的地和日期'}:
      {name:'携程机票',url:'https://www.ctrip.com/'});
    sites.push({name:'去哪儿',url:'https://touch.qunar.com/h5/flight/'},{name:'南航官网',url:'https://www.csair.com/'},{name:'东航官网',url:'https://www.ceair.com/'});
    if(dated&&origin&&destination&&origin.city!==destination.city){
      const markets=new Set([origin.zone,destination.zone,...origin.codes,...destination.codes]);
      for(const [key,name,url] of airlineSites)if(markets.has(key))sites.push({name,url});
    }
    // Build a public search, never a fare. Do not forward user-supplied location text.
    const search=new URL('https://www.google.com/travel/flights');
    if(dated&&origin&&destination&&origin.city!==destination.city){
      const start=origin.airport??origin.city,end=destination.airport??destination.city;
      search.search=new URLSearchParams({q:'One way flights from '+start+' to '+end+' on '+date,curr:'CNY',hl:'zh-CN'}).toString();
    }
    if(dated&&origin?.codes.length===1&&destination?.codes.length===1&&origin.city!==destination.city&&
      (origin.zone==='Asia/Tokyo'||destination.zone==='Asia/Tokyo'))
      sites.push({name:'LCCjp',url:'https://dsk.ne.jp/'+origin.codes[0]+'-'+destination.codes[0]+'/'+date.replaceAll('-','')+'/',prefill:'机场与日期，日元报价'});
    sites.push({name:'Google Flights',url:search.href,prefill:search.search?'出发地、目的地和日期':undefined});
  }else if(mode==='住宿'){
    const q=hotelQuery.safeParse(stay).data;
    const city=hotelLocation(q?.city??to)?.city;
    const id=city&&providerIds(city)?.trip;
    sites.push(id?{name:'携程酒店',url:'https://hotels.ctrip.com/list?city='+id,prefill:'城市'}:
      {name:'携程酒店',url:'https://hotels.ctrip.com/'});
    if(q&&id){
      const search=new URLSearchParams({city:String(id),checkin:q.checkIn,checkout:q.checkOut,curr:'CNY',adult:String(q.people),roomQuantity:String(q.rooms)});
      sites.push({name:'Trip.com',url:'https://hk.trip.com/hotels/list?'+search,prefill:'城市、入住和退房日期、人数与间数'});
    }
    sites.push({name:'去哪儿酒店',url:'https://travelnews.qunar.com/hotel/citys'},{name:'Booking.com',url:'https://www.booking.com/'});
  }else if(mode==='门票')sites.push({name:'携程门票',url:'https://piao.ctrip.com/'});
  else sites.push({name:'携程',url:'https://www.ctrip.com/'});
  sites.splice(1,0,{name:'飞猪',url:mode==='飞机'?'https://www.fliggy.com/jipiao/':'https://www.fliggy.com/'});
  for(const source of sources){
    if(source.archived||source.id==='ctrip'||source.id==='rail12306')continue;
    const origin=quoteOrigin(source.url);
    if(origin&&!sites.some(site=>quoteOrigin(site.url)===origin))sites.push({name:source.name,url:origin});
  }
  return sites;
}

// A paste is a hint only. Never guess at per-person amounts, crossed-out prices or multiple offers.
export function draftPrice(text:string):string|undefined{
  const input=text.trim().normalize('NFKC');
  if(/未含税|不含税|每(?:人|晚|张|位|间)|起(?:价|售|\s|$)|[\/／](?:人|晚|张|间)|人均|售罄|无票|余额|退款|优惠券|[\$€£]|\b(?:USD|JPY|HKD|TWD|EUR|GBP)\b|日[元币]|港[元币]/i.test(input))return;
  const prices=Array.from(input.matchAll(/(?:¥\s*|(?:实付|应付|合计|总价|含税价|人民币|CNY|RMB)\s*:?\s*(?:¥\s*)?)(\d{1,3}(?:,\d{3})+|\d+)(\.\d{1,2})?(?![\d.,])/gi));
  if(prices.length!==1||/\d\s*(?:元|块)?\s*起/.test(input))return;
  const value=prices[0][1].replaceAll(',','')+(prices[0][2]??'');
  return Number(value)<=10000000?value:undefined;
}
