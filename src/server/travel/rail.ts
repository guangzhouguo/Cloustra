import {parse,type DefaultTreeAdapterMap} from 'parse5';
import type {TravelQuery,ServiceOffer} from '../../shared/trip-services.js';
import {publicPage} from './public-page.js';
import {ProviderQueryError} from './provider-results.js';

type Station={name:string;pinyin:string;city:string};
type StationIndex=Map<string,Station>;
const directoryURL='https://kyfw.12306.cn/otn/resources/js/framework/station_name.js';
let directory:{until:number;stations:StationIndex}|undefined;
const loading=new WeakMap<AbortSignal,Promise<StationIndex>>();

// Only the public station directory is cached. Parse its data fields as text,
// never execute a script from either the railway site or the booking page.
async function stationIndex(signal:AbortSignal){
  if(directory&&directory.until>Date.now())return directory.stations;
  const source=await publicPage(directoryURL,signal);
  const stations:StationIndex=new Map();
  for(const entry of source.split('@').slice(1)){
    const [,name,code,pinyin,,,,city]=entry.split('|');
    if(/^[\p{Script=Han}·]{1,24}$/u.test(name)&&/^[A-Z]{3}$/.test(code)&&/^[a-z]{1,64}$/.test(pinyin)){
      stations.set(name,{name,pinyin,city});
    }
  }
  if(!stations.size)throw Error('暂时无法核对铁路站名，请稍后再试。');
  directory={until:Date.now()+86400000,stations};
  return stations;
}

function endpoint(input:string,stations:StationIndex){
  const text=input.replace(/\s+/gu,'');
  const place=text.replace(/(?:(?:火车|高铁)?站|市)$/u,'');
  const name=place==='香港'&&!text.endsWith('站')&&!stations.has(place)?'香港西九龙':place;
  const station=stations.get(name);
  if(!station)throw new ProviderQueryError('station','未匹配到铁路站名，请填写城市或完整车站名，例如成都东站。');
  const citySearch=!text.endsWith('站')&&station.city===name;
  // Providers often include other stations in the same city, even on a
  // station-specific page. Recheck both endpoints of every direct train.
  return {name:station.name,city:/^[\p{Script=Han}·]{1,24}$/u.test(station.city)?station.city:'',pinyin:station.pinyin,
    matches:(stop:string)=>stop===name||citySearch&&stations.get(stop)?.city===name};
}

export function matchesTrain(mode:TravelQuery['mode'],number:string){
  return mode==='火车'?/^(?:[A-Z]\d{1,5}|\d{4,5})$/.test(number):mode==='高铁'&&/^[GDC]\d{1,5}$/.test(number);
}

// 12306 and Qunar use hkwestkowloon, but Ctrip only returns trains on the
// Chinese transliteration of the station's name.
function ctripSlug(stop:Station){
  return stop.name==='香港西九龙'?'xianggangxijiulong':stop.pinyin;
}

type Element=DefaultTreeAdapterMap['element'];
type Node=DefaultTreeAdapterMap['node'];
const attribute=(el:Element,name:string)=>el.attrs.find(a=>a.name===name)?.value??'';
const has=(el:Element,name:string)=>attribute(el,'class').split(/\s+/u).includes(name);
function children(node:Node){
  if(!('childNodes' in node))return [];
  return node.childNodes.filter((n):n is Element=>'tagName' in n&&!['style','script','template'].includes(n.tagName));
}
function text(node?:Node):string{
  if(!node||!('childNodes' in node))return '';
  return node.childNodes.map(n=>'value' in n?n.value:text(n)).join('').replace(/\s+/gu,'');
}
function hidden(node:Element){
  return node.attrs.some(a=>a.name==='hidden')||/display\s*:\s*none|visibility\s*:\s*hidden/iu.test(attribute(node,'style'));
}
const clock=/^(?:[01]\d|2[0-3]):[0-5]\d$/;
const minutes=(t:string)=>Number(t.slice(0,2))*60+Number(t.slice(3));

