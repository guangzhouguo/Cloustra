import {parse,type DefaultTreeAdapterMap} from 'parse5';
import {z} from 'zod';
import type {ServiceOffer,TravelQuery} from '../../shared/trip-services.js';
import {publicPage} from './public-page.js';
import {matchesTrain,railEndpoints} from './rail.js';
import {ProviderQueryError} from './provider-results.js';

type Element=DefaultTreeAdapterMap['element'];
type Node=DefaultTreeAdapterMap['node'];
const attr=(e:Element,key:string)=>e.attrs.find(a=>a.name===key)?.value;
const has=(e:Element,name:string)=>attr(e,'class')?.split(/\s+/).includes(name);
const hidden=(e:Element)=>['script','style','template','noscript'].includes(e.tagName)||attr(e,'hidden')!==undefined||
  attr(e,'aria-hidden')==='true'||/display\s*:\s*none|visibility\s*:\s*hidden/i.test(attr(e,'style')??'');

// Keep a card's times, price and stock together. Page headers, calendars and
// connection suggestions can also contain valid-looking train numbers.
function* visible(root:Node,blocks?:Element[]){
  const stack=[root];
  while(stack.length){
    const node=stack.pop()!;
    if('tagName' in node&&node.tagName==='script'&&attr(node,'id')==='pageData')blocks?.push(node);
    if('tagName' in node&&hidden(node))continue;
    yield node;
    if('childNodes' in node)for(let i=node.childNodes.length-1;i>=0;i--)stack.push(node.childNodes[i]);
  }
}
function elements(root:Node){
  const fields:Element[]=[];
  for(const node of visible(root))if('tagName' in node)fields.push(node);
  return fields;
}
function text(root?:Element){
  let s='';
  if(root)for(const node of visible(root))if('value' in node)s+=node.value;
  return s.replace(/\s+/gu,'');
}
function time(field?:Element){
  if(field?.tagName!=='time')return;
  const stamp=attr(field,'datetime')?.match(/^(\d{4}-\d\d-\d\d)T((?:[01]\d|2[0-3]):[0-5]\d):00\+08:00$/);
  if(!stamp||text(field)!==stamp[2])return;
  const [,date,clock]=stamp,ms=Date.parse(date);
  if(!Number.isFinite(ms)||new Date(ms).toISOString().slice(0,10)!==date)return;
  return {date,clock,ms,minutes:Number(clock.slice(0,2))*60+Number(clock.slice(3))};
}

const trainColumns=['id','no','departStation','arriveStation','depart','arrive','arriveDayOffset','duration','price','lowestSeatName','type','status','featured','serviceMask','seatStart','seatLen'];
const seatColumns=['name','price','ticketCount','stockStatus','stockText','hasDiscount'];
const seatRow=z.tuple([z.string(),z.string(),z.number().int().nonnegative(),z.string(),z.string(),z.number()]);
const trainTable=z.object({
  trains:z.object({
    encoding:z.literal('tuple_v1'),
    fields:z.array(z.string()).refine(v=>v.length===trainColumns.length&&v.every((s,i)=>s===trainColumns[i])),
    seatFields:z.array(z.string()).refine(v=>v.length===seatColumns.length&&v.every((s,i)=>s===seatColumns[i])),
    data:z.array(z.tuple([z.string(),z.string(),z.string(),z.string(),z.string(),z.string(),z.number().int(),
      z.string(),z.string(),z.string(),z.string(),z.string(),z.number(),z.number(),z.number().int(),z.number().int()])).max(1600),
    seatData:z.array(seatRow).max(16000),
  }),
  seatInventoryRules:z.object({
    version:z.literal('v1'),abundantTicketRule:z.object({displayText:z.literal('有票'),lowerBoundExclusive:z.literal(20)}),
  }),
});
type Inventory={depart:string;arrive:string;days:number;startPrice:string;lowest:string;seats:z.infer<typeof seatRow>[]};

// Qunar's public JSON contains per-seat fares and the meaning of “有票”.
// Never execute scripts or treat its abundant-inventory sentinel as a count.
function readInventory(blocks:Element[]){
  if(!blocks.length)return;
  const empty=new Map<string,Inventory>();
  if(blocks.length!==1||attr(blocks[0],'type')!=='application/json')return empty;
  const [node]=blocks[0].childNodes;
  if(!node||!('value' in node)||blocks[0].childNodes.length!==1)return empty;
  let input:unknown;
  try{input=JSON.parse(node.value);}catch{return empty;}
  const parsed=trainTable.safeParse(input);
  if(!parsed.success)return empty;
  const {seatData,data}=parsed.data.trains;
  const byId=new Map<string,Inventory>(),seen=new Set<string>();
  let offset=0;
  for(const [id,no,from,to,depart,arrive,days,,startPrice,lowest,,status,,,start,length] of data){
    if(id!==no+'-'+from+'-'+to||seen.has(id)||start!==offset||length<0||length>16)return empty;
    seen.add(id);offset+=length;
    if(status==='bookable')byId.set(id,{depart,arrive,days,startPrice,lowest,seats:seatData.slice(start,offset)});
  }
  return offset===seatData.length?byId:empty;
}

