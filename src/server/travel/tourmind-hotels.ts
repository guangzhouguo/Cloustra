import {z} from 'zod';
import {hotelLabel,hotelOffer,hotelQuery,nightsBetween,withinCap,type HotelChannels,type HotelQuery,type HotelOffer} from '../../shared/trip-hotels.js';
import {hotelCity,providerIds} from './hotel-cities.js';
import {tourmindPost} from './tourmind.js';
import {currencyRate} from './currency-rate.js';

// Public hotel search and room quotes only. See the provider's field guide:
// https://github.com/tourmind-com/Tourmind-Booking-Skills/blob/main/skills/tourmind-booking/references/parameter_guide.md
const id=z.union([z.number().int().positive().transform(String),z.string().regex(/^[1-9]\d{0,17}$/)]);
const text=z.string().trim().min(1).max(150).regex(/^[^<>\p{Cc}\p{Cf}]+$/u);
const region=z.object({region_id:id,name_cn:text,region_type:z.enum(['City','Country']),country:text});
const addressFields={address:text.nullish().catch(undefined),address_cn:text.nullish().catch(undefined)};
type Property={name:string;address?:string};
const property=z.object({...addressFields,hotel_id:id,name_cn:text.nullish(),name:text.nullish(),region_id:id,country:text,star_rating:z.number().nullish()});
const listing=z.object({...addressFields,hotel_id:id,hotel_name_cn:text.nullish(),hotel_name:text.nullish(),region_id:id.optional(),country:text.optional()});
const rows=z.array(z.unknown()).max(100);
const locations=z.object({ok:z.literal(true),data:z.object({regions:rows,hotels:rows})});
const listings=z.object({ok:z.literal(true),data:z.object({hotels:rows})});
const cityName=(s:string)=>hotelLabel(s).replace(/市$/u,'');

// Match the destination country before checking ambiguity. The provider
// returns cities called 上海 in both China and the USA, for example.
const countries:Record<string,string>={
  Hong_Kong:'Hong Kong|Hong Kong SAR|China',Macau:'Macau|Macao|Macau SAR|China',Taipei:'Taiwan|China',
  Tokyo:'Japan',Seoul:'South Korea',Singapore:'Singapore',Bangkok:'Thailand',Kuala_Lumpur:'Malaysia',
  Ho_Chi_Minh:'Vietnam',Makassar:'Indonesia',Jakarta:'Indonesia',Manila:'Philippines',Dubai:'United Arab Emirates',
  Qatar:'Qatar',Kolkata:'India',London:'United Kingdom',Paris:'France',Berlin:'Germany',Rome:'Italy',
  Madrid:'Spain',Zurich:'Switzerland',Vienna:'Austria',Prague:'Czechia|Czech Republic',Amsterdam:'Netherlands',
  Brussels:'Belgium',Stockholm:'Sweden',Copenhagen:'Denmark',Helsinki:'Finland',Moscow:'Russia',
  New_York:'United States|United States of America',Los_Angeles:'United States|United States of America',
  Toronto:'Canada',Vancouver:'Canada',Sydney:'Australia',Melbourne:'Australia',Adelaide:'Australia',Auckland:'New Zealand',
};

