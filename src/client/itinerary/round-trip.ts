import {airportMatch} from '../../shared/trip-airports';
import {nextOccurrence} from '../../shared/trip-dates';
import {hotelCity} from '../../shared/trip-hotel-cities';
import {nightsBetween} from '../../shared/trip-hotels';
import {ticketMode,type PlanLeg,type TripMode,type TripPlan} from '../../shared/trip-plan';
import {newLeg} from './planning';
import {describeRoute,type Draft} from './service-plans';
import {offsetDay,roomSettings} from './stays';
import {allowed,preferenceConflict,rulesFor} from './travel-rules';
import atlas from './route-atlas.json';

type Intent={origin:string;city:string;date:string;back:string;people:number;start:string;flexible:boolean;rooms:number;maxNight:number|null;bag:boolean;taxi:boolean};
const dateTokens=/(?<![\d.])(?:\d{4}[年./-])?\d{1,2}[月./-]\d{1,2}[日号]?(?![\d元块])|(?:本|这|下下?)(?:个)?(?:周|星期|礼拜)[一二三四五六日天1-7](?!\d)|今天|明天|后天/gu;
function relativeDay(token:string,today:string){
  if(/^[今明后]天$/u.test(token))return offsetDay(today,'今明后'.indexOf(token[0]));
  const week=token.match(/^(本|这|下下?)个?(?:周|星期|礼拜)([一二三四五六日天1-7])$/u);
  if(!week)return;
  const weekday=Number(week[2])||' 一二三四五六日'.indexOf(week[2].replace('天','日'));
  const start=new Date(today).getUTCDay()||7;
  return offsetDay(today,(week[1].startsWith('下')?week[1].length*7:0)+weekday-start);
}
export function resolveDate(token:string,anchor:string){
  const relative=relativeDay(token,anchor);
  if(relative)return relative;
  const m=token.match(/(?:(\d{4})[年./-])?(\d{1,2})[月./-](\d{1,2})/u);
  if(!m)return '';
  const day=(m[1]??anchor.slice(0,4))+'-'+m[2].padStart(2,'0')+'-'+m[3].padStart(2,'0');
  const valid=nextOccurrence(day,m[1]?m[1]+'-01-01':anchor);
  return m[1]&&valid!==day?'':valid;
}

