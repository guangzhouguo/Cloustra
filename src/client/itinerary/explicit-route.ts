import {airportMatch,airportTerminal} from '../../shared/trip-airports';
import {ticketMode,type TripPlan,type TripMode} from '../../shared/trip-plan';
import {newLeg} from './planning';
import {resolveDate} from './round-trip';
import {describeRoute,type Draft} from './service-plans';

// Resolve an explicit early-arrival request before using the blank form's
// 08:00 default. Clock restrictions still win and boarding time still applies.
export const wantsEarlyArrival=(text:string)=>/(?:尽量早到|尽早到达|越早到越好|尽早抵达|最早到达)/u.test(text)&&
  !/(?:不用|无需|不想|不要|不必).{0,3}(?:早到|尽早|最早)/u.test(text);

// Only narrow a new, fully specified one-way request. Any leftover location,
// constraint, date or connecting phrase keeps the assistant's full itinerary.
export function explicitRoute(text:string,today:string,base:TripPlan):Draft|undefined{
  if(base.version||base.origin||base.legs.length!==1||base.legs.some(l=>l.to||l.at||l.entry)||base.deadline)return;
  let q=text.normalize('NFKC').replace(/\s+/gu,'');
  const day=q.match(/(?:\d{4}年)?\d{1,2}月\d{1,2}[日号]|\d{4}[-/]\d{1,2}[-/]\d{1,2}/u)?.[0];
  if(!day||/(?:明年|今年|后年|去年)|[往返]程|(?:不|无|不要|不用|无需)托运|先去|只在|不打车/.test(q)||/中转|途[经径]|经停|经过|经由|(?<!不)转机|换乘|返回|往返|回程|停留|不坐|不要|不想|不乘|预算|最晚|之前|以前|送到|接机|旅馆|住店|入住|接着|然后|再去|接送/.test(q))return;
  const date=resolveDate(day,today);
  if(!date)return;
  q=q.replace(day,'');
  const party=q.match(/(?<!\d)([1-9]\d?|[一二两三四五六七八九])个?(?:人|成人|大人)/u);
  const people=party?(Number(party[1])||(party[1]==='两'?2:'零一二三四五六七八九'.indexOf(party[1]))):base.people;
  q=q.replace(party?.[0]??'','');
  const clock=q.match(/(早上|上午|下午|晚上)?([01]?\d|2[0-3])(?:[:点时]([0-5]\d)分?|点|时)(?:以后|之后)?(?:出发)?/);
  let start=base.start==='08:00'&&wantsEarlyArrival(q)?'05:00':base.start;
  if(clock){
    if(/(?:前|到|抵达|之前)/.test(q.slice(clock.index!+clock[0].length,clock.index!+clock[0].length+2)))return;
    const h=Number(clock[2]);
    const hour=/下午|晚上/.test(clock[1]??'')&&h<12?h+12:h;
    start=String(hour).padStart(2,'0')+':'+(clock[3]??'00');
    q=q.replace(clock[0],'');
  }
  const bag=/(?:需要|需|有)?托运(?:行李)?/u.test(q);
  const metro=/[,。]优先地铁[,。]*$/u.test(q);
  if(metro)q=q.replace(/[,。]优先地铁[,。]*$/u,'');
  const taxi=/打车|出租车/.test(q),rail=/高铁|动车|火车/.test(q);
  const mode:TripMode=metro?'地铁':taxi?'打车':rail?q.includes('火车')?'火车':'高铁':'飞机';
  if(metro&&(taxi||rail||base.preferences?.excluded?.includes('地铁'))||taxi&&rail||bag&&mode!=='飞机')return;
  const direct=/直达|直飞|不换车|不转机/.test(q);
  q=q.replace(/(?:需要|需|有|带)?托运(?:行李)?|带行李(?=[,。]|$)|比较直飞航班|比较不同出发时间|优先票价低的|尽量少花钱|尽量早到|尽早到达|越早到越好|尽早抵达|最早到达|(?:上午|早上)出发|经济舱|不换车|不转机|直达|仅考虑直飞/g,'')
    .replace(/(?:只坐|乘坐|只乘|乘|坐|只)?(?:高铁|动车|火车|打车|出租车)/g,'')
    .replace(/(?:^|,)(?:上午|早上|直飞)(?=[,。]|$)/g,'').replace(/^[,。]+|[,。]+$/g,'');
  const parts=q.match(/^从?([^,。]{2,36}?)(?:出发)?(直飞|飞往|飞|到|去|至|→)([^,。]{2,36})$/u);
  if(!parts)return;
  const [,origin,verb,to]=parts;
  if(origin===to||[origin,to].some(v=>/[到去至→]|分[钟鐘]|\d+点|\d+时|[年月日号]$|\d{7}|[<>@/]|[再然后]去/u.test(v)))return;
  if(mode==='飞机'){
    const a=airportMatch(origin),b=airportMatch(to);
    if(!a||!b||a.city===b.city||!a.airport&&!origin.endsWith('机场')||!b.airport&&!to.endsWith('机场'))return;
  }else{
    if(verb.includes('飞')||q.includes('经'))return;
    if(rail&&![origin,to].every(v=>/^[\p{Script=Han}·]{1,10}站$/u.test(v)))return;
    if((taxi||metro)&&![origin,to].every(v=>/^[\p{Script=Han}A-Za-z0-9()·-]{2,36}(?:街道|路|站|小区|村|机场|航站楼|酒店|广场|馆|大厦|大学|门|公园|中心|喷泉|塔|滩|楼)$/u.test(v)))return;
  }
  const leg={...newLeg(to),mode,bag,buffer:mode==='飞机'?90:rail?30:0};
  const route=describeRoute({...base,date,start,origin,people,legs:[leg],
    preferences:metro?{...base.preferences,preferred:['地铁']}:direct&&!taxi?{...base.preferences,direct:true}:base.preferences},origin+' → '+to);
  route.option.title=route.option.title.slice(0,32);
  route.option.reason=metro?'地铁优先，按起终点一次查全程，避免站内换乘重复计费。':taxi?'按指定的上下车点查单车参考价，地点不明确时请先确认位置。':
    '按指定起终点查班次，预留 '+leg.buffer+' 分钟办理出发手续。';
  return route;
}

