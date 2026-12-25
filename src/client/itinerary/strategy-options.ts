import {connectionStop} from '../../shared/trip-connection';
import {ticketMode,schedulePlan,type TripPlan} from '../../shared/trip-plan';

export type Strategy='时间优先'|'价格优先'|'舒适优先';
type Timing=ReturnType<typeof schedulePlan>;

// Count inconvenience separately from elapsed time: a short red-eye need
// not be the comfortable trip. Only count time spent at a connection, never
// free time before departure or a planned stay in the destination city.
export function comfortFactors(p:TripPlan,t:Timing){
  let night=0,overnight=0,waiting=0,tight=0,stops=0,nightTransfer=0;
  const layovers:string[]=[];
  let tickets=0,directMinutes:number|null=null;
  const late=(clock:string)=>clock<'06:00'||clock>='23:00';
  p.legs.forEach((l,i)=>{
    if(ticketMode(l.mode))tickets++;
    const o=l.ticket?.offer;
    if(!o)return;
    // travel already uses the two airports' local time zones. A single
    // through ticket can still include a connection or a stop.
    if(!o.number.includes('+'))directMinutes=l.travel;
    const crosses=o.days>0&&(o.depart>o.arrive||(l.travel??0)>=720);
    if(crosses)overnight++;
    if(late(o.depart)||late(o.arrive)||crosses)night++;
    if(o.via&&!/^(?:直飞|直达|不经停)$/u.test(o.via))stops++;
    const stop=l.mode==='飞机'&&connectionStop(o,l.travel);
    if(stop){
      waiting+=stop.minutes;
      if(stop.overnight)nightTransfer++;
      if(stop.change)stops++;
      layovers.push(o.via!);
    }
    const prior=p.legs[i-1],gap=t.rows[i].margin;
    if(!prior||!ticketMode(prior.mode)||prior.stay||prior.until||gap===null||gap<0)return;
    const before=t.rows[i-1],after=t.rows[i];
    // Include required transfer time. A long layover does not become
    // restful just because the mandatory check-in buffer is longer.
    if(before.arriveAt!==null&&after.departAt!==null){
      waiting+=Math.max(0,after.departAt-before.arriveAt);
      if(before.toZone===after.fromZone&&before.arrive.slice(0,10)<after.depart.slice(0,10))nightTransfer++;
    }
    if(gap<20)tight++;
  });
  // Catch flights that look like daytime trips but require a pre-dawn
  // pickup or leave the party travelling home late at night.
  const lateRide=t.rows.some((r,i)=>!ticketMode(p.legs[i].mode)&&!['门票','住宿'].includes(p.legs[i].mode)&&
    (r.depart&&late(r.depart.slice(11))||r.arrive&&late(r.arrive.slice(11))));
  const effort=(t.changes+stops)*40+night*70+(overnight+nightTransfer)*60+Number(lateRide)*35+tight*40+waiting/6;
  return {night,overnight,nightTransfer,layovers,waiting,tight,lateRide,effort,directMinutes:tickets===1&&!stops?directMinutes:null};
}

type Candidate={t:Timing;feasible:boolean;risk:number;preference:number;gaps:string;cost:number;duration:number;
  draft:TripPlan;comfort:number;effort:number;unpriced:number;changesKnown:boolean;startingRoom:boolean;directMinutes:number|null};