// Only a complete, unambiguous single leg can start a search before the
// assistant answers. Never forward free text, a street or a connecting stop.
export function directIntent(text:string,today:string,base:TripPlan):Draft|undefined{
  if(base.version||base.origin||base.legs.length!==1||base.legs[0].to||base.legs[0].entry||base.legs[0].at)return;
  let q=text.normalize('NFKC').replace(/\s+/gu,'');
  const dateToken=q.match(/(?:\d{4}[年./-])?\d{1,2}月\d{1,2}[日号]?|\d{4}[-/]\d{1,2}[-/]\d{1,2}/u)?.[0];
  if(!dateToken)return;
  const date=resolveDate(dateToken,today);
  if(!date)return;
  q=q.replace(dateToken,'');
  const party=q.match(/([1-9]\d?|[一二两三四五六七八九])个?(?:人|成人|大人)/u);
  const people=party?(Number(party[1])||(party[1]==='两'?2:'零一二三四五六七八九'.indexOf(party[1]))):base.people;
  const bag=/(?:有|需|需要)?托运(?:行李)?/u;
  const explicit=q.match(/(?:坐|乘坐)?(高铁|火车|飞机|机票|航班)/u);
  const route=q.replace(party?.[0]??'','').replace(bag,'').replace(explicit?.[0]??'','').replace(/[,。]/gu,'')
    .match(/^从?([\p{L}]{2,24}?)(?:出发)?(飞往|飞|到|至|去|→|->)([\p{L}]{2,24})$/u);
  if(!route)return;
  const [,origin,verb,to]=route;
  if(origin===to)return;
  const mode=explicit?.[1]==='高铁'||explicit?.[1]==='火车'?explicit[1]:'飞机';
  if(mode==='飞机'){
    const a=airportMatch(origin),b=airportMatch(to);
    if(!a||!b||a.city===b.city||(!explicit&&!verb.startsWith('飞')&&!(a.airport&&b.airport)))return;
  }else if(verb.startsWith('飞')||bag.test(q)||![origin,to].every(p=>/^[\p{Script=Han}]{1,8}站$/u.test(p)||airportMatch(p)))return;
  const draft:TripPlan={...base,origin,date,people,legs:[{...newLeg(to),mode,buffer:mode==='飞机'?90:30,bag:bag.test(q)}]};
  if(preferenceConflict(draft))return;
  const option=describeRoute(draft,'单程 · '+origin+' → '+to);
  option.option.reason='按明确的出发日期和区间先查直达班次，出发前预留 '+draft.legs[0].buffer+' 分钟。';
  return option;
}
export function parseReturn(question:string,today:string){
  const q=question.normalize('NFKC').replace(/\s+/g,'');
  const dates=q.match(dateTokens);
  if(dates?.length!==2||!/(?:返|回(?!族))/.test(q)||/大后天|下下下/.test(q))return;
  const date=resolveDate(dates[0],today);
  // Both weekdays are relative to today. Only an omitted absolute year
  // rolls forward from the date of departure.
  const back=relativeDay(dates[1],today)??resolveDate(dates[1],date);
  if(!date||!back||nightsBetween(date,back)<1||nightsBetween(date,back)>366)return;
  if(date<today&&relativeDay(dates[0],today))return;
  return {date,back};
}
// A regional prefix must agree with the bundled city airport group. Do not
// infer a different city by stripping arbitrary leading characters.
const provinces:Record<string,string>={
  新疆:'AAT URC KJI KRY YIN KHG HMI HTN AKU KRL TCG BPL FYN NLT SHF KCA TLQ ZFL IQM YTW TWC HQL HJB JBK RQA QSZ ACF',
  西藏:'LXA RKZ BPX LZY NGQ DDR LGZ',宁夏:'INC ZHY GYU',广西:'NNG KWL BHY LZH WUZ YLX AEB HCJ',
  内蒙古:'HET BAV DSN HLD CIF HLH UCB WUA XIL NZH TGO ERL AXF RLK NZL HUO YIE RHT',
  湖北:'WUH YIH XFN ENH WDS EHU HPG SHS',湖南:'CSX DYG HNY HJJ CGD WGN YYA HCZ DXJ LLF',
  广东:'CAN SZX ZUH SWA HUZ ZHA FUO MXZ HSC',福建:'FOC XMN JJN WUS LCX SQJ',海南:'HAK SYX BAR',
  浙江:'HGH NGB YIW WNZ HYN HSN JUZ JNH',江苏:'NKG WUX CZX NTG XUZ LYG YTY YNZ HIA',安徽:'HFE TXN WHA AQG FUG JUH BFY',
  江西:'KHN JDZ KOW JIU JGS YIC SQD',四川:'CTU MIG JZH YBP LZO NAO PZI KGT DCY DZH DAX XIC GYS BZX GZG LZG LSG',
  贵州:'KWE WMT ACX AVA KJH BFJ TEN LPF LLB HZH',云南:'KMG LJG DLU JHG DIG LUM SYM TCZ BSD WNH ZAT CWJ LNJ JMJ NLH',
  山东:'TNA TAO YNT WEH LYI JNG DOY WEF RIZ HZA ZZH',山西:'TYN DAT YCU CIH LFQ WUT LLV SZH',陕西:'XIY ENY UYN HZG AKA',
  河南:'CGO LYA NNY XAI HQQ',河北:'SJW HDG TVS BPE ZQZ CDE',青海:'XNN GOQ YUS HXD GMQ HBQ HTT',甘肃:'LHW DNH JGN IQN GXH THQ JIC LNL YZY',
  黑龙江:'HRB JMU MDG NDG HEK OHE DQA JXA LDS JGD DTU FYJ JSJ',吉林:'CGQ YNJ NBS YSQ TNH DBC',辽宁:'SHE DLC DDG JNZ AOG CHG YKH CNI',
};
function unprefix(place:string){
  place=place.replace(/([\p{Script=Han}]{2,5})地区\1市$/u,'$1市');
  const prefix=place.match(/^(内蒙古|黑龙江|[\p{Script=Han}]{2})(?:省|(?:维吾尔|壮族|回族)?自治区)?(?=.)/u);
  if(!prefix||!Object.hasOwn(provinces,prefix[1])||airportMatch(place))return place;
  const name=place.slice(prefix[0].length),port=cityPort(name);
  return port&&provinces[prefix[1]].split(' ').includes(port.city)?name:'';
}
export function roundIntent(text:string,today:string,base:TripPlan):Intent|undefined{
  const q=text.normalize('NFKC').replace(/\s+/g,'');
  const span=parseReturn(q,today);
  if(!span||/仅|只坐|必须|保留|经停|途经|中转|经过|不坐|不要乘|不要坐|不想坐|自驾|火车|高铁|直飞|不住|不住宿|不订酒店|住朋友|回老家|限定|今年|去年|明年|最晚|之前|以前/.test(q))return;
  if(base.legs.some(l=>l.entry||l.at&&!l.ticket)||base.legs.slice(0,-1).some(l=>l.to&&!l.optional))return;
  if(/经由|途径|转机|转乘|不乘|不飞|不想飞|不打车|先去|再去|再到|经[^\d,。;]+?(?:去|到)|返程去|商务舱|头等舱|指定|机型|儿童|婴儿|小孩|总预算|全程预算|总价|合计/.test(q))return;
  const clean=q.replace(dateTokens,',');
  const route=clean.match(/从([^,。;]{2,45}?)(?:出发)?[,。;]?(?:前往|去往|到达|去|到|飞往|飞|至)([^,。;\d]{2,24})/);
  if(!route)return;
  const startPlace=unprefix(route[1]),city=unprefix(route[2]).replace(/市$/,'');
  if(!startPlace||!city||!airportMatch(city)||!cityPort(startPlace))return;
  const origin=airportMatch(startPlace)?startPlace:route[1];
  const target=clean.match(/(?:返回|回到|回(?!程|家|去|来|族)|返至)([^,。;\d]+)/u)?.[1];
  if(target&&target!==origin&&!returnsToOrigin(unprefix(target),startPlace))return;
  const rest=clean.replace(route[0],'');
  if(/(?:从|去|前往|飞往|再到|到达)[\p{Script=Han}]{2,}/u.test(rest.replace(/回去|回到/g,'')))return;
  const staying=rest.match(/住在([^,。;\d]{2,24})/u)?.[1];
  if(staying&&airportMatch(unprefix(staying))?.city!==airportMatch(city)?.city)return;
  const parties=[...clean.matchAll(/(?<!\d)(\d+|[零一二两三四五六七八九十]+)[个位]?(?:人|成人|大人|旅客)/gu)];
  const count=parties[0]?.[1];
  if(count&&!/^(?:[1-9]\d?|[一二两三四五六七八九])$/u.test(count)||
    parties.slice(1).some(m=>!/^住?[一1](?:个房间|间)/u.test(clean.slice(m.index!+m[0].length))))return;
  const people=count?(Number(count)||(count==='两'?2:'零一二三四五六七八九'.indexOf(count))):base.people;
  const time=q.match(/([01]?\d|2[0-3])[:点时]([0-5]\d)?/);
  if(!time&&/早上|上午|中午|晚上|傍晚|下午|凌晨/.test(q))return;
  const start=time?time[1].padStart(2,'0')+':'+(time[2]??'00'):'05:30';
  return {origin,city,...span,people,start,flexible:!time,...roomSettings(q,people),taxi:/(?:^|[,。])(?:全程)?(?:打车|出租车)接送(?:[,。]|$)/.test(q),bag:/托运/.test(q)&&!/(?:无|不|无需)托运/.test(q)};
}