function amount(value:string){
  const n=Number(value.match(/^\d{1,5}(?:\.\d{1,2})?$/u)?.[0]);
  return n>0?n:undefined;
}
function fare(fields:Element[],people:number,inventory:Map<string,Inventory>|undefined,id:string,depart:string,arrive:string,days:number){
  const side=fields.find(el=>has(el,'rail-direct-price-side'));
  const prices=side&&elements(side).filter(el=>el.tagName==='strong');
  if(prices?.length!==1)return;
  const price=amount(text(prices[0]).match(/^[¥￥](\d+(?:\.\d+)?)起?$/u)?.[1]??'');
  if(!price)return;
  const seats=new Map<string,string>();
  for(const item of fields){
    if(!has(item,'rail-direct-seat-item')||has(item,'disabled')||attr(item,'aria-disabled')==='true')continue;
    const parts=elements(item);
    const name=text(parts.find(el=>has(el,'rail-direct-seat-name')));
    const stock=text(parts.find(el=>has(el,'rail-direct-seat-stock')));
    if(seats.has(name))return;
    seats.set(name,stock);
  }
  if(!inventory){
    // Older pages only associate the card minimum with an unspecified class.
    const stock=seats.get('二等座')??'';
    if((stock==='有票'&&people===1)||Number(stock.match(/^([1-9]\d{0,2})张$/u)?.[1])>=people)
      return {price,seat:'单人参考起价 · 席别待核',policy:'页面显示二等座可用，起价对应的席别、余票及退改规则需在原站核实。'};
    return;
  }
  const row=inventory.get(id);
  if(!row||row.depart!==depart||row.arrive!==arrive||row.days!==days||amount(row.startPrice)!==price||
    !row.seats.some(([name,cost])=>name===row.lowest&&amount(cost)===price))return;
  let best:{seat:string;price:number;policy:string}|undefined;
  for(const [seat,cost,count,status,label] of row.seats){
    if(!/^(?:[一二]等[座卧]|商务座|特等座|优选一等座|硬座|硬卧|软卧|高级软卧|动卧|高级动卧)$/.test(seat)||seats.get(seat)!==label)continue;
    const enough=status==='in_stock'&&label==='有票'&&count>20&&people<=21||
      status==='limited'&&count>=people&&count<=20&&label===count+'张';
    const value=amount(cost);
    if(enough&&value&&value>=price&&(!best||value<best.price))
      best={seat,price:value,policy:'单人席别参考价，余票与退改规则请在原站核实。'};
  }
  return best;
}

export async function qunarRail(query:TravelQuery,signal:AbortSignal):Promise<ServiceOffer[]>{
  const {date,people}=query;
  const {origin,destination}=await railEndpoints(query,signal);
  const url='https://train.qunar.com/train/tickets/'+origin.pinyin+'-to-'+destination.pinyin+'/'+date;
  const page=parse(await publicPage(url,signal));
  signal.throwIfAborted();
  const cards:Element[]=[],dates:Element[]=[],links:Element[]=[],blocks:Element[]=[];
  for(const node of visible(page,blocks)){
    if(!('tagName' in node))continue;
    if(node.tagName==='link'&&attr(node,'rel')==='canonical')links.push(node);
    if(node.tagName==='time'&&attr(node,'data-travel-date')!==undefined)dates.push(node);
    if(node.tagName==='article'&&has(node,'rail-direct-card')&&attr(node,'data-card-kind')==='train')cards.push(node);
  }
  const selected=text(dates[0]).match(/^(\d{4})年(\d{1,2})月(\d{1,2})日$/u);
  if(links.length!==1||attr(links[0],'href')!==url||dates.length!==1||attr(dates[0],'datetime')!==date||
    selected?.slice(1).map(n=>n.padStart(2,'0')).join('-')!==date)throw new ProviderQueryError('date','去哪儿页面未确认所选日期，已跳过本次查询。');

  const inventory=readInventory(blocks);
  const offers:ServiceOffer[]=[];
  for(const card of cards){
    const fields=elements(card);
    const field=(name:string)=>fields.find(el=>has(el,name));
    const stations=fields.filter(el=>has(el,'rail-direct-station')).map(text);
    const [from,to]=stations,number=text(field('rail-direct-train-code'));
    if(stations.length!==2||!origin.matches(from)||!destination.matches(to)||!matchesTrain(query.mode,number)||
      attr(card,'data-train-id')!==number+'-'+from+'-'+to)continue;
    const start=time(field('train-depart-time')),end=time(field('train-arrive-time'));
    if(!start||!end||start.date!==date)continue;
    const days=(end.ms-start.ms)/86400000,elapsed=days*1440+end.minutes-start.minutes;
    const span=text(field('rail-direct-duration')).match(/^(?:(\d{1,2})时)?(?:([0-5]?\d)分)?$/u);
    if(!span||days<0||days>3||elapsed<=0||elapsed!==Number(span[1]??0)*60+Number(span[2]??0))continue;
    const quote=/预约|开售|停售|售罄|停运|调图/.test(text(card))?undefined:fare(fields,people,inventory,
      number+'-'+from+'-'+to,start.date+' '+start.clock,end.date+' '+end.clock,days);
    offers.push({source:'去哪儿',operator:'中国铁路',date,url,number,from,to,depart:start.clock,arrive:end.clock,days,
      price:quote?.price??null,seat:quote?.seat??'仅供时刻参考',policy:quote?.policy??'票价或满足人数的余票未确认，请在原站核实。'});
  }
  return offers;
}