// Missing charges, unlike recorded zeroes, are part of the comparison
// basis. Prefer totals that include all supplements. A common unpriced
// local ride can still support comparing the known subtotal.
export function strategyOptions<T extends Candidate>(items:T[],scope:(p:TripPlan)=>string){
  const labels=new Map<T,Strategy[]>();
  const usable=items.filter(s=>s.feasible&&!s.t.rows.some(r=>r.stale));
  if(usable.length<2)return labels;
  const quality=(a:T,b:T)=>a.unpriced-b.unpriced||a.risk-b.risk||a.t.missing-b.t.missing||Number(a.startingRoom)-Number(b.startingRoom);
  const best=usable.reduce((a,b)=>quality(a,b)<=0?a:b);
  const group=scope(best.draft);
  // An unavailable fare for an otherwise timed local ride should not turn
  // a longer journey into the fastest. Soft preferences only break ties.
  const timed=usable.filter(s=>s.unpriced===best.unpriced&&s.risk===best.risk&&scope(s.draft)===group);
  if(timed.length<2)return labels;
  const peers=timed.filter(s=>s.t.missing===best.t.missing);
  const goals:{tag:Strategy;winners:T[]}[]=[];
  const add=(tag:Strategy,options:T[],value:(s:T)=>number)=>{
    if(options.length<2)return;
    const floor=Math.min(...options.map(value));
    if(!Number.isFinite(floor)||!options.some(s=>value(s)>floor))return;
    goals.push({tag,winners:options.filter(s=>value(s)===floor)});
  };
  const priced=peers.filter(s=>!s.unpriced&&s.t.subtotal>0&&!s.startingRoom);
  const pending=Math.min(...priced.map(s=>s.t.unconfirmed));
  const comparable=priced.filter(s=>s.t.unconfirmed===pending);
  const floor=Math.min(...comparable.map(s=>s.cost));
  // If the lowest visible number has no like-for-like peer, still let
  // two comparable routes compete. Their scope is shown on the cards.
  const basis=comparable.find(s=>s.cost===floor&&comparable.some(p=>p.gaps===s.gaps&&p.cost>floor))??
    comparable.filter(s=>comparable.some(p=>p.gaps===s.gaps&&p.cost>s.cost)).sort((a,b)=>a.cost-b.cost)[0];
  if(basis)add('价格优先',comparable.filter(s=>s.gaps===basis.gaps),s=>s.cost);
  add('时间优先',timed,s=>s.duration);
  // An unknown walk must not beat a measured one by being counted as zero.
  const comfortable=peers.filter(s=>s.changesKnown);
  const measured=comfortable.every(s=>s.t.walkMeters!==null);
  const burden=(s:T)=>measured?s.comfort:s.effort;
  const lightest=Math.min(...comfortable.map(burden));
  const tied=comfortable.filter(s=>burden(s)===lightest);
  // A later service may require materially less time on board. Compare
  // with the fastest existing contender, never a slow outlier. Ignore
  // small variations and compare only direct services of the same mode.
  const sameMode=new Set(tied.map(s=>s.draft.legs.find(l=>ticketMode(l.mode))?.mode)).size===1;
  const shortest=Math.min(...tied.map(s=>s.directMinutes??Infinity));
  const fastest=Math.min(...tied.map(s=>s.duration));
  const threshold=shortest<60?10:shortest<120?15:20;
  const compareRides=sameMode&&tied.every(s=>s.directMinutes!==null&&
    (s.duration>fastest||s.directMinutes-shortest>=threshold));
  add('舒适优先',comfortable,s=>burden(s)>lightest?2:compareRides&&s.directMinutes!==shortest?1:0);

  // If an itinerary achieves multiple minima, keep them on the same card.
  // Break genuine ties by another observed advantage rather than by whether
  // the itinerary already has a label.
  const votes=new Map<T,number>();
  for(const {winners} of goals)for(const s of winners)votes.set(s,(votes.get(s)??0)+1);
  for(const {tag,winners} of goals){
    const winner=winners.sort((a,b)=>Number(labels.has(b))-Number(labels.has(a))||votes.get(b)!-votes.get(a)!||
      a.t.missing-b.t.missing||a.t.unconfirmed-b.t.unconfirmed||a.preference-b.preference||a.duration-b.duration||a.effort-b.effort||
      (a.gaps===b.gaps?a.cost-b.cost:0))[0];
    labels.set(winner,[...labels.get(winner)??[],tag]);
  }
  return labels;
}
