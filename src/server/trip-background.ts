import {digest,failure,type PersonalRecords} from './personal/records.js';
import {airportMatch,airportTerminal,localMinute} from '../shared/trip-airports.js';
import {hotelLocation,providerIds} from '../shared/trip-hotel-cities.js';
import {hotelTotal,lodgingKey,type HotelOffer,type HotelQuery} from '../shared/trip-hotels.js';
import {schedulePlan,validHotel,validTicket,type TripPlan} from '../shared/trip-plan.js';
import {searchKey,serviceExpired,serviceKey,type TravelQuery,type TravelResponse} from '../shared/trip-services.js';
import {tripWatchRequest,type TripWatchStatus} from '../shared/trip-background.js';

const period=30*60000, lifetime=24*3600000;
type Batch={archive:string;queries:TravelQuery[];hotels:HotelQuery[]};
type Target={i:number;until:number;old:number|null;unit:string;quote:(r:TravelResponse,now:number)=>number|null|undefined};
type Watch={owner:string;binding:string;id:string;version:number;hash:string;until:number;next:number;checked?:number;summary?:string;abort:AbortController;missing:Set<number>};
type Sources={
  host:()=>{owner:string;binding:string}|undefined;
  plan:(owner:string,id:string)=>TripPlan|undefined;
  lookup:(input:Batch,signal:AbortSignal,owner:string,authorized:()=>boolean)=>Promise<TravelResponse>;
  records:()=>PersonalRecords;deliver:(owner:string)=>void;
};

function endpoint(value:string,flight:boolean){
  if(flight){
    const port=airportMatch(value);
    if(!port)return;
    const code=port.airport??port.city;
    const canonical=code+(airportTerminal(value)??'');
    // Do not turn a city-wide search into a different airport or discard a terminal restriction.
    return airportMatch(canonical)?.codes.join(',')===port.codes.join(',')?canonical:undefined;
  }
  // A city (with optional station direction) must be in the bundled directory.
  const short=value.replace(/(?:高铁|火车)?站$/u,'');
  if(short==='香港西九龙'||providerIds(short)||providerIds(short.replace(/[东西南北]$/u,'')))return value;
}
function property(o:HotelOffer){
  return JSON.stringify([o.name,o.source,o.kind,o.detail,o.taxIncluded,o.terms,new URL(o.url).searchParams.get('hotelId')]);
}
// Reconstruct a small allowlisted request only from the server-side plan.
// Unrecognised stops and references that don't quote the actual stay are skipped.
export function tripWatchBatch(plan:TripPlan,archive:string,now:number){
  const targets:Target[]=[],input:Batch={archive,queries:[],hotels:[]};
  const schedule=schedulePlan(plan);
  for(const [i,leg] of plan.legs.entries()){
    if(leg.entry)continue;
    if(leg.ticket&&validTicket(plan,i)&&input.queries.length<6){
      const {offer:s,query:q}=leg.ticket;
      const from=endpoint(q.from,q.mode==='飞机'),to=endpoint(q.to,q.mode==='飞机');
      const until=(schedule.rows[i].departAt??0)*60000;
      if(!from||!to||!Number.isFinite(until)||until<=now||s.historical)continue;
      const query={from,to,mode:q.mode,date:q.date,bag:q.bag,people:q.people};
      input.queries.push(query);
      targets.push({i,until,old:s.price,unit:'每人',quote:(r,time)=>{
        const row=r.results.find(v=>searchKey(v.query)===searchKey(query));
        if(!row||serviceExpired(row,time)||!row.offers.some(o=>o.source===s.source))return;
        const same=row.offers.find(o=>serviceKey(o)===serviceKey(s)&&o.from===s.from&&o.to===s.to&&
          o.source===s.source&&o.seat===s.seat&&o.taxIncluded===s.taxIncluded&&o.bag===s.bag&&o.via===s.via&&
          o.policy===s.policy&&o.operator===s.operator&&o.fromZone===s.fromZone&&o.toZone===s.toZone&&!o.historical);
        return same?.price??null;
      }});
    }else if(leg.hotel&&leg.hotel.offer.kind==='exact'&&validHotel(leg,plan.people)&&input.hotels.length<6){
      const {query:q,offer:s}=leg.hotel;
      const city=hotelLocation(q.city)?.city;
      if(!city||!providerIds(city))continue;
      const until=localMinute(q.checkIn+'T00:00',providerIds(city)?.zone??'Asia/Shanghai')*60000;
      if(!Number.isFinite(until)||until<=now)continue;
      const query={city,checkIn:q.checkIn,checkOut:q.checkOut,people:q.people,rooms:q.rooms,maxNight:null};
      input.hotels.push(query);
      targets.push({i,until,old:hotelTotal(q,s),unit:'整单',quote:(r,time)=>{
        const row=r.hotels?.find(v=>lodgingKey(v.query)===lodgingKey(query));
        if(!row||serviceExpired(row,time)||!row.offers.some(o=>o.source===s.source))return;
        const same=row.offers.find(o=>property(o)===property(s));
        return same?hotelTotal(query,same):null;
      }});
    }
  }
  return {targets,input};
}

