import {airportMatch,airportTerminal,localMinute,localStamp} from './trip-airports.js';
import {flyaiLink} from './trip-links.js';
import {serviceMinutes,serviceOffer,type ServiceOffer,type SplitTicket,type TravelQuery} from './trip-services.js';

// These are two independent tickets. No provider has quoted or guaranteed
// the combined journey. Keep the original offers and URLs separate.
function flight(o:ServiceOffer){
  const leg=serviceOffer.safeParse(o).data;
  if(!leg||leg.price===null||leg.historical||leg.foreign||!['直达','直飞'].includes(leg.via??'')||
    !/^[A-Z\d]{2}\d{1,4}$/u.test(leg.number)||leg.seat!=='经济舱')return;
  const url=new URL(leg.url);
  if(leg.source==='飞猪'?!flyaiLink(url):leg.source!=='TourMind'||url.origin!=='https://www.google.com'||url.pathname!=='/travel/flights')return;
  const from=airportMatch(leg.from),to=airportMatch(leg.to);
  if(!from?.airport||!to?.airport||from.city===to.city||from.zone!==leg.fromZone||to.zone!==leg.toZone)return;
  const start=localMinute(leg.date+'T'+leg.depart,from.zone),duration=serviceMinutes(leg);
  if(!Number.isFinite(start)||!Number.isFinite(duration)||duration<=0)return;
  return {start,end:start+duration,from,to,price:leg.price};
}

export function checkSplit(q:TravelQuery,legs:SplitTicket,now=Date.now()){
  if(q.mode!=='飞机'||!Array.isArray(legs)||legs.length!==2)return;
  const [first,next]=legs,a=flight(first),b=flight(next);
  if(!a||!b||first.date!==q.date||a.start*60000<=now||a.to.airport!==b.from.airport||
    a.from.city===b.to.city||!airportMatch(q.from)?.codes.includes(a.from.airport!)||
    !airportMatch(q.to)?.codes.includes(b.to.airport!))return;
  const pin=airportTerminal(q.from),end=airportTerminal(q.to);
  if(pin&&pin!==airportTerminal(first.from)||end&&end!==airportTerminal(next.to))return;
  const wait=b.start-a.end,arrive=airportTerminal(first.to),depart=airportTerminal(next.from);
  const change=!!(arrive&&depart&&arrive!==depart);
  // Conservative search filters, never a promise about a minimum connection.
  const buffer=q.bag||change?210:180;
  if(wait<buffer||wait>16*60||b.end-a.start>48*60)return;
  const overnight=localStamp(a.end,a.to.zone).slice(0,10)!==next.date;
  const days=(Date.parse(next.date)-Date.parse(first.date))/86400000+next.days;
  return {legs,hub:a.to.airport!,wait,buffer,overnight,change,days,minutes:b.end-a.start,price:Math.round((a.price+b.price)*100)/100};
}
export type CheckedSplit=NonNullable<ReturnType<typeof checkSplit>>;
