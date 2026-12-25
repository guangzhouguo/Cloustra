import data from './trip-airport-data.json' with {type:'json'};

export type AirportMatch={city:string;airport?:string;zone:string;codes:string[]};
const zones=new Map<string,string>();
const cities=new Map<string,string>();
const groups=new Map<string,string[]>();
for(const [zone,packed] of Object.entries(data.zones)){
  for(const code of packed.match(/.../g)!)zones.set(code,zone);
}
for(const [city,packed] of Object.entries(data.groups)){
  const codes=packed.match(/.../g)!;
  groups.set(city,codes);
  for(const code of codes)cities.set(code,city);
}

// The input names and times can originate outside the app. Keep all memoization bounded.
function memo<T>(limit:number){
  const entries=new Map<string,T>();
  return (key:string,compute:()=>T)=>{
    if(entries.has(key))return entries.get(key)!;
    const value=compute();
    if(entries.size===limit)entries.delete(entries.keys().next().value!);
    entries.set(key,value);
    return value;
  };
}
const countries:Record<string,string>={'韩国':'Asia/Seoul','日本':'Asia/Tokyo','英国':'Europe/London','法国':'Europe/Paris','德国':'Europe/Berlin','泰国':'Asia/Bangkok'};
const matches=memo<AirportMatch|undefined>(1024);
// The city table still supplies the former name 阿勒泰机场. Accept the
// published name only as an airport, keeping any explicit code or terminal.
// https://www.caac.gov.cn/XXGK/XXGK/ZCFBJD/202311/t20231122_222118.html
const airportAliases=new Map([['阿勒泰雪都','AAT'],['新疆阿勒泰雪都','AAT'],['新疆阿勒泰','AAT']]);
function lookup(table:Record<string,string>,key:string){
  return Object.hasOwn(table,key)?table[key]:undefined;
}
function resolveAirport(input:string):AirportMatch|undefined{
  const hint=input.match(/\(([A-Z]{3})\)/u);
  let label=hint?input.replace(hint[0],''):input;
  const terminal=/(?:T\d{1,2}[A-Z]?|\d{1,2}[号號]|第?[一二三四五六七八九十\d]+[号號]?(?=航站[楼樓]|航[廈厦])|TERMINAL\d{1,2})(?:航站[楼樓]|航[廈厦])?$/u;
  const hasTerminal=terminal.test(label);
  label=label.replace(terminal,'');
  const suffix=/(?:(?:国际|國際)?[机機][场場]|(?:国際)?空港|(?:INTERNATIONAL)?AIRPORT)$/u;
  const isSite=suffix.test(label);
  label=label.replace(suffix,'');
  if(!lookup(data.cities,label))label=label.replace(/市$/u,'');
  const short=hasTerminal||isSite;
  const getSite=(s:string)=>lookup(data.sites,s)??(short?lookup(data.short,s)??airportAliases.get(s):undefined);
  // Only accept a country prefix when the bundled airport and timezone agree.
  let airport=zones.has(label)?label:getSite(label);
  if(!airport&&isSite){
    const prefix=label.slice(0,2),site=getSite(label.slice(2));
    if(site&&Object.hasOwn(countries,prefix)&&zones.get(site)===countries[prefix])airport=site;
  }
  if(!airport&&label.includes('市')){
    const [place,...rest]=label.split('市');
    if(lookup(data.cities,place)&&rest.length===1)airport=getSite(place+rest[0]);
  }
  const city=airport?(cities.get(airport)??airport):(groups.has(label)?label:lookup(data.cities,label));
  if(!city)return;
  const all=groups.get(city)??[city];
  if(hint){
    if(!all.includes(hint[1])||airport&&airport!==hint[1])return;
    airport=hint[1];
  }
  if(!airport&&all.length===1&&short)airport=all[0];
  if(!airport&&hasTerminal)return;
  const codes=airport?[airport]:all;
  const zone=zones.get(codes[0]);
  if(!zone)return;
  return airport?{city,airport,zone,codes}:{city,zone,codes};
}