// Resolve a city exactly, not an identically named landmark or an airport.
// Some location suggestions include other cities or the entire metro area.
async function candidates(q:HotelQuery,signal:AbortSignal){
  const zone=providerIds(q.city)?.zone;
  const country=zone?countries[zone.split('/')[1]]:'China';
  const {data}=locations.parse(await tourmindPost('search_location',{keyword:q.city},signal));
  const regions=data.regions.flatMap(raw=>{
    const r=region.safeParse(raw);
    return r.success&&country?.split('|').includes(r.data.country)&&cityName(r.data.name_cn)===cityName(q.city)?[r.data]:[];
  });
  const matches=regions.filter(r=>r.region_type==='City');
  const names=new Map<string,Property>();
  if(matches.length!==1)return names;
  const city=matches[0];
  // In city-states the supplier can index hotels under the country of
  // exactly the same name. Never include a neighbouring metro region.
  const accepted=new Set(regions.filter(r=>r.country===city.country).map(r=>r.region_id));
  // search_location returns static IDs immediately. Prefer these to a second
  // city-wide live probe, but never use their cached prices as quotes.
  const hotels=data.hotels.flatMap(raw=>{
    const h=property.safeParse(raw);
    return h.success&&accepted.has(h.data.region_id)&&h.data.country===city.country?[h.data]:[];
  });
  // Do not use up the small comparison pool on luxury properties alone.
  for(const h of hotels.sort((a,b)=>(a.star_rating??4)-(b.star_rating??4))){
    const name=h.name_cn??h.name;
    if(name)names.set(h.hotel_id,{name,address:h.address_cn??h.address??undefined});
  }
  if(names.size)return names;
  signal.throwIfAborted();
  const response=listings.parse(await tourmindPost('search_hotels',{
    region_id:city.region_id,location_name:city.name_cn,...stay(q),
    ...(q.maxNight!==null&&{highest_price:Math.round(q.maxNight*100*q.rooms*nightsBetween(q.checkIn,q.checkOut))/100}),
  },signal));
  for(const raw of response.data.hotels){
    const h=listing.safeParse(raw);
    if(!h.success||h.data.region_id&&h.data.region_id!==city.region_id||h.data.country&&h.data.country!==city.country)continue;
    const name=h.data.hotel_name_cn??h.data.hotel_name;
    if(name)names.set(h.data.hotel_id,{name,address:h.data.address_cn??h.data.address??undefined});
  }
  return names;
}

function stay(q:HotelQuery){
  return {check_in_date:q.checkIn,check_out_date:q.checkOut,adults:q.people/q.rooms,room_count:q.rooms,children:0,children_ages:[]};
}
const echo={
  check_in_date:z.iso.date().optional(),check_out_date:z.iso.date().optional(),adults:z.number().int().optional(),
  room_count:z.number().int().optional(),children:z.literal(0).optional(),children_ages:z.array(z.never()).max(0).optional(),
};
type Echo=Partial<Pick<ReturnType<typeof stay>,'adults'|'room_count'|'check_in_date'|'check_out_date'>>;
function matchesStay(q:HotelQuery,e:Echo){
  return (e.check_in_date===undefined||e.check_in_date===q.checkIn)&&(e.check_out_date===undefined||e.check_out_date===q.checkOut)&&
    (e.adults===undefined||e.adults===q.people/q.rooms)&&(e.room_count===undefined||e.room_count===q.rooms);
}
const batch=z.object({ok:z.literal(true),data:z.object({...echo,results:z.array(z.unknown()).max(20)})});
const result=z.object({...echo,ok:z.literal(true),hotel_id:id,data:z.object({...echo,hotel_id:id.optional(),room_types:rows})});
const roomType=z.object({name:text.nullish().catch(undefined),name_cn:text.nullish().catch(undefined),bed_type:text.nullish().catch(undefined),products:z.array(z.unknown()).max(500)});
const amount=z.number().positive().max(1e8);
const inventory=z.number().int().nonnegative().optional();
const mealCode=z.union([z.number().int(),z.string().regex(/^\d+$/u).transform(Number)]).optional().catch(undefined);
const product=z.object({...echo,
  meal_type:mealCode,mealType:mealCode,
  cancellation_policy:z.object({
    type:z.string(),effective_non_refundable:z.boolean().optional(),
    free_cancel_deadline:z.iso.datetime({offset:true}).nullish(),
  }).optional().catch(undefined),
  max_occupancy:z.number().int().positive(),allotment:inventory,rate:z.object({
  ...echo,currency:z.literal('CNY'),total_price:amount,per_night_price:amount,is_on_request:z.literal(false),allotment:inventory,
  stripe_payment_fee:z.object({currency:z.literal('CNY'),fee_amount:z.number().nonnegative(),payable_amount:amount}).nullish(),
})});