// Consent intentionally survives page navigation only. No restart, identity
// change or plan revision can silently inherit an existing subscription.
export class TripBackground {
  private jobs=new Map<string,Watch>();
  private cooldown=new Map<string,number>();
  private timer?:ReturnType<typeof setInterval>;
  private running?:Promise<void>;
  private checking?:Watch;
  private closed=false;
  constructor(private sources:Sources){}
  private remove(job:Watch){
    job.abort.abort();
    this.jobs.delete(job.id);
    if(!this.jobs.size){clearInterval(this.timer);this.timer=undefined;}
  }
  private current(job:Watch){
    if(this.closed||job.abort.signal.aborted||job.until<=Date.now())return;
    const host=this.sources.host();
    if(!host||host.owner!==job.owner||host.binding!==job.binding)return;
    const plan=this.sources.plan(host.owner,job.id);
    if(plan&&plan.version===job.version&&digest(JSON.stringify(plan))===job.hash)return plan;
  }
  reconcile(){
    for(const job of this.jobs.values()){
      try{if(this.current(job))continue;}catch{/* Fail closed while the archive is unavailable. */}
      this.remove(job);
    }
  }
  request(body:unknown):TripWatchStatus{
    const {archive,id,version,action}=tripWatchRequest.parse(body);
    this.reconcile();
    const host=this.sources.host();
    if(this.closed||!host||digest(host.owner)!==archive)throw failure('请在已授权的本机账号重新打开计划。',403);
    const plan=this.sources.plan(host.owner,id);
    if(!plan||plan.version!==version)throw failure('计划已变更，请刷新。');
    const now=Date.now(),{targets}=tripWatchBatch(plan,archive,now);
    let job=this.jobs.get(id);
    if(job&&action==='stop'){this.remove(job);job=undefined;}
    if(!job&&action==='start'){
      if(!targets.length)throw failure('没有可追踪的已选班次或确切房价。');
      if(this.jobs.size>=3)throw failure('最多同时关注三份计划。');
      job={...host,id,version,hash:digest(JSON.stringify(plan)),abort:new AbortController(),missing:new Set(),
        until:Math.min(now+lifetime,Math.max(...targets.map(t=>t.until))),next:Math.max(now,this.cooldown.get(archive+id)??0)};
      this.jobs.set(id,job);
      if(!this.timer){this.timer=setInterval(()=>void this.scan(),15000);this.timer.unref();}
      void this.scan();
    }
    return job?{count:targets.length,until:job.until,next:job.next,checking:this.checking===job,checked:job.checked,summary:job.summary}:{count:targets.length};
  }
  scan(){
    if(this.running)return this.running;
    this.running=this.check().catch(()=>this.reconcile()).finally(()=>{this.running=undefined;});
    return this.running;
  }
  private async check(){
    this.reconcile();
    for(const [key,at] of this.cooldown)if(at<=Date.now())this.cooldown.delete(key);
    for(const job of this.jobs.values()){
      const plan=this.current(job),now=Date.now();
      if(!plan||job.next>now)continue;
      const archive=digest(job.owner),{targets,input}=tripWatchBatch(plan,archive,now);
      if(!targets.length){this.remove(job);continue;}
      // The per-plan cooldown survives stop/start. Cap churn across different IDs too.
      if(this.cooldown.size>=6)continue;
      job.next=now+period;
      this.cooldown.set(archive+job.id,job.next);
      this.checking=job;
      const signal=AbortSignal.any([job.abort.signal,AbortSignal.timeout(24000)]);
      const authorized=()=>!signal.aborted&&!!this.current(job);
      try{
        const result=await this.sources.lookup(input,signal,job.owner,authorized);
        if(!authorized()){job.summary='复查未完成，稍后自动重试';continue;}
        const notes:string[]=[],at=Date.now();
        let found=0;
        for(const t of targets){
          if(t.until<=at)continue;
          const value=t.quote(result,at);
          if(value===undefined)continue; // missing provider data is not a sell-out
          if(value===null){job.missing.add(t.i);continue;}
          found++;
          const back=job.missing.delete(t.i);
          const drop=t.old!==null?Math.round(100*t.old)-Math.round(100*value):0;
          if(drop<=0&&!back&&t.old!==null)continue;
          const detail='第 '+(t.i+1)+' 段'+t.unit+(drop>0?'比保存时降 ¥'+drop/100+'，现为 ':back?'重新查到报价 ':'新查到报价 ')+'¥'+value;
          const id=digest(JSON.stringify(['trip',job.hash,t.i,drop>0?'drop':'available',value]));
          const db=this.sources.records(),date=new Date(at).toISOString(),title='出行报价提醒';
          if(!db.get(job.owner,'alert',id)){
            db.put(job.owner,'alert',id,date.slice(0,10),title,{id,watchId:'trip:'+job.id,title,detail:detail+'，请回到我的行程核价。',date,read:false});
            this.sources.deliver(job.owner);
          }
          notes.push(detail);
        }
        job.summary=notes.join('。')||(found?'同条件报价 '+found+'/'+targets.length+' 段，暂无降价':'暂无可核对的同条件报价');
      }catch{job.summary='复查未完成，稍后自动重试';}
      finally{this.checking=undefined;job.checked=Date.now();}
    }
  }
  async close(){
    this.closed=true;
    for(const job of this.jobs.values())this.remove(job);
    await this.running;
  }
}