// Read only literal rows of the direct train array in the page's Nuxt data.
// No script execution. Hide quoted text before finding assignments so an ad,
// a URL or a transfer description cannot inject a second train or delimiter.
type SeatQuote={seat:string;count:number;price:number};
function seatInventory(source:string,date:string){
  const prices=new Map<string,SeatQuote>();
  try{
    if(source.length>4000000)return;
    const strings:string[]=[];
    const masked=source.trim().replace(/"(?:[^"\\\r\n]|\\.)*"|["#]/gu,s=>{
      if(s.length<2)throw Error();
      return '#'+(strings.push(s)-1);
    });
    const head=/^window\.__NUXT__=\(function\(([\w$,]+)\)\{/u.exec(masked);
    const end=masked.lastIndexOf('}}(');
    if(!head||end<head[0].length||!masked.endsWith('));'))return;
    const statements=masked.slice(head[0].length,end+1).split(';');
    const result=statements.pop()!;
    const array=/,trainList:([\w$]+),originTrainList:\1[,}]/u.exec(result)?.[1];
    if(!array||!result.startsWith('return {')||result.split('trainList:').length!==2)return;
    const names=head[1].split(','),values=masked.slice(end+3,-3).split(',');
    if(names.length!==values.length||new Set(names).size!==names.length)return;
    const refs=new Map(names.map((name,i)=>[name,values[i]]));
    const length=Number(/^Array\((\d{1,4})\)$/u.exec(refs.get(array)??'')?.[1]);
    if(!(length>0&&length<=1600))return;
    const literal=(v:string)=>{
      if(/^#\d+$/u.test(v))return strings[Number(v.slice(1))];
      if(/^(?:true|false|null|-?\d+(?:\.\d+)?)$/u.test(v))return v;
      if(/^\.\d+$/u.test(v))return '0'+v;
      throw Error();
    };
    let index=0,total=0;
    const seen=new Set<string>();
    for(const line of statements){
      if(!line.startsWith(array+'['))continue;
      const prefix=array+'['+index+']=';
      index++;
      if(!line.startsWith(prefix+'{')||!line.endsWith('}'))return;
      const keys:Set<string>[]=[];
      const body=line.slice(prefix.length).replace(/:\.(?=\d)/gu,':0.');
      // Check expansion during substitution, before a repeated reference to
      // a large string could allocate the full output of String.replace.
      let size=0;
      const bounded=(v:string,initial:number)=>{
        size+=Math.max(0,v.length-initial);
        if(size>131072||total+size>8388608)throw Error();
        return v;
      };
      bounded(body,0);
      const json=body.replace(/#[0-9]+|[A-Za-z_$][\w$]*:?|[{}]/gu,v=>{
        if(v==='{'){if(keys.length>24)throw Error();keys.push(new Set());return v;}
        if(v==='}'){keys.pop();return v;}
        if(v.endsWith(':')){
          const fields=keys.at(-1)!;
          if(fields.has(v))throw Error();
          fields.add(v);
          return bounded(JSON.stringify(v.slice(0,-1))+':',v.length);
        }
        return bounded(literal(refs.get(v)??v),v.length);
      });
      total+=json.length;
      const r=JSON.parse(json);
      const key=JSON.stringify([r.TrainNumber,r.DepartStation,r.ArriveStation,r.DepartTime,r.ArriveTime,r.TakeDays]);
      if(seen.has(key))return;
      seen.add(key);
      if(!clock.test(r.DepartTime)||r.DepartTimeStamp!==Date.parse(date+'T'+r.DepartTime+':00+08:00')||
         r.IsBookable!==true||r.IsAdjustRoute!==false||r.IsSaleStop!==false||r.IsLocked!==false||
         !Array.isArray(r.SeatList)||!['二等座','硬座'].includes(r.SeatName))continue;
      const seats=r.SeatList.filter((s:{SeatName:string})=>s.SeatName===r.SeatName);
      const s=seats[0];
      if(seats.length!==1||s.SeatNameForBooking!==r.SeatName||s.SeatBookable!==true||s.IsHBSeat!==false||
         s.TicketInsufficient!==false||s.BookingFee!==0||s.SeatInventory!==r.TicketCount||
         s.SeatInventoryForAdult!==0&&s.SeatInventoryForAdult!==r.TicketCount||
         ![s.SeatPrice,s.ShowSeatPrice,r.ShowPrice].every(n=>n===r.Price)||
         s.SeatRealPrice!==0&&s.SeatRealPrice!==r.Price)continue;
      prices.set(key,{seat:r.SeatName,count:r.TicketCount,price:r.Price});
    }
    if(index===length)return prices;
  }catch{/* An unknown data format leaves only the displayed starting price. */}
}

export async function railEndpoints(query:TravelQuery,signal:AbortSignal){
  signal.throwIfAborted();
  const {date}=query;
  if((query.mode!=='高铁'&&query.mode!=='火车')||!/^\d{4}-\d\d-\d\d$/u.test(date)||!Number.isFinite(Date.parse(date))||
    new Date(date).toISOString().slice(0,10)!==date)throw Error('请核对出发日期和交通方式。');
  // Parallel providers share a single lookup, without sharing cancellation
  // across independent requests.
  let pending=loading.get(signal);
  if(!pending){
    pending=stationIndex(signal).finally(()=>loading.delete(signal));
    loading.set(signal,pending);
  }
  const stations=await pending;
  signal.throwIfAborted();
  return {origin:endpoint(query.from,stations),destination:endpoint(query.to,stations)};
}