function tourTerms(q:HotelQuery,p:z.infer<typeof product>){
  const meal=p.meal_type??p.mealType,c=p.cancellation_policy;
  // Meal 2 covers booked guests, 3..10 specify a breakfast count.
  const breakfasts=meal===1?0:meal===2?q.people/q.rooms:meal&&meal>=3&&meal<=10?meal-2:undefined;
  if(c?.effective_non_refundable||c?.type==='non_refundable')return {breakfasts,cancellation:'nonrefundable' as const};
  if(c?.type==='free_cancel_before_deadline'&&c.free_cancel_deadline)
    return {breakfasts,cancellation:'freeBefore' as const,deadline:c.free_cancel_deadline};
  return {breakfasts};
}
function quote(q:HotelQuery,hotelId:string,hotel:Property,room:z.infer<typeof roomType>,raw:unknown){
  const {name,address}=hotel,roomName=room.name_cn??room.name;
  if(!roomName)return;
  const row=product.safeParse(raw);
  if(!row.success)return;
  const p=row.data,r=p.rate;
  if(!matchesStay(q,p)||!matchesStay(q,r)||p.max_occupancy<q.people/q.rooms||
    (p.allotment??q.rooms)<q.rooms||(r.allotment??q.rooms)<q.rooms)return;
  const nights=nightsBetween(q.checkIn,q.checkOut),total=r.total_price,units=q.rooms*nights;
  // The provider returns the whole booking, not a one-room price to multiply.
  if(Math.abs(Math.round(total*100)-total*100)>.00001||Math.abs(total/units-r.per_night_price)>.00501)return;
  const fee=r.stripe_payment_fee;
  if(fee&&Math.abs(fee.payable_amount-fee.fee_amount-total)>.005)return;
  // TourMind URLs hold a short-lived access ticket. Do not save or send it
  // to clients. A public, explicitly cross-site search is a comparison only.
  const link=new URLSearchParams({q:q.city+' '+name,dates:q.checkIn+','+q.checkOut,adults:String(q.people/q.rooms),curr:'CNY',hl:'zh-CN'});
  const extra=fee?.fee_amount?'如使用 Stripe 另付 ¥'+fee.fee_amount+'。':'支付手续费另核。';
  const offer=hotelOffer.safeParse({source:'TourMind',name,kind:'exact',total,nightly:Math.round(total*100/units)/100,
    terms:{propertyId:hotelId,address,room:roomName,bed:room.bed_type??undefined,...tourTerms(q,p)},
    url:'https://www.google.com/travel/hotels?'+link,
    detail:roomName+' · 每间 '+q.people/q.rooms+' 成人，'+q.rooms+' 间 × '+nights+' 晚。'+extra+
      '房费含税，另付的到店费用及余房待核。链接用于在 Google 酒店按单间人数比价。'});
  if(offer.success&&withinCap(q,offer.data))return offer.data;
}

async function rates(q:HotelQuery,names:Map<string,Property>,ids:string[],signal:AbortSignal){
  const {data}=batch.parse(await tourmindPost('batch_query_room_rates',{hotel_ids:ids,...stay(q)},signal));
  if(!matchesStay(q,data))return [];
  const best=new Map<string,HotelOffer>();
  for(const raw of data.results){
    const item=result.safeParse(raw);
    if(!item.success)continue;
    const h=item.data,name=names.get(h.hotel_id);
    if(!name||!ids.includes(h.hotel_id)||!matchesStay(q,h)||!matchesStay(q,h.data)||h.data.hotel_id&&h.data.hotel_id!==h.hotel_id)continue;
    for(const type of h.data.room_types){
      const t=roomType.safeParse(type);
      if(!t.success)continue;
      for(const p of t.data.products){
        const offer=quote(q,h.hotel_id,name,t.data,p);
        if(offer&&offer.total!<(best.get(h.hotel_id)?.total??Infinity))best.set(h.hotel_id,offer);
      }
    }
  }
  return [...best.values()];
}