// Station concourses are boarding buffers, not new ticket endpoints.
// Preserve explicitly requested dwell times and already-booked segments.
export function foldBoardingStops(p:TripPlan):TripPlan{
  if(p.version||p.legs.some(l=>l.entry||l.ticket||l.hotel))return p;
  const legs=p.legs.slice();
  for(let i=legs.length-2;i>=0;i--){
    const prev=i?legs[i-1].to:p.origin,l=legs[i],next=legs[i+1];
    const exiting=l.mode==='步行'&&['地铁','打车','公交','机场巴士'].includes(next.mode)&&
      /(?:站|机场)$/.test(prev)&&l.to.startsWith(prev)&&/^(?:出站层|出站口|到达层(?:打车点)?|到达厅)$/u.test(l.to.slice(prev.length));
    if(!exiting&&!ticketMode(next.mode)||!['步行','其他','打车','地铁','公交','机场巴士'].includes(l.mode)||l.at||l.notBefore||l.until||
      l.estimate!==null||l.quotes.length||l.pickup||l.dropoff||l.transfer||l.bag&&!next.bag)continue;
    const checkIn=l.mode==='其他'&&next.mode==='飞机'&&prev===l.to+'值机区'&&i>0&&
      legs[i-1].mode==='步行'&&(i>1?legs[i-2].to:p.origin)===l.to&&!legs[i-1].stay&&!legs[i-1].at&&!legs[i-1].notBefore&&
      !legs[i-1].until&&!legs[i-1].pickup&&!legs[i-1].dropoff&&!legs[i-1].quotes.length&&legs[i-1].estimate===null;
    const same=prev===l.to||sameAirport(prev,l.to)||checkIn;
    if(!same&&(!['步行','其他'].includes(l.mode)||!l.to.startsWith(prev)||!/(?:车站|站|机场)$/.test(prev)))continue;
    if(!same&&!exiting&&!/^(?:候车|出发|候机|进站|检票|安检|值机)(?:大厅|层|厅|口|区)?$/u.test(l.to.slice(prev.length)))continue;
    if(!checkIn&&!/(?:站|机场)$/.test(prev)&&!airportMatch(prev)?.airport)continue;
    const buffer=next.buffer+l.buffer+l.stay+(l.travel??(exiting&&airportMatch(prev)?.airport?30:0));
    if(buffer>1440)continue;
    // Show a real stopover as dwell at the preceding arrival, not as a
    // second paid leg. An exit walk still consumes time before pickup.
    if(l.stay&&i&&legs[i-1].stay+l.stay<=366*1440&&!legs[i-1].until){
      legs[i-1]={...legs[i-1],stay:legs[i-1].stay+l.stay};
      legs.splice(i,2,{...next,buffer:buffer-l.stay});
    }else legs.splice(i,2,{...next,buffer});
  }
  return legs.length===p.legs.length?p:{...p,legs};
}

function sameAirport(a:string,b:string){
  const code=airportMatch(a)?.airport;
  return !!code&&airportMatch(b)?.airport===code&&airportTerminal(a)===airportTerminal(b);
}