export function returnsToOrigin(last:string,origin:string){
  if(last.trim()===origin.trim())return true;
  const home=airportMatch(origin);
  if(!home)return false;
  if(home.airport)return airportMatch(last)?.airport===home.airport;
  // "武汉出发地" can stand for a city-only origin, never a hotel, address or airport.
  const end=airportMatch(last.trim().replace(/出发地$/u,''));
  return !!end&&!end.airport&&end.city===home.city;
}

const ports=atlas.airports as Record<string,(string|number)[]>;
export function airportName(code:string){
  const label=ports[code]?.[0];
  if(code==='AAT')return '阿勒泰机场';
  return label?label+(code==='YIW'?'机场':'国际机场'):code;
}
function cityPort(place:string){
  const site=airportMatch(place);
  if(site)return site;
  if(/机场|航站楼/.test(place))return;
  const name=place.replace(/市.*$/u,'');
  const exact=airportMatch(name);
  if(exact)return exact;
  for(let n=Math.min(6,name.length-1);n>=2;n--){
    const prefix=airportMatch(name.slice(0,n));if(prefix)return prefix;
  }
}
// These are candidate interchange points, never a claim that a flight operates.
// Each segment must be independently matched with the dated service response.
export const gateways:Record<string,string[]>={LXA:['CKG','TFU'],LJG:['KMG','CTU'],JHG:['KMG','CKG'],KHG:['URC','XIY'],
  AAT:['URC','XIY'],KJI:['URC','XIY'],FYN:['URC','XIY'],YIN:['URC','XIY'],AKU:['URC','XIY'],HTN:['URC','XIY'],
  URC:['XIY','CTU'],SYX:['CAN','SZX'],HAK:['CAN','CKG'],JZH:['CTU','CKG'],DLU:['KMG','CKG']};
