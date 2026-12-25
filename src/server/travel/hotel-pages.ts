import {z} from 'zod';
import {hotelLabel,nightsBetween,type HotelQuery,type HotelOffer} from '../../shared/trip-hotels.js';
import {publicPage} from './public-page.js';

const label=z.string().trim().min(1).max(150).regex(/^[^<>\p{Cc}]+$/u);
const amount=z.number().positive().max(1e6);
const cny=(text:string)=>Number(text.match(/^CNY\s*((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?)$/u)?.[1].replaceAll(',',''));

// The public list embeds the same cards and date/guest controls it renders.
// Read static JSON only. Never execute JavaScript or follow provider-supplied URLs.
const tripPage=z.object({
  searchBarData:z.object({
    destinationInfo:z.object({cityId:z.number()}),
    calendarInfo:z.object({checkIn:z.string(),checkOut:z.string(),nights:z.number()}),
    guestInfo:z.object({roomsNum:z.number(),adultsNum:z.number(),childNum:z.literal(0)}),
  }),
  initListData:z.object({hotelList:z.array(z.unknown()).max(100)}),
});
const tripCard=z.object({
  hotelInfo:z.object({
    summary:z.object({hotelId:z.string().regex(/^\d{1,16}$/u)}),
    statusInfo:z.object({status:z.literal(1)}),
    nameInfo:z.object({name:label}),
    positionInfo:z.object({
      cityId:z.number(),address:label.max(60).optional().catch(undefined),
      positionDescs:z.array(label.max(60)).max(8).catch([]),
      zoneNames:z.array(label.max(60)).max(8).catch([]),
      positionDesc:label.optional().catch(undefined),
    }),
  }),
  roomInfo:z.array(z.unknown()),
});
const tripRoom=z.object({
  bedInfo:z.object({contentList:z.array(label).max(6)}).optional().catch(undefined),
  roomTags:z.object({advantageTags:z.array(z.object({tagTitle:label})).max(20)}).optional().catch(undefined),
  summary:z.object({type:z.literal('saleRoom'),roomQuantity:z.number(),saleRoomName:label,isHourRoom:z.literal(false)}),
  statusInfo:z.object({checkIn:z.string(),checkOut:z.string()}),
  guestInfo:z.object({adultCount:z.number(),childCount:z.literal(0)}),
  priceInfo:z.object({currency:z.literal('CNY'),isHiddenPrice:z.literal(false),priceExplanation:z.string()}),
  priceInfoLayer:z.object({payInfo:z.object({
    roomQuantityDays:z.object({title:z.string()}),total:z.object({
      content:z.string(),contentBottom:z.array(z.object({title:z.string()})).optional(),
    }),
  })}),
});
function tripTerms(room:z.infer<typeof tripRoom>){
  const bed=room.bedInfo?.contentList.join(' 或 ');
  const tags=room.roomTags?.advantageTags.map(tag=>hotelLabel(tag.tagTitle))??[];
  const count=new Set(tags.flatMap(t=>{
    if(/^(无早|不含早餐|无早餐)$/u.test(t))return [0];
    const match=t.match(/^(?:含|包括)?([1-9])(?:份|位)早餐$/u);
    return match?[Number(match[1])]:[];
  }));
  const free=tags.includes('免费取消'),fixed=tags.some(t=>/^(不可取消|不可退款|不设退款)$/u.test(t));
  return {
    room:room.summary.saleRoomName,
    ...(bed&&bed.length<=150&&{bed}),
    ...(count.size===1&&{breakfasts:[...count][0]}),
    // No deadline on the public badge. Never equate it with a dated policy.
    ...(free!==fixed&&{cancellation:free?'freeUnspecified' as const:'nonrefundable' as const}),
  };
}
function tripList(html:string){
  for(const [,script] of html.matchAll(/<script\b[^>]*>(.*?)<\/script>/gis)){
    if(!script.includes('initListData'))continue;
    const call=script.trim().match(/^self\.__next_f\.push\((\[.*\])\);?$/s);
    if(!call)continue;
    try{
      const frame=JSON.parse(call[1]);
      if(frame?.[0]!==1||typeof frame[1]!=='string')continue;
      const rows=JSON.parse(frame[1].slice(frame[1].indexOf(':')+1));
      if(!Array.isArray(rows))continue;
      for(const row of rows){
        const data=tripPage.safeParse(row?.[3]);
        if(data.success)return data.data;
      }
    }catch{continue;}
  }
}

export async function tripHotels(q:HotelQuery,city:number,signal:AbortSignal):Promise<HotelOffer[]>{
  const params={checkin:q.checkIn,checkout:q.checkOut,curr:'CNY',adult:String(q.people)};
  // The public list uses roomQuantity. The detail page requires lowercase
  // roomquantity; using the list spelling there silently resets it to 1.
  const search=new URLSearchParams({...params,city:String(city),roomQuantity:String(q.rooms)});
  const page=tripList(await publicPage('https://hk.trip.com/hotels/list?'+search,signal));
  if(!page)return [];
  const {destinationInfo,calendarInfo,guestInfo}=page.searchBarData;
  const nights=nightsBetween(q.checkIn,q.checkOut);
  if(destinationInfo.cityId!==city||calendarInfo.checkIn!==q.checkIn||calendarInfo.checkOut!==q.checkOut||
    calendarInfo.nights!==nights||guestInfo.roomsNum!==q.rooms||guestInfo.adultsNum!==q.people)return [];
  const offers:HotelOffer[]=[];
  for(const raw of page.initListData.hotelList){
    const card=tripCard.safeParse(raw);
    if(!card.success||card.data.hotelInfo.positionInfo.cityId!==city)continue;
    const {summary:{hotelId},nameInfo:{name}}=card.data.hotelInfo;
    for(const row of card.data.roomInfo){
      const room=tripRoom.safeParse(row);
      if(!room.success)continue;
      const {summary,statusInfo,guestInfo:guests,priceInfo,priceInfoLayer:{payInfo}}=room.data;
      if(summary.roomQuantity!==q.rooms||guests.adultCount*q.rooms<q.people||
        statusInfo.checkIn!==q.checkIn.replaceAll('-','')||statusInfo.checkOut!==q.checkOut.replaceAll('-',''))continue;
      // The large number on each card is a pre-tax nightly rate. Cross-check
      // the rounded, tax-inclusive caption against the full payment breakdown.
      const units=q.rooms+'間 x '+nights+'晚';
      const [caption,...notes]=priceInfo.priceExplanation.trim().split(/\r?\n/u);
      const single=caption.startsWith('總額（連稅及附加費）：');
      const displayText=caption.replace(/^總額(?:（連稅及附加費）)?：/u,'');
      const display=cny(displayText);
      if(payInfo.roomQuantityDays.title!==units||(!single&&notes.shift()!==units+'（連稅及附加費）'))continue;
      // International stays can require a separate payment at the property.
      // Add it exactly once and only when the combined card caption agrees.
      const extraCents=(payInfo.total.contentBottom??[]).reduce((sum,line)=>{
        const fee=line.title.trim().match(/^額外需於酒店支付\s*(CNY\s*[\d,.]+)$/u)?.[1];
        return sum+(fee?Math.round(cny(fee)*100):NaN);
      },0);
      const base=Math.round(cny(payInfo.total.content)*100),all=base+extraCents,total=all/100;
      // An integer caption may be rounded. A decimal caption has to agree
      // to the cent. Reject an ambiguous split that also matches without fees.
      const agrees=(cents:number)=>displayText.includes('.')?Math.round(display*100)===cents:display===Math.round(cents/100);
      if(!Number.isFinite(total)||total<=0||!agrees(all)||extraCents>0&&agrees(base))continue;
      const detail=new URLSearchParams({...params,hotelId,roomquantity:String(q.rooms)});
      const more=notes.some(line=>line.trim());
      const fees=(extraCents?'其中 ¥'+extraCents/100+' 需到店支付。':'')+
        (more?'请核实到店是否另收费。':'');
      // An address may name a broader district than the second location
      // tag (e.g. 二條城 and 四條). Keep location evidence separate from room text.
      const {address,positionDescs,positionDesc,zoneNames}=card.data.hotelInfo.positionInfo;
      const district=[...new Set([address,...positionDescs,...zoneNames,...(!positionDescs.length&&positionDesc?[positionDesc]:[])]
        .filter(v=>v&&!v.includes(' · ')))].join(' / ');
      const description=summary.saleRoomName.replaceAll(' · ',' / ')+' · '+q.people+' 成人，'+q.rooms+' 间 × '+nights+' 晚，含已列税费。'+fees+'请在原站核实优惠、余房与退改。';
      offers.push({source:'Trip.com',name,kind:'exact',total,...(!more&&{taxIncluded:true}),nightly:Math.round(all/(q.rooms*nights))/100,
        terms:{...tripTerms(room.data),propertyId:hotelId,address,...(district&&district.length<=150&&{area:district})},
        url:'https://hk.trip.com/hotels/detail/?'+detail,
        detail:district&&district.length+description.length<=297?district+' · '+description:description});
      break;
    }
  }
  return offers;
}

const lyItem=z.object({item:z.object({
  '@type':z.literal('Hotel'),name:label,
  address:z.object({addressCountry:z.literal('CN'),addressLocality:z.string(),addressDistrict:label.optional().catch(undefined),streetAddress:label.optional().catch(undefined)}),
  offers:z.object({
    '@type':z.literal('Offer'),price:amount,priceCurrency:z.literal('CNY'),priceValidUntil:z.string(),
    url:z.string().regex(/^https:\/\/m\.elong\.com\/hotel\/hoteldetail\?hotelId=\d{1,16}$/u),
    priceSpecification:z.object({price:amount,priceCurrency:z.literal('CNY'),description:z.string(),valueAddedTaxIncluded:z.boolean()}),
  }),
})});

export async function tongchengHotels(q:HotelQuery,city:number,signal:AbortSignal):Promise<HotelOffer[]>{
  const params=new URLSearchParams({checkIn:q.checkIn,checkOut:q.checkOut});
  const html=await publicPage('https://m.ly.com/travel/hotel/'+city+'?'+params,signal);
  const dates=[...html.matchAll(/<input\b[^>]*type="date"[^>]*>/gi)].map(([tag])=>tag.match(/value="([\d-]+)"/)?.[1]);
  if(dates[0]!==q.checkIn||dates[1]!==q.checkOut)return [];
  const offers:HotelOffer[]=[];
  for(const [,data] of html.matchAll(/<script\b[^>]*type="application\/ld\+json"[^>]*>(.*?)<\/script>/gis)){
    let list;
    try{list=JSON.parse(data);}catch{continue;}
    if(list?.['@type']!=='ItemList'||!Array.isArray(list.itemListElement))continue;
    for(const row of list.itemListElement.slice(0,100)){
      const item=lyItem.safeParse(row);
      if(!item.success)continue;
      const {name,address,offers:o}=item.data.item;
      const spec=o.priceSpecification;
      const matches=address.addressLocality.replace(/市$/u,'')===q.city||address.addressDistrict===q.city+'市';
      if(!matches||o.priceValidUntil!==q.checkOut||
         o.price!==spec.price||!spec.description.includes('单晚起价'))continue;
      // The list accepts the dates but does not confirm occupancy, quantity
      // or whether this rate is available every night of a longer stay.
      // An included VAT alone does not confirm other taxes or fees.
      offers.push({source:'同程旅行',name,kind:'reference',nightly:o.price,url:o.url,
        terms:{area:address.addressDistrict,address:address.streetAddress},
        ...!spec.valueAddedTaxIncluded&&{taxIncluded:false},
        detail:'所选日期的最低房型单晚起价，'+(spec.valueAddedTaxIncluded?'含':'不含')+'增值税，其他费用待核。人数、房间数和全程库存未确认，请在艺龙详情页重选日期并核价。'});
    }
  }
  return offers;
}
