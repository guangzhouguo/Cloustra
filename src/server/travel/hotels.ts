import {providerResults} from './provider-results.js';
import {providerFailure} from './provider-diagnostics.js';
import type {ProviderResult} from '../../shared/trip-links.js';
import {tourmindEnabled} from './tourmind.js';
import {tourmindChannels,tourmindHotels} from './tourmind-hotels.js';
import {travelSetting} from './source-context.js';
import {z} from 'zod';
import {hotelLabel,hotelOffer,hotelQuery,nightsBetween,withinCap,type HotelOffer,type HotelQuery,type HotelResult} from '../../shared/trip-hotels.js';
import {hotelLocation,providerIds} from './hotel-cities.js';
import {tongchengHotels,tripHotels} from './hotel-pages.js';
import {publicPage} from './public-page.js';
import {fliggyEnabled,fliggyHotels} from './fliggy.js';
export {hotelCity} from './hotel-cities.js';

const search=z.object({
  search_metadata:z.object({status:z.literal('Success')}),
  search_parameters:z.object({
    engine:z.literal('google_hotels'),q:z.string(),currency:z.literal('CNY'),check_in_date:z.string(),check_out_date:z.string(),
    adults:z.coerce.number().int().positive(),children:z.coerce.number().default(0),
  }),
  properties:z.array(z.unknown()).max(100),
});
const property=z.object({
  type:z.literal('hotel'),name:z.string().trim().min(1).max(150).regex(/^[^<>\p{Cc}]+$/u),
  total_rate:z.object({extracted_after_taxes_fees:z.number().positive().optional(),extracted_lowest:z.number().positive().optional()}),
});

// https://serpapi.com/google-hotels-api supports adult count, not room count.
// For several rooms, never relabel a one-room quote as confirmed inventory.
async function googleHotels(q:HotelQuery,signal:AbortSignal,key:string):Promise<HotelOffer[]>{
  const adults=Math.ceil(q.people/q.rooms),nights=nightsBetween(q.checkIn,q.checkOut);
  const city=q.city+'酒店';
  const params=new URLSearchParams({engine:'google_hotels',q:city,check_in_date:q.checkIn,check_out_date:q.checkOut,
    adults:String(adults),children:'0',currency:'CNY',hl:'zh-cn',api_key:key});
  const data=search.parse(JSON.parse(await publicPage('https://serpapi.com/search.json?'+params,signal)));
  const p=data.search_parameters;
  if(p.q!==city||p.check_in_date!==q.checkIn||p.check_out_date!==q.checkOut||p.adults!==adults||p.children!==0)return [];
  const offers:HotelOffer[]=[];
  for(const row of data.properties){
    const h=property.safeParse(row);
    if(!h.success||h.data.name.includes(key))continue;
    const {name,total_rate:rate}=h.data;
    const total=rate.extracted_after_taxes_fees??rate.extracted_lowest;
    if(!total)continue;
    const exact=q.rooms===1&&rate.extracted_after_taxes_fees!==undefined;
    const link=new URLSearchParams({q:q.city+' '+name,dates:q.checkIn+','+q.checkOut,adults:String(adults),curr:'CNY',hl:'zh-CN'});
    offers.push({name,source:'Google Hotels',url:'https://www.google.com/travel/hotels?'+link,nightly:Math.round(total*100/nights)/100,
      kind:exact?'exact':'reference',...(exact&&{total}),...(rate.extracted_after_taxes_fees&&{taxIncluded:true}),
      detail:adults+' 成人，1 间 × '+nights+' 晚。'+(rate.extracted_after_taxes_fees?'含税费。':'税费待核实。')+
        (q.rooms>1?'按单间查询，多间余量及总价待确认。':'')+'请在原站核实房型与退改。'});
  }
  return offers;
}

