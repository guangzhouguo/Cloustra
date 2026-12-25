import type {Itinerary} from '../../shared/itinerary';
import {lodgingKey,type HotelQuery} from '../../shared/trip-hotels';
import {searchKey,serviceExpired,type TravelQuery,type TravelResponse} from '../../shared/trip-services';
import {apiPost} from '../api';

type Market={queries:TravelQuery[];hotels:HotelQuery[]};
type Batch={ready:Promise<void>;result?:TravelResponse;partial?:TravelResponse;listeners:Set<()=>void>};
type Progress=(snapshot:TravelResponse)=>void;

// A price search lives for one planning action only. The assistant and the
// local route matcher may finish in either order. Never reuse a different
// date, passenger count, baggage or room request, or a previous action.
export function marketSearch(data:Itinerary,signal:AbortSignal,refresh:boolean,check:()=>void){
  const pending=new Map<string,Batch>();
  // The host accepts six concurrent searches. Leave room for the first
  // map batch and another consumer, including when local and AI jobs overlap.
  let active=0;
  const queue:Array<()=>void>=[];
  async function dispatch(body:unknown,onStart:()=>()=>void){
    if(active>=4)await new Promise<void>(resolve=>queue.push(resolve));
    active++;
    const stop=onStart();
    try{
      check();
      return await apiPost<TravelResponse>('/api/itinerary/services',body,24000,signal);
    }finally{
      stop();active--;queue.shift()?.();
    }
  }
  function submit(queries:TravelQuery[],hotels:HotelQuery[]){
    check();
    const body={archive:data.archive,queries,transfers:[],...(hotels.length&&{hotels}),...(refresh&&data.serviceRefresh&&{refresh:true})};
    // Peek only at the current host's in-memory provider results. Older
    // hosts receive their original request, never extra live searches.
    const batch:Batch={listeners:new Set(),ready:dispatch(body,()=>{
      if(!data.marketPreview)return ()=>{};
      let lastPreview='';
      const end=new AbortController(),read=AbortSignal.any([signal,end.signal]);
      let waiting=false;
      const probe=async()=>{
        if(read.aborted||waiting||!batch.listeners.size)return;
        waiting=true;
        try{
          check();
          const preview=await apiPost<TravelResponse>('/api/itinerary/services',
            {archive:data.archive,queries,...(hotels.length&&{hotels}),previewOnly:true},2600,read);
          if(read.aborted||batch.result||!preview.results.length&&!preview.hotels?.length)return;
          check();
          // A read-only peek often returns the identical snapshot several times.
          // Rebuilding every candidate for each duplicate stalls mobile screens.
          const stamp=JSON.stringify(preview);
          if(lastPreview===stamp)return;
          lastPreview=stamp;
          batch.partial=preview;
          for(const notify of batch.listeners)notify();
        }catch{/* A progress notification cannot invalidate the main search. */}
        finally{waiting=false;}
      };
      // One read early enough for cached and fast rail providers, then
      // back off. The final probe also covers long international searches.
      const timers=[550,1900,4200,8600,14500].map(ms=>setTimeout(probe,ms));
      return ()=>{timers.forEach(clearTimeout);end.abort();};
    })
      .then(value=>{batch.result=value;},()=>{
        // Keep the failure local to this batch. A failed request never
        // supplies a price or replaces the results of successful providers.
        const checkedAt=new Date().toISOString();
        batch.result={
          results:queries.map(query=>({query,checkedAt,offers:[],notices:['班次查询未完成，请稍后重查。']})),
          hotels:hotels.map(query=>({query,checkedAt,offers:[],notices:['房价查询未完成，请稍后重查。']})),
        };
      })};
    for(const q of queries)pending.set(searchKey(q),batch);
    for(const h of hotels)pending.set(lodgingKey(h),batch);
  }
  return async({queries,hotels}:Market,progress?:Progress)=>{
    check();
    const tickets=new Map(queries.map(q=>[searchKey(q),q]));
    const rooms=new Map(hotels.map(q=>[lodgingKey(q),q]));
    const fresh=[...tickets].filter(([key])=>!pending.has(key)).map(([,q])=>q);
    const stays=[...rooms].filter(([key])=>!pending.has(key)).map(([,q])=>q);
    // Keep short connecting journeys together, but don't wait for all
    // alternative airports or the slower provider of a different mode.
    for(let i=0;i<fresh.length;){
      const size=i===0&&fresh.length>3?2:6;
      const slice=fresh.slice(i,i+size);
      const split=slice.findIndex(q=>q.mode!==slice[0].mode);
      const chunk=i===0&&fresh.length<=6&&split>0?slice.slice(0,split):slice;
      submit(chunk,[]);
      i+=chunk.length;
    }
    for(let i=0;i<stays.length;i+=6)submit([],stays.slice(i,i+6));
    const jobs=[...new Set([...tickets.keys(),...rooms.keys()].map(k=>pending.get(k)!))];
    function snapshot(preview=false){
      function read(k:string){
        const group=pending.get(k);
        return group?.result??(preview?group?.partial:undefined);
      }
      // Read in requested order, independent of network completion order.
      const results=[...tickets.keys()].flatMap(k=>{
        const group=read(k)?.results.find(r=>searchKey(r.query)===k);
        return !group?[]:serviceExpired(group)?[{...group,offers:[],notices:[...group.notices,'班次报价已过期，请重新查询。']}]:[group];
      });
      const hotels=[...rooms.keys()].flatMap(k=>{
        const group=read(k)?.hotels?.find(r=>lodgingKey(r.query)===k);
        return !group?[]:serviceExpired(group)?[{...group,offers:[],notices:[...group.notices,'房价已过期，请重新查询。']}]:[group];
      });
      const last=queries.at(-1);
      const weather=last&&pending.get(searchKey(last))?.result?.weather;
      return {results,hotels,weather};
    }
    const notify=()=>{check();progress?.(snapshot(true));};
    // The early search may already have returned while the model was busy.
    // Rebuild the preview against the final request, never the old itinerary.
    if(progress&&jobs.some(j=>!j.result)&&jobs.some(j=>j.result||j.partial))notify();
    if(progress)for(const job of jobs)job.listeners.add(notify);
    let remaining=jobs.length;
    await Promise.all(jobs.map(async job=>{
      try{await job.ready;}finally{job.listeners.delete(notify);}
      check();
      if(--remaining&&jobs.some(j=>!j.result))notify();
    }));
    check();
    return snapshot();
  };
}