// A request allowing a connection still ends at the requested airport.
// Discard invented hotel shuttles only when *both* airports match and
// the entire remainder of the request has been accounted for.
export function pinFlightEndpoints(plan:TripPlan,text:string){
  if(plan.version||plan.legs.some(l=>l.entry||l.ticket||l.hotel||l.at||l.until||l.notBefore))return plan;
  const q=text.normalize('NFKC').replace(/\s+/gu,'');
  if(!/(?:允许|可以|可)(?:中转|转机)/u.test(q))return plan;
  const pair=q.replace(/(?:\d{4}[年./-])?\d{1,2}[月./-]\d{1,2}[日号]?/u,'')
    .replace(/(?<!\d)[1-9]\d?个?(?:成人|人)/u,'').replace(/(?:允许|可以|可)(?:中转|转机)/u,'')
    .replace(/^[,。]+|[,。]+$/gu,'')
    .match(/^从?([^,。]+?)(?:出发)?(?:前往|到|飞往|去|至|飞)([^,。]+)$/u);
  if(!pair)return plan;
  const first=plan.legs.findIndex(l=>l.mode==='飞机'),last=plan.legs.findLastIndex(l=>l.mode==='飞机');
  if(first<0||!first&&last===plan.legs.length-1)return plan;
  if(!sameAirport(pair[1],first?plan.legs[first-1].to:plan.origin)||!sameAirport(pair[2],plan.legs[last].to))return plan;
  const outer=[...plan.legs.slice(0,first),...plan.legs.slice(last+1)];
  if(outer.some(l=>!['打车','地铁','步行','机场巴士','公交'].includes(l.mode)||l.stay||l.quotes.length||l.estimate!==null||l.pickup||l.dropoff||l.transfer))return plan;
  return {...plan,origin:pair[1],legs:plan.legs.slice(first,last+1)};
}

// A direct comparison starts at the user's place. Send neither a guessed
// pickup lane nor a guessed metro entrance to the map provider.
export function compareLocalRides(text:string,today:string,base:TripPlan):Draft[]{
  const q=text.normalize('NFKC');
  const pair=/(?:比较)?(地铁|公交|公共交通)(?:或(?:者)?|和|与|、)打车(?=[,。]|$)/u;
  const match=q.match(pair);
  if(!match)return [];
  const taxi=explicitRoute(q.replace(pair,'打车'),today,base);
  if(!taxi||taxi.draft.legs[0].mode!=='打车')return [];
  const mode=match[1]==='地铁'?'地铁':'公交';
  const p=taxi.draft,pref=base.preferences;
  const transport=describeRoute({...p,legs:[{...p.legs[0],mode}]},match[1]+'接驳');
  if(match[1]!=='公共交通'&&!pref?.only?.length&&!pref?.excluded?.includes(mode)){
    transport.draft.preferences={...pref,only:[mode],preferred:pref?.preferred?.filter(m=>m!==mode)};
  }
  transport.option.reason='按指定地点查'+match[1]+'，首末班、步行与换乘以地图返回为准。';
  return [taxi,transport];
}

// A transport-only request ends at the named attraction. Do not turn
// an inferred museum visit or overnight stay into a paid add-on. Leave
// explicit visits, nights, stopovers and any existing arrangements intact.
function finishAtDestination(p:TripPlan,text:string){
  if(p.version||/酒店|宾馆|住宿|入住|住[在一两几]|过夜|玩|参观|游|门票|景区|游览|观光|打卡|停留|途[经径]|换乘|返程|往返|第二天|次日|回家/.test(text))return p;
  const target=text.normalize('NFKC').replace(/\s+/gu,'')
    .match(/再(?:去|到|前往)([\p{Script=Han}]{3,32})(?:,地铁优先)?[。.]?$/u)?.[1];
  const last=p.legs.at(-1);
  if(!target||!last||!['住宿','门票'].includes(last.mode)||last.mode==='住宿'&&last.stay||last.lodging)return p;
  const trip=p.legs.slice(0,-1),end=trip.at(-1);
  if(!end||end.to.length<2||!target.endsWith(end.to)||last.mode==='门票'&&last.to!==end.to)return p;
  const start=trip.findLastIndex(l=>!!ticketMode(l.mode))+1;
  const local=trip.slice(start);
  if(!start||!local.length||local.some(l=>!['地铁','公交','步行','打车'].includes(l.mode)||l.stay)||
    p.legs.slice(start).some(l=>l.entry||l.at||l.until||l.notBefore||l.ticket||l.hotel||l.transfer||l.pickup||l.dropoff||l.estimate!==null||l.quotes.length))return p;
  if(local.length>1&&!local.slice(1).every(l=>l.mode==='步行'))return p;
  const leg={...local[0],to:target,detail:'按指定终点核对接驳，包含沿途换乘与步行。'};
  if(local.length>1)leg.travel=local.every(l=>l.travel!==null)?local.reduce((n,l)=>n+l.travel!,0):null;
  return {...p,legs:[...trip.slice(0,start),leg]};
}