/** Exact city, airport and terminal names only. A literal airport IATA code narrows even a shared city code. */
export function airportMatch(input:string):AirportMatch|undefined{
  if(!input||input.length>192)return;
  const key=input.normalize('NFKC').toUpperCase().replace(/[\s.'’·‐‑–—-]/gu,'');
  const match=matches(key,()=>resolveAirport(key));
  return match?{...match,codes:[...match.codes]}:undefined;
}

/** Terminal restrictions must survive airport aliases and cache lookups. */
export function airportTerminal(place:string){
  const text=place.normalize('NFKC').toUpperCase().replace(/[\s.'’·‐‑–—-]/gu,'').replace(/\([A-Z]{3}\)/u,'');
  const found=text.match(/(?:(?:T|TERMINAL)(\d{1,2}[A-Z]?)|第?([一二三四五六七八九十]|\d{1,2})(?:[号號]|(?=航)))(?:航站[楼樓]|航[廈厦])?$/u);
  const t=found?.[1]??found?.[2];
  if(!t)return;
  const chinese='一二三四五六七八九十'.indexOf(t);
  return 'T'+(chinese<0?t:chinese+1);
}

export function hasOtherAirports(place:string){
  const match=airportMatch(place);
  return !!match?.airport&&(groups.get(match.city)?.length??0)>1;
}

// A separate, opt-in expansion for a planner-selected interchange. Never
// broaden the lookup key of a user-specified airport.
export function otherCityAirports(place:string){
  const match=airportMatch(place);
  return match?.airport?(groups.get(match.city)??[]).filter(code=>code!==match.airport):[];
}

const formatters=memo<Intl.DateTimeFormat|undefined>(64);
const stamps=memo<string>(4096);
const minutes=memo<number>(4096);
const offsets=memo<number[]>(512);

/** UTC epoch minutes to local civil time. The host's system zone is never consulted. */
export function localStamp(minute:number,zone:string):string{
  if(!Number.isSafeInteger(minute)||Math.abs(minute)>144_000_000_000||!zone||zone.length>80)return '';
  return stamps(zone+'|'+minute,()=>{
    const fmt=formatters(zone,()=>{
      try{
        return new Intl.DateTimeFormat('en-US',{timeZone:zone,calendar:'gregory',hourCycle:'h23',
          year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',era:'short'});
      }catch{return undefined;}
    });
    if(!fmt)return '';
    const parts=Object.fromEntries(fmt.formatToParts(minute*60000).map(p=>[p.type,p.value]));
    if(parts.era!=='AD'||parts.year.length>4)return '';
    return parts.year.padStart(4,'0')+'-'+parts.month+'-'+parts.day+'T'+parts.hour+':'+parts.minute;
  });
}

/** Missing civil minutes are invalid. When clocks repeat, choose the earlier occurrence. */
export function localMinute(stamp:string,zone:string):number{
  if(!zone||zone.length>80||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/u.test(stamp))return NaN;
  return minutes(zone+'|'+stamp,()=>{
    const ms=Date.parse(stamp+'Z');
    if(!Number.isFinite(ms)||new Date(ms).toISOString().slice(0,16)!==stamp)return NaN;
    const wall=ms/60000;
    // Sample both sides of the local day. Validate every candidate by round trip,
    // including half-hour changes, date-line jumps and DST overlaps.
    const day=stamp.slice(0,10);
    const shifts=offsets(zone+'|'+day,()=>{
      const utcDay=Date.parse(day+'T00:00Z')/60000;
      const result=new Set<number>();
      for(const delta of [-24,0,12,24,48]){
        const probe=utcDay+delta*60;
        const local=localStamp(probe,zone);
        if(local)result.add(Date.parse(local+'Z')/60000-probe);
      }
      return [...result].sort((a,b)=>b-a);
    });
    for(const shift of shifts){
      if(localStamp(wall-shift,zone)===stamp)return wall-shift;
    }
    return NaN;
  });
}