// Compare the full name, including the branch, without equating room terms.
function nameKey(s:string){
  return hotelLabel(s).replace(/\s/gu,'').toLowerCase();
}
export async function hotels(query:HotelQuery,signal:AbortSignal,publish?:(r:HotelResult)=>void):Promise<HotelResult>{
  signal.throwIfAborted();
  const notices:string[]=[],offers:HotelOffer[]=[];
  const result=()=>({query,offers,notices,checkedAt:new Date().toISOString()});
  const parsed=hotelQuery.safeParse(query);
  if(!parsed.success){notices.push('请核对住宿日期、人数和房间数。');return result();}
  const city=hotelLocation(query.city)?.city,ids=city&&providerIds(city);
  if(!city||!ids){notices.push('未识别住宿城市，请填写城市名，例如拉萨。');return result();}
  const today=new Intl.DateTimeFormat('sv-SE',{timeZone:ids.zone??'Asia/Shanghai'}).format(new Date());
  if(query.checkIn<today){notices.push('当地入住日期已过，请改期后再查。');return result();}
  const q={...parsed.data,city};
  const sources:[string,()=>Promise<HotelOffer[]>][]=[
    ['Trip.com',()=>tripHotels(q,ids.trip,signal)],
  ];
  const tongcheng=ids.tongcheng;
  if(tongcheng)sources.push(['同程旅行',()=>tongchengHotels(q,tongcheng,signal)]);
  if(fliggyEnabled())sources.push(['飞猪',()=>fliggyHotels(q,signal)]);
  const supplement=new AbortController();
  let comparison:{id:string;result:ReturnType<typeof tourmindChannels>}|undefined;
  if(tourmindEnabled()&&q.people%q.rooms===0)sources.push(['TourMind',()=>tourmindHotels(q,signal,id=>{
    comparison={id,result:tourmindChannels(q,id,AbortSignal.any([signal,supplement.signal])).catch(()=>undefined)};
  })]);
  const key=travelSetting('CLOUSTRA_SERPAPI_KEY');
  if(key)sources.push(['Google Hotels',()=>googleHotels(q,signal,key)]);
  const partial=new Map<string,HotelOffer>();
  const pages=await providerResults(sources.map(([source,load])=>async()=>{
    const offers=await load();
    if(publish&&!signal.aborted&&offers.length){
      for(const raw of offers){
        const o=hotelOffer.safeParse(raw).data;
        if(!o||!withinCap(query,o))continue;
        const key=JSON.stringify([source,o.url]);
        if(!partial.has(key))partial.set(key,o);
      }
      if(partial.size)publish({...result(),offers:[...partial.values()].sort((a,b)=>
        Number(b.kind==='exact')-Number(a.kind==='exact')||a.nightly-b.nightly).slice(0,48),notices:[]});
    }
    return offers;
  }),signal);
  const seen=new Set<string>(),byName=new Map<string,Set<string>>();
  const providers:ProviderResult[]=sources.map(([name],i)=>({name,count:0,priced:0,failed:pages[i].status==='rejected'}));
  for(const [i,page] of pages.entries()){
    const provider=providers[i],source=provider.name;
    // Do not pass provider error messages, URLs or credentials through.
    if(page.status==='rejected'){
      const failure=providerFailure(source,page.reason);
      if(failure.issue)provider.issue=failure.issue;
      notices.push(failure.notice);
      continue;
    }
    if(!page.value.length){notices.push(source+' 没有可核实的本次住宿报价。');continue;}
    let overCap=false;
    for(const raw of page.value){
      const parsed=hotelOffer.safeParse(raw);
      if(!parsed.success)continue;
      if(!withinCap(query,parsed.data)){overCap=true;continue;}
      // Distinct sellers can point to the same public comparison page.
      const key=JSON.stringify([source,parsed.data.url]);
      if(seen.has(key))continue;
      seen.add(key);
      offers.push(parsed.data);
      provider.count++;
      provider.priced++;
      if(parsed.data.kind==='reference')provider.references=(provider.references??0)+1;
      const id=nameKey(parsed.data.name);
      if(!byName.has(id))byName.set(id,new Set());
      byName.get(id)!.add(source);
    }
    if(!provider.count)provider.issue=overCap?'overCap':'invalid';
  }
  if(!offers.length&&providers.some(p=>p.issue==='overCap'))notices.unshift('已核实的房价超过每间每晚限价，可调整日期或预算后重查。');
  else if(!offers.length&&providers.some(p=>p.issue==='invalid'))notices.unshift('返回的房价信息未通过核对，请在原站查看房型和房价。');
  if(offers.some(o=>o.kind==='reference'))notices.push('参考起价未确认整段住宿的房型与余量，请按人数、间数和日期核实总价。');
  const paired=(o:HotelOffer)=>Number((byName.get(nameKey(o.name))?.size??0)>1);
  offers.sort((a,b)=>paired(b)-paired(a)||(paired(a)?nameKey(a.name).localeCompare(nameKey(b.name)):0)||
    Number(b.kind==='exact')-Number(a.kind==='exact')||a.nightly-b.nightly);
  // Keep at least one qualifying quote per platform in the hotel picker.
  if(offers.length>48){
    const first=new Map<string,HotelOffer>();
    for(const o of offers)if(!first.has(o.source))first.set(o.source,o);
    const keep=new Set(first.values());
    for(const o of offers)if(keep.size<48)keep.add(o);
    offers.splice(0,offers.length,...offers.filter(o=>keep.has(o)));
  }
  // Never hold up a failed or over-budget property for a supplemental lookup.
  const eligible=comparison&&offers.some(o=>o.source==='TourMind'&&o.terms?.propertyId===comparison?.id);
  // Give a nearly-finished response a short grace period, but don't let a
  // slow auxiliary seller delay the main result until its full timeout.
  const channels=eligible?await Promise.race([comparison?.result,new Promise<undefined>(resolve=>{
    const stop=setTimeout(()=>resolve(undefined),800);
    supplement.signal.addEventListener('abort',()=>clearTimeout(stop),{once:true});
  })]):undefined;
  supplement.abort();
  if(signal.aborted&&signal.reason?.name!=='TimeoutError')signal.throwIfAborted();
  return {...result(),providers,...(channels&&{channels})};
}