export async function tourmindHotels(query:HotelQuery,outer:AbortSignal,compare?:(propertyId:string)=>void):Promise<HotelOffer[]>{
  outer.throwIfAborted();
  // Mixed occupancy cannot be represented by the provider's per-room API.
  if(!hotelQuery.safeParse(query).success||query.people%query.rooms!==0)return [];
  const city=hotelCity(query.city);
  if(!city)return [];
  const q={...query,city},signal=AbortSignal.any([outer,AbortSignal.timeout(12000)]);
  const names=await candidates(q,signal);
  signal.throwIfAborted();
  const ids=[...names.keys()].slice(0,4);
  if(!ids.length)return [];
  // Limit the amount of work and retain each successful batch independently
  // when another hotel's supplier takes longer than the lookup deadline.
  const split=ids.length===4?2:1;
  const groups=[ids.slice(0,split),ids.slice(split)].filter(group=>group.length);
  const quotes=Promise.allSettled(groups.map(group=>rates(q,names,group,signal)));
  // Query one representative property alongside the direct price batches.
  // Prefer a city stay to an airport property in the city-wide comparison.
  // The caller discards comparison rows without a matching confirmed quote.
  if(compare&&q.rooms===1&&q.people<=14)
    compare(ids.find(id=>!/(机场|機場|空港|\bairport\b)/iu.test(names.get(id)!.name))??ids[0]);
  const outcomes=await quotes;
  outer.throwIfAborted();
  const offers=outcomes.flatMap(o=>o.status==='fulfilled'?o.value:[]);
  if(!offers.length)for(const o of outcomes)if(o.status==='rejected')throw o.reason;
  return offers.sort((a,b)=>a.total!-b.total!);
}

// https://github.com/tourmind-com/Tourmind-Booking-Skills/blob/main/skills/tourmind-booking/references/ota_price_comparison.md
// Lookup-only totals. Do not import temporary redirect URLs, tracking codes,
// room credentials or unverified room/tax claims into the travel plan.
const comparison=z.object({ok:z.literal(true),data:z.object({
  hotel_id:id,check_in_date:z.iso.date(),check_out_date:z.iso.date(),nights:z.number().int(),
  room_count:z.literal(1),adults:z.number().int(),children:z.literal(0),child_ages:z.array(z.never()).max(0),
  status:z.literal('ok'),price_basis:z.literal('stay_total'),comparison_currency:z.string().regex(/^[A-Z]{3}$/u),
  offers:z.array(z.unknown()).max(200),
})});
const ota=z.object({
  source_type:z.literal('ota'),source_name:text.max(48).regex(/^[\p{L}\p{N} .&'()-]+$/u),
  total_price:amount,currency:z.string(),
});

export async function tourmindChannels(q:HotelQuery,hotel:string,outer:AbortSignal):Promise<HotelChannels|undefined>{
  if(!id.safeParse(hotel).success||!hotelCity(q.city)||!hotelQuery.safeParse(q).success||q.rooms!==1||q.people>14)return;
  const signal=AbortSignal.any([outer,AbortSignal.timeout(8000)]);
  const {data}=comparison.parse(await tourmindPost('query_ota_hotel_rates',{
    hotel_id:hotel,check_in_date:q.checkIn,check_out_date:q.checkOut,room_count:1,adults:q.people,children:0,
  },signal));
  if(data.hotel_id!==hotel||data.check_in_date!==q.checkIn||data.check_out_date!==q.checkOut||
    data.adults!==q.people||data.nights!==nightsBetween(q.checkIn,q.checkOut))return;
  const currency=data.comparison_currency;
  const known=new Map<string,{source:string;total:number}>();
  for(const row of data.offers){
    const o=ota.safeParse(row).data;
    if(!o||o.currency!==currency)continue;
    const source=o.source_name,id=source.toLowerCase().replace(/\s+|\.com$/gu,'');
    if(!id||id==='tourmind')continue;
    if((known.get(id)?.total??Infinity)>o.total_price)known.set(id,{source,total:o.total_price});
  }
  const prices=[...known.values()].sort((a,b)=>a.total-b.total).slice(0,25);
  if(!prices.length)return;
  const conversion=currency==='CNY'?undefined:await currencyRate(currency,signal).catch(()=>undefined);
  outer.throwIfAborted();
  return {propertyId:hotel,currency,prices,conversion};
}
