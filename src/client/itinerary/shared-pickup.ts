import {schedulePlan,type TripPlan} from '../../shared/trip-plan';
import {serviceExpired,type TransferQuery,type TravelResponse} from '../../shared/trip-services';
import {canShareStop} from './hotel-transfer';
import {sameStop} from './saved-stops';
import {clearIncompatible,preferenceConflict,type Choice} from './service-plans';
import {clearTransfer,mappedLeg,transferFor} from './transfer-plans';
import {transferId} from './transfer-queries';

type Provider=NonNullable<TransferQuery['provider']>;
type Job={index:number;leg:number;plan:TripPlan;query:TransferQuery};
type Fetch=(queries:TransferQuery[])=>Promise<TravelResponse>;

// Only fill missing first-mile fares in other new plans. An explicitly set
// pickup, an existing estimate, an order or an earlier edit takes precedence.
export function pickupPeers(choices:Choice[],current:number){
  const seed=choices[current]?.draft;
  if(!seed||seed.version||seed.legs.some(l=>l.entry))return [];
  return choices.flatMap(({draft:p,adjusted},index)=>{
    if(index===current||p.version||adjusted||p.date!==seed.date||p.people!==seed.people||
      !sameStop(seed.origin,p.origin)||p.legs.some(l=>l.entry)||!canShareStop(p.legs[0],'pickup')||
      p.legs[0].dropoff||schedulePlan(p).rows[0].cost!==null)return [];
    return [index];
  });
}

function prepare(p:TripPlan,index:number,leg:number,stop:string,provider:Provider):Job|undefined{
  const reverse=leg!==0,field=reverse?'dropoff':'pickup';
  const row=p.legs[leg];
  if(!canShareStop(row,field)||schedulePlan(p).rows[leg].cost!==null)return;
  const next={...clearTransfer(row),[field]:stop,travel:null,estimate:null,detail:undefined};
  const plan={...p,legs:p.legs.map((l,i)=>i===leg?next:l)};
  const query=transferFor(plan,leg,provider);
  if(query&&query[reverse?'to':'from']===stop)return {index,leg,plan,query};
}

// Reuse only responses from this edit with identical endpoints, departure
// minute, mode, provider and rules. Each plan still calculates its own fare.
export async function shareConfirmedPickup(choices:Choice[],current:number,confirmed:TripPlan,provider:Provider,
  includeReturn:boolean,replies:TravelResponse[],fetch:Fetch){
  const result=choices.slice(),peers=pickupPeers(choices,current);
  const stop=confirmed.legs[0].pickup;
  let updated=0,returns=0,requestedReturns=0;
  async function apply(jobs:Job[]){
    const issues=()=>replies.flatMap(r=>r.transferIssues??[]);
    const matches=()=>new Map(replies.flatMap(r=>r.transfers??[]).map(t=>[transferId(t),t]));
    const seen=matches();
    const missing=new Map(jobs.filter(j=>!seen.has(transferId(j.query))).map(j=>[transferId(j.query),j.query]));
    if(missing.size&&!issues().some(x=>x.blocked))replies.push(await fetch([...missing.values()]));
    const fares=matches();
    for(const {index,leg,plan,query} of jobs){
      const id=transferId(query),item=fares.get(id);
      if(!item||item.fare===null||item.checkedAt&&serviceExpired({checkedAt:item.checkedAt})||
        issues().some(x=>transferId(x.query)===id&&(x.blocked||x.endpoint)))continue;
      const choice=result[index],prior=choice.draft;
      const priced=mappedLeg(plan,leg,{results:[],transfers:[item]});
      if(priced===plan)continue;
      const draft=clearIncompatible(priced,prior),t=schedulePlan(draft);
      // Don't damage a valid itinerary when a longer approach misses its
      // departure, changes an overnight stay or invalidates another quote.
      if(!t.rows[leg].mapped||preferenceConflict(draft)||t.left!==null&&t.left<0||
        t.rows.some((row,i)=>row.margin!==null&&row.margin<0||row.stay<0||
          draft.legs[i].lodging&&row.arrive.slice(0,10)!==draft.legs[i].lodging?.checkIn)||
        prior.legs.some((l,i)=>l.ticket&&!draft.legs[i].ticket||l.hotel&&!draft.legs[i].hotel||
          i!==leg&&l.transfer&&!draft.legs[i].transfer))continue;
      result[index]={...choice,draft,label:'已调整',adjusted:true};
      if(leg===0)updated++;else returns++;
    }
  }
  if(stop&&confirmed.legs[0].transfer?.provider===provider){
    const outbound=peers.flatMap(i=>prepare(choices[i].draft,i,0,stop,provider)??[]);
    await apply(outbound);
    if(includeReturn&&confirmed.legs.at(-1)?.dropoff===stop){
      const back=peers.flatMap(i=>{
        const p=result[i].draft,last=p.legs.length-1;
        if(result[i]===choices[i]||!last||!sameStop(p.legs[last].to,p.origin))return [];
        return prepare(p,i,last,stop,provider)??[];
      });
      requestedReturns=back.length;
      if(back.length)await apply(back);
    }
  }
  return {result,updated,skipped:peers.length-updated,returns,requestedReturns};
}