// In an unbooked model suggestion, the wait belongs to the timeline. Do
// not send “候车” as part of the station name to rail and map providers.
function boardingEndpoints(p:TripPlan,text:string){
  const plan=foldBoardingStops(p);
  if(plan.version||plan.legs.some(l=>l.entry||l.ticket||l.hotel||l.transfer||l.quotes.length))return plan;
  const fixed=/必须|准时|固定|指定|锁定|已[购订買买]|发车|开车|起飞|航班号|车次|[A-Z]\d{2,5}|(?:点|时|:\d\d)(?:整|半|\d+分)?的?(?:高铁|动车|列车|火车|航班|飞机)/iu.test(text.normalize('NFKC').replace(/\s+/gu,''));
  const legs=plan.legs.map((leg,i)=>{
    if(leg.pickup||leg.dropoff||leg.estimate!==null||leg.charges)return leg;
    const next=plan.legs[i+1];
    if(next&&ticketMode(next.mode)&&['其他','打车','地铁','公交','机场巴士','步行'].includes(leg.mode)){
      const clean=next.mode==='飞机'?leg.to.replace(/(机场)候机(?:大厅|区|厅)?$/u,'$1'):
        leg.to.replace(/(站)候车(?:大厅|区|厅)?$/u,'$1');
      if(clean!==leg.to&&clean.length>2)return {...leg,to:clean};
    }
    // Only remove a synthetic constraint when the model folded the wait
    // into the first ticket and duplicated the start as an impossible departure.
    if(!i&&!fixed&&plan.legs.length<p.legs.length&&ticketMode(leg.mode)&&leg.buffer>0&&
      leg.at===p.date+'T'+p.start&&leg.travel===null&&p.legs[0].mode==='其他'&&
      p.legs[0].travel===0&&p.legs[0].stay>0&&p.legs[0].to.startsWith(p.origin)){
      return {...leg,at:'',detail:'按 '+p.start+' 到站，预留 '+leg.buffer+' 分钟后匹配可乘班次。'};
    }
    return leg;
  });
  return legs.some((l,i)=>l!==plan.legs[i])?{...plan,legs}:plan;
}

export function normalizeStops(p:TripPlan,text:string){
  let plan=finishAtDestination(boardingEndpoints(pinFlightEndpoints(p,text),text),text);
  const target=text.normalize('NFKC').match(/(?:到|去|至)([\p{Script=Han}]{2,6}市[\p{Script=Han}]{1,6}[区县][\p{Script=Han}]{2,18})(?=[,。]|$)/u)?.[1];
  const end=plan.legs.at(-1);
  if(target&&end&&!plan.version&&!end.entry&&!end.pickup&&!end.dropoff&&['步行','打车','公交','地铁'].includes(end.mode)&&
    end.to.length>=2&&target!==end.to&&target.endsWith(end.to)&&!plan.legs.some(l=>l.ticket||l.hotel||l.transfer||l.quotes.length)){
    plan={...plan,legs:[...plan.legs.slice(0,-1),{...end,to:target}]};
  }
  const last=plan.legs.at(-1);
  if(plan.version||!last||!ticketMode(last.mode)||last.at||last.notBefore||last.entry||last.ticket||
    !sameAirport(plan.origin,last.to)&&plan.origin!==last.to||!/(?:当天|当日)(?:晚上|晚间)(?:坐飞机|乘飞机|坐高铁|乘高铁)?(?:原路)?(?:返|回)/u.test(text))return plan;
  // An evening return is a lower bound, never a made-up service time.
  return {...plan,legs:[...plan.legs.slice(0,-1),{...last,notBefore:plan.date+'T18:00'}]};
}

// If the model resolved airport shorthand correctly, retain its airport
// labels, check-in window and departure time. Dates with a user-written year
// and times with an explicit clock always win over inferred defaults.
export function matchesSpecified(d:TripPlan,p:TripPlan,text:string){
  const l=p.legs[0],leg=d.legs[0];
  if(d.legs.length!==1||d.people!==p.people||leg.mode!==l.mode||leg.bag!==l.bag||
    leg.at||leg.until||leg.notBefore||leg.stay||d.deadline)return false;
  const q=text.normalize('NFKC').replace(/\s+/gu,'');
  const exact=d.origin===p.origin&&leg.to===l.to;
  if(l.mode!=='飞机')return exact&&d.date===p.date&&d.start===p.start&&d.budget===p.budget;
  if(!exact&&(!sameAirport(d.origin,p.origin)||!sameAirport(leg.to,l.to)))return false;
  if(p.budget!==null&&d.budget!==p.budget||d.date.slice(4)!==p.date.slice(4))return false;
  if(d.date!==p.date&&(/\d{4}[年/-]/u.test(q)||d.date<p.date))return false;
  if(d.start!==p.start&&/\d[:点时]|上午|早上|下午|晚上/u.test(q))return false;
  return leg.buffer>=l.buffer;
}