export async function rail(query:TravelQuery,signal:AbortSignal):Promise<ServiceOffer[]>{
  const {date,people}=query;
  const {origin,destination}=await railEndpoints(query,signal);
  const url='https://m.ctrip.com/html5/trains/'+ctripSlug(origin)+'-'+ctripSlug(destination)+'/?dDate='+date;
  const page=parse(await publicPage(url,signal));
  signal.throwIfAborted();
  const rows:Element[]=[];
  const queue=children(page);
  let canonical='',day='';
  const scripts:string[]=[];
  while(queue.length){
    const el=queue.pop()!;
    if(hidden(el))continue;
    for(const node of el.childNodes)if('tagName' in node&&node.tagName==='script'&&!hidden(node)&&!attribute(node,'src')){
      const raw=node.childNodes[0];
      if(raw&&'value' in raw&&raw.value.trimStart().startsWith('window.__NUXT__='))scripts.push(raw.value);
    }
    if(el.tagName==='link'&&attribute(el,'rel')==='canonical')canonical=attribute(el,'href');
    if(el.tagName==='li'&&has(el,'now'))day=text(el);
    if(el.tagName==='li'&&has(el,'train-sel-box'))rows.push(el);
    else queue.push(...children(el).reverse());
  }
  const weekday='日一二三四五六'[new Date(date).getUTCDay()];
  if(canonical!==url||day!==date.slice(5)+'周'+weekday)throw new ProviderQueryError('date','携程页面未确认所选日期，已跳过本次查询。');

  const inventory=scripts.length===1?seatInventory(scripts[0],date):undefined;
  const offers:ServiceOffer[]=[];
  for(const row of rows){
    const body=children(row).find(el=>has(el,'train-sel-bd'));
    if(!body||hidden(body))continue;
    const fields=children(body).filter(el=>!hidden(el));
    const field=(name:string)=>fields.find(el=>has(el,name));
    const start=field('sel-from'),end=field('sel-to'),train=field('sel-checi');
    if(!start||!end||!train)continue;
    const [depart,from]=children(start).map(text);
    const [arrival,to]=children(end).map(text);
    const [duration,number]=children(train).filter(el=>el.tagName==='p').map(text);
    const times=arrival?.match(/^([\d:]+)\+([0-3])$/u);
    if(!times||!clock.test(depart)||!clock.test(times[1])||!origin.matches(from)||!destination.matches(to)||!matchesTrain(query.mode,number))continue;
    const arrive=times[1],days=Number(times[2]);
    const span=duration?.match(/^(?:(\d{1,2})时)?(?:(\d{1,2})分)?$/u);
    const elapsed=days*1440+minutes(arrive)-minutes(depart);
    if(!span||elapsed<=0||elapsed!==Number(span[1]??0)*60+Number(span[2]??0))continue;

    // A published "起" is not the price of any specific seat class. Suppress
    // it for reservations, unavailable seats and insufficient group capacity.
    const fare=field('sel-price');
    const priceTag=fare&&children(fare).find(el=>has(el,'train-price')&&!hidden(el));
    const amount=Number(text(priceTag).match(/^[¥￥](\d{1,5}(?:\.\d{1,2})?)起$/u)?.[1]);
    const info=children(row).find(el=>has(el,'sel-info')&&!hidden(el));
    // A higher class being in stock does not confirm the advertised minimum.
    const lowest=info&&children(info)[0];
    const enough=lowest&&!hidden(lowest)&&!has(lowest,'disabled')&&
      Number(text(lowest).match(/^(?:二等座|二等卧|硬座|硬卧|动卧)[:：](\d{1,3})张$/u)?.[1])>=people;
    const price=amount>0&&enough&&!/预约|开售|停售|停运|售罄|抢票|调图/.test(text(row))?amount:null;
    const quote=inventory?.get(JSON.stringify([number,from,to,depart,arrive,days]));
    const confirmed=quote&&price===quote.price&&text(lowest).replace('：',':')===quote.seat+':'+quote.count+'张'&&
      (quote.count!==99||people<=20);
    offers.push({source:'携程火车票',operator:'中国铁路',url,date,from,to,depart,arrive,days,number,price,
      seat:confirmed?quote.seat:price===null?'仅供时刻参考':'单人起价 · 席别待核',
      policy:confirmed?'单人席别参考价，余票与退改规则请在原站核实。':
        price===null?'票价或满足人数的余票未确认，请在原站核实。':'起价对应席别、余票和退改规则请在原站核实。'});
  }
  return offers;
}
