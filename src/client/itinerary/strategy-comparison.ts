import {connectionStop} from '../../shared/trip-connection';
import {airportMatch,airportTerminal} from '../../shared/trip-airports';
import {hotelLabel} from '../../shared/trip-hotels';
import {type TripPlan,type schedulePlan} from '../../shared/trip-plan';
import {serviceNumber} from '../../shared/trip-services';

type Timing=ReturnType<typeof schedulePlan>;

// Fold spelling variants without erasing branch names or explicit terminals.
export const hotelId=(name:string)=>hotelLabel(name).toLowerCase().replace(/[\s()·]/gu,'');
function stopId(name:string){
  const port=airportMatch(name)?.airport;
  return port?[port,airportTerminal(name)]:name.normalize('NFKC').trim();
}
const modeId=(l:TripPlan['legs'][number])=>l.mode==='火车'&&l.ticket&&/^[GDC]\d/u.test(l.ticket.offer.number)?'高铁':l.mode;
export function itineraryId(p:TripPlan){
  return JSON.stringify([stopId(p.origin),p.date,p.people,p.legs.map(l=>[
    stopId(l.to),modeId(l),l.at,l.stay,l.ticket&&serviceNumber(l.ticket.offer),
    l.hotel&&hotelId(l.hotel.offer.name),l.pickup,l.dropoff,l.entry?.id,
    l.lodging&&[l.lodging.checkIn,l.lodging.checkOut,l.lodging.rooms],
  ])]);
}
function cityEndpoint(place:string){
  const city=airportMatch(place.replace(/出发地$/u,''));
  return city&&!city.airport?['city',city.city]:stopId(place);
}
export function tripScope(p:TripPlan){
  return JSON.stringify([p.date,p.people,cityEndpoint(p.origin),cityEndpoint(p.legs.at(-1)!.to),
    p.legs.flatMap(l=>l.lodging?[[l.lodging.city,l.lodging.checkIn,l.lodging.checkOut,l.lodging.rooms]]:[]),
    // Omitting a booked stop or an admission must never look like a saving.
    p.legs.filter(l=>l.entry||l.mode==='门票'||(l.mode==='住宿'?!l.lodging:l.stay||l.until))
      .map(l=>[stopId(l.to),l.entry?.id,l.mode==='门票'||l.mode==='住宿'?l.mode:'',l.stay,l.until])]);
}

// The same words “市区酒店” can lead to different taxi fares. Use the
// selected branch when comparing unpriced rides, just as transferFor does.
// The service number or seller alone is not a different route.
export function comparisonKeys(p:TripPlan,t:Timing){
  const hotels=p.legs.map(l=>l.hotel?hotelId(l.hotel.offer.name):'');
  const shape:unknown[]=[],gaps:unknown[]=[],departures:number[]=[];
  let stage=0,flights=0,flightExtras=false,startingRoom=false;
  const lengths:number[]=[0];
  p.legs.forEach((l,i)=>{
    const r=t.rows[i];
    if(l.mode==='住宿'){stage++;flights=0;lengths.push(0);}
    if(l.mode==='飞机')lengths[stage]=++flights;
    if(l.hotel?.offer.kind==='reference'){
      startingRoom=true;
      gaps.push([stage,'starting-rate',hotels[i]]);
    }
    const stop=l.mode==='飞机'&&l.ticket&&connectionStop(l.ticket.offer,l.travel);
    // Two departures through the same airport are one route, even if
    // their layover lengths differ. Timing remains a separate advantage.
    const via=stop?stop.hub:l.ticket?.offer.via;
    shape.push([modeId(l),i===p.legs.length-1?cityEndpoint(l.to):stopId(l.to),l.pickup,l.dropoff,
      l.transfer?.modes,via&&!/^(?:直飞|直达|不经停)$/u.test(via)?via:undefined]);
    if(l.ticket&&r.departAt!==null)departures.push(r.departAt);
    if(r.cost===null||r.extras.unconfirmed){
      const from=l.pickup?stopId(l.pickup):hotels[i-1]||stopId(r.from);
      const to=l.dropoff?stopId(l.dropoff):p.legs[i+1]?.to===l.to&&hotels[i+1]||stopId(l.to);
      if(r.cost===null)gaps.push([stage,'missing',l.mode,from,to,l.bag]);
      const due=r.extras.due.filter(k=>r.extras.saved?.[k]===undefined);
      if(due.length&&l.mode==='飞机')flightExtras=true;
      if(due.length)gaps.push([stage,l.mode,due,l.mode==='飞机'?[flights,from,to]:undefined,
        due.includes('tax')?(l.hotel?.offer.taxIncluded??l.ticket?.offer.taxIncluded):undefined,
        due.includes('baggage')?l.ticket?.offer.bag:undefined,
        due.includes('toll')?[l.transfer?.toll,l.transfer?.vehicles]:undefined]);
    }
  });
  if(flightExtras)gaps.push(['flight-counts',lengths]);
  return {shape:JSON.stringify(shape),hotel:JSON.stringify(hotels.filter(Boolean)),departures,
    gaps:JSON.stringify(gaps),scope:tripScope(p),startingRoom};
}

type Option=ReturnType<typeof comparisonKeys>&{
  draft:TripPlan;t:Timing;duration:number;cost:number;risk:number;preference:number;effort:number;
};

// Among filler slots prefer a useful change of route, hotel or departure
// window. A detour with a worse fare, time and comfort is a last resort.
export function similarity(s:Option,chosen:Option[]){
  let overlap=0;
  let savesMoney=false,savesTime=false;
  for(const v of chosen){
    const comparable=v.scope===s.scope&&v.gaps===s.gaps&&v.hotel===s.hotel;
    if(comparable&&v.preference<=s.preference&&v.risk<=s.risk&&v.cost<s.cost&&v.duration<s.duration&&v.effort<s.effort&&
      (s.t.walkMeters===null||v.t.walkMeters!==null&&v.t.walkMeters<=s.t.walkMeters))return 5;
    if(v.shape!==s.shape)continue;
    if(v.hotel!==s.hotel)overlap=Math.max(overlap,1);
    else{
      if(comparable){
        savesMoney||=s.cost<v.cost;
        savesTime||=s.duration<v.duration;
      }
      if(v.departures.some((d,i)=>Math.abs(d-s.departures[i])>=30))overlap=Math.max(overlap,3);
      else overlap=Math.max(overlap,4);
    }
  }
  // Between a cheap late service and an early expensive one, keep a
  // real compromise ahead of a different departure window alone.
  return savesMoney&&savesTime?1:overlap;
}

// Suppress a filler only when a like-for-like option is no worse on every
// observed dimension and there is a substantial penalty. A later departure
// on the same route is useful even if more time elapses before departure.
export function poorAlternative(s:Option,better:Option){
  if(s.scope!==better.scope||s.gaps!==better.gaps||s.risk<better.risk||s.preference<better.preference||
    s.cost<better.cost||s.duration<better.duration||s.effort<better.effort||s.t.changes<better.t.changes||
    s.t.walkMeters!==null&&better.t.walkMeters!==null&&s.t.walkMeters<better.t.walkMeters)return false;
  const premium=Number.isFinite(s.cost)&&s.cost-better.cost>=Math.max(better.cost/2,200*s.draft.people);
  const detour=s.duration-better.duration>=Math.max(90,better.duration/2);
  return premium||detour&&s.shape!==better.shape;
}