const nearby:Record<string,string>={YIW:'HGH',SZV:'SHA',WUX:'SHA',ZUH:'CAN',NGB:'HGH',HUI:'SZX',NTG:'PVG'};
const leg=(to:string,mode:TripMode,travel:number,buffer=0):PlanLeg=>({...newLeg(to),mode,travel,buffer});
// Two directions can have different availability at the city's airports.
// Only splice the already generated halves at the common stay. Carry the
// corresponding hotel transfer and home feeder with each set of flights.
function mixDirections(routes:Draft[]){
  const outbound=new Map<string,Draft>(),inbound=new Map<string,Draft>(),known=new Set<string>();
  const split=(r:Draft)=>r.draft.legs.findIndex(l=>l.mode==='住宿');
  for(const route of routes){
    const p=route.draft,i=split(route);
    const ids=p.legs.map(l=>l.mode==='飞机'?airportMatch(l.to)?.airport??l.to:'');
    const from=p.legs.findIndex(l=>l.mode==='飞机');
    const start=airportMatch(from?p.legs[from-1].to:p.origin)?.airport;
    const end=airportMatch(p.legs[i+1].to)?.airport;
    if(!start||!end)continue;
    const a=[start,...ids.slice(0,i).filter(Boolean)].join('→');
    const b=[end,...ids.slice(i+1).filter(Boolean)].join('→');
    outbound.set(a,route);inbound.set(b,route);known.add(a+'|'+b);
  }
  for(const [a,first] of outbound)for(const [b,last] of inbound){
    if(routes.length>=16)return;
    if(known.has(a+'|'+b))continue;
    const legs=[...first.draft.legs.slice(0,split(first)+1),...last.draft.legs.slice(split(last)+1)];
    const mixed=describeRoute({...first.draft,legs},'去 '+a+' · 回 '+b);
    mixed.flexibleCheckout=true;
    mixed.option.reason='去返程分开查询，保留两端接驳时间。请核实往返机场、分段行李和退改规则。';
    routes.push(mixed);
  }
}
export function airAlternatives(base:TripPlan,intent:Intent):Draft[]{
  const {origin,city,date,back,start,people,rooms,maxNight,bag}=intent;
  const a=cityPort(unprefix(origin)),b=airportMatch(city);
  if(!a||!b||a.city===b.city)return [];
  const home=a.codes[0],away=b.codes[0],other=nearby[home];
  const hubs=a.zone===b.zone&&a.zone==='Asia/Shanghai'?
    (gateways[away]??gateways[home]??[]).filter(h=>!a.codes.includes(h)&&!b.codes.includes(h)).slice(0,2):[];
  const overnight=nightsBetween(date,back);
  function make(port:string,to=away,outbound='',inbound=''){
    const distant=port===other;
    const legs:PlanLeg[]=[];
    const transfer=distant?180:45;
    const atAirport=a?.airport===port||origin===airportName(port);
    if(!atAirport)legs.push({...leg(airportName(port),'打车',transfer),detail:distant?'跨城前往备选机场，预估 3 小时。请核实路况和车费。':'市内接驳预留 45 分钟，实际用时与车费待核。'});
    const fly=(code:string,connect=false)=>{
      legs.push({...leg(atAirport&&code===port?origin:airportName(code),'飞机',150,connect?120:90),bag});
    };
    if(outbound)fly(outbound);
    fly(to,!!outbound);
    const destination=hotelCity(city)??city;
    const hotel=destination+'市区酒店';
    const shuttle=to==='LXA'&&!intent.taxi;
    const ground=(to:string,returning:boolean):PlanLeg=>({
      ...leg(to,shuttle?'机场巴士':'打车',shuttle?90:60,returning?30:40),
      ...(shuttle&&{estimate:30*people,detail:'拉萨机场大巴 · 机场至民航售票厅约 70 分钟，按每人 30 元估算。市内接驳和当日班次另核。'}),
    });
    legs.push(ground(hotel,false));
    legs.push({...leg(hotel,'住宿',0),stay:overnight*1440,until:back+'T05:00',lodging:{city:destination,checkIn:date,checkOut:back,rooms,maxNight}});
    legs.push(ground(airportName(to),true));
    if(inbound)fly(inbound);
    fly(port,!!inbound);
    if(!atAirport)legs.push({...leg(origin,'打车',transfer,40),detail:'回到原出发地，接驳为估时。'});
    const draft:TripPlan={...base,origin,date,start:distant&&intent.flexible?'04:45':start,deadline:'',people,legs};
    // Only these synthesized shuttles are flexible. Keep the requested
    // endpoints and buffers, and never reuse a different transport's fare.
    if(base.preferences)draft.legs=draft.legs.map((l,i)=>{
      if(intent.taxi||l.mode!=='打车'&&l.mode!=='机场巴士')return l;
      const rules=rulesFor(draft,i);
      const permitted=(m:TripMode)=>allowed(m,rules)&&['打车','地铁','公交','机场巴士'].includes(m);
      const preferred=rules.preferred?.find(permitted);
      if((!preferred||preferred===l.mode)&&allowed(l.mode,rules))return l;
      if(distant&&(i===0||i===legs.length-1))return l;
      const fallback:TripMode[]=['打车','机场巴士','地铁','公交'];
      const mode=preferred??rules.only?.find(permitted)??fallback.find(permitted);
      if(!mode)return l;
      return {...l,mode,estimate:null,travel:mode==='打车'?60:90,
        detail:'按偏好预留'+mode+'接驳时间，需核实线路、首末班及费用。'};
    });
    const via=(v:string)=>String(ports[v]?.[0]||airportName(v));
    const title=outbound||inbound?(outbound===inbound?'往返经'+via(outbound):
      '去程'+(outbound?'经'+via(outbound):'单段')+' · 回程'+(inbound?'经'+via(inbound):'单段')):
      via(port)+' ⇄ '+via(to);
    const route=describeRoute(draft,title);
    route.flexibleCheckout=true;
    route.option.reason=(distant?'比较邻近机场的航班，需另核跨城接驳费用。':outbound||inbound?'各段机票分别报价，需确认中转条件和行李。':'按单段航班搜索，是否经停请以航空公司为准。')+
      (intent.flexible?'出发时间按航班倒推，':'按 '+draft.start+' 开始出行，')+back+' 返程，离店时间按航班倒推。';
    return route;
  }
  // Try more than one airport in cities such as Shanghai or Tokyo. A
  // specific airport in the request always remains pinned to that airport.
  const result=a.codes.slice(0,2).flatMap(port=>b.codes.slice(0,2).map(code=>make(port,code)));
  if(other&&!a.airport&&!b.codes.includes(other))result.push(make(other));
  // Search both directions of each hub first. The remaining combinations
  // reuse those exact same dated queries, even if only one direction sells.
  const singlePair=result.length===1;
  for(const hub of singlePair?hubs:hubs.slice(0,1))result.push(make(home,away,hub,hub));
  if(hubs.length>1)result.push(make(home,away,hubs[0],hubs[1]),make(home,away,hubs[1],hubs[0]));
  if(singlePair)for(const hub of hubs)result.push(make(home,away,hub),make(home,away,'',hub));
  else mixDirections(result);
  return result.filter(r=>!preferenceConflict(r.draft));
}

// A detailed city itinerary may split the same stay around sightseeing stops.
// Price that hotel once and anchor the last departure to the user's return day.
export function pinReturn(p:TripPlan,question:string,today:string){
  const span=parseReturn(question,today);
  if(!span||p.date!==span.date||p.legs.some(l=>l.entry))return p;
  const last=p.legs.findLastIndex(l=>l.mode==='住宿');
  if(last<0||!p.legs.slice(last+1).some(l=>ticketMode(l.mode)))return p;
  const legs=p.legs.map((l,i)=>{
    if(i!==last)return l;
    return {...l,until:l.until?.startsWith(span.back)?l.until:span.back+'T05:00',travel:l.travel??0};
  });
  return {...p,legs};
}

// Fallback for a failed assistant response. Only accept a dated, single-city
// stay with an explicit return to the same station. Unparsed clauses may be
// hard requirements, so never guess the destination or discard them.
export function railReturn(text:string,today:string,base:TripPlan):Draft[]{
  if(base.version||base.origin||base.deadline||base.legs.length!==1||base.legs.some(l=>l.to||l.entry||l.at))return [];
  const q=text.normalize('NFKC').replace(/\s+/gu,'');
  const span=parseReturn(q,today);
  if(!span||!/(?:高铁|动车)/u.test(q)||!/住|酒店/u.test(q))return [];
  const route=q.match(/从([\p{Script=Han}]{1,10}站)(?:出发)?(?:乘坐|乘|坐)?(?:高铁|动车)?(?:到|去|至)([\p{Script=Han}]{2,10})(?=[,。])/u);
  if(!route||!Object.hasOwn(atlas.rail,route[1]))return [];
  const [,origin,to]=route;
  const city=hotelCity(to);
  if(!city||hotelCity(origin)===city)return [];
  const exact=Object.hasOwn(atlas.rail,to);
  if(!exact&&to!==city&&to!==city+'市')return [];
  const party=q.match(/(?<!\d)([1-9]\d?|[一二两三四五六七八九])个?(?:人|成人|大人)/u);
  const people=party?Number(party[1])||('零一二三四五六七八九'.indexOf(party[1].replace('两','二'))):base.people;
  const rest=q.replace(route[0],'').replace(party?.[0]??'','')
    .replace(dateTokens,'')
    .replace(/(?:返回|回到|回|返程)([\p{Script=Han}]+站)/u,(m,name)=>name===origin?'':m)
    .replace(/(?:乘坐|坐|乘)?(?:高铁|动车)(?:往返)?|(?:订|住)?(?:[1-9]|[一二两三四五六七八九])间(?:房|酒店)?|住酒店|住宿|酒店|[,。]/gu,'')
    .replace(/(?:房费|房价)?(?:每间)?每晚(?:不超(?:过)?|最多)?\d{2,6}元?(?:以内)?/u,'');
  if(rest)return [];
  const {date,back}=span,hotel=city+'市区酒店',settings=roomSettings(q,people);
  const stops=exact?[to]:Object.keys(atlas.rail).filter(v=>hotelCity(v)===city).slice(0,2);
  return stops.map(station=>{
    const draft:TripPlan={...base,origin,date,people,legs:[
      leg(station,'高铁',120,30),leg(hotel,'打车',45,15),
      {...leg(hotel,'住宿',0),stay:nightsBetween(date,back)*1440,until:back+'T08:00',
        lodging:{city,checkIn:date,checkOut:back,...settings}},
      leg(station,'打车',45),leg(origin,'高铁',120,30),
    ]};
    const route=describeRoute(draft,origin+' ⇄ '+station);
    route.option.reason='按指定日期查往返高铁和住宿，暂按打车接驳，车站与酒店之间的时间和费用需核对。';
    return route;
  }).filter(r=>!preferenceConflict(r.draft));
}
