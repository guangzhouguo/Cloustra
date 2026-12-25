import {z} from 'zod';
import atlas from '../../client/itinerary/route-atlas.json' with {type:'json'};
import type {Weather} from '../../shared/trip-services.js';
import {publicPage} from './public-page.js';

// Resolve the destination locally. Station/airport coordinates and user text
// are never included in the forecast request, even for a known address.
const cities=new Map(Object.entries(atlas.cities));
const ordered=[...cities.keys()].sort((a,b)=>b.length-a.length);
const aliases=new Map<string,string>([['西湖','杭州'],['西湖湖滨','杭州'],['福田站','深圳'],['汉口站','武汉'],['武昌站','武汉']]);
for(const station of Object.keys(atlas.rail)){
  const city=ordered.find(c=>station.startsWith(c));
  if(city)aliases.set(station.slice(0,-1),city);
}
for(const [code,[label]] of Object.entries(atlas.airports)){
  if(typeof label!=='string'||!label)continue;
  const city=ordered.find(c=>label.startsWith(c));
  if(!city)continue;
  aliases.set(code,city);
  aliases.set(label,city);
  if(label!==city)aliases.set(label.slice(city.length)+'机场',city);
}
function cityFor(input:string){
  const name=input.normalize('NFKC').trim().replace(/\s+/gu,'').toUpperCase().replace(/国际机场/u,'机场')
    .replace(/(?:T\d[A-Z]?|\d号)(?:航站楼)?$/u,'');
  const short=name.replace(/(?:(?:高铁|火车)?站|机场)$/u,'');
  return aliases.get(name)??aliases.get(short)??ordered.find(city=>name.startsWith(city+'市')||
    short===city||short.startsWith(city)&&/^(?:东|南|西|北|西湖|西湖湖滨)$/u.test(short.slice(city.length)));
}

// Open-Meteo daily weather_code uses WMO weather interpretation codes.
// https://open-meteo.com/en/docs
const conditions:Record<number,string>={
  0:'晴',1:'晴间多云',2:'多云',3:'阴',45:'雾',48:'雾凇',
  51:'小毛毛雨',53:'毛毛雨',55:'强毛毛雨',56:'轻微冻毛毛雨',57:'强冻毛毛雨',
  61:'小雨',63:'中雨',65:'大雨',66:'冻雨',67:'强冻雨',
  71:'小雪',73:'中雪',75:'大雪',77:'米雪',80:'阵雨',81:'中等阵雨',82:'强阵雨',
  85:'阵雪',86:'强阵雪',95:'雷暴',96:'雷暴伴冰雹',97:'强雷暴',99:'雷暴伴强冰雹',
};
const values=z.array(z.number().nullable()).max(16);
const forecast=z.object({
  latitude:z.number(),longitude:z.number(),timezone:z.literal('Asia/Shanghai'),utc_offset_seconds:z.literal(28800),
  daily_units:z.object({temperature_2m_min:z.literal('°C'),temperature_2m_max:z.literal('°C'),precipitation_probability_max:z.literal('%')}),
  daily:z.object({time:z.array(z.iso.date()).max(16),weather_code:values,temperature_2m_min:values,
    temperature_2m_max:values,precipitation_probability_max:values}),
});

export async function weather(place:string,date:string,signal:AbortSignal):Promise<Weather|undefined>{
  signal.throwIfAborted();
  const today=new Date(Date.now()+8*3600000).toISOString().slice(0,10);
  const day=(Date.parse(date)-Date.parse(today))/86400000;
  if(!z.iso.date().safeParse(date).success||day<0||day>=16)return;
  const city=cityFor(place);
  if(!city||!cities.has(city))return;
  const [lon,lat]=cities.get(city)!;
  const params=new URLSearchParams({latitude:lat.toFixed(2),longitude:lon.toFixed(2),timezone:'Asia/Shanghai',forecast_days:'16',
    daily:'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max'});
  try{
    // Always request the same window; only select the actual travel date here.
    const json=await publicPage('https://api.open-meteo.com/v1/forecast?'+params,signal);
    const result=forecast.safeParse(JSON.parse(json));
    if(!result.success||Math.abs(result.data.latitude-lat)>.5||Math.abs(result.data.longitude-lon)>.5)return;
    const {daily}=result.data;
    const i=daily.time.indexOf(date);
    if(i<0||daily.time.lastIndexOf(date)!==i)return;
    const low=daily.temperature_2m_min[i],high=daily.temperature_2m_max[i];
    const code=daily.weather_code[i],rain=daily.precipitation_probability_max[i];
    if(low==null||high==null||low>high||low< -90||high>65||code==null||!conditions[code])return;
    return {place:city,date,low,high,description:conditions[code],rain:rain!=null&&rain>=0&&rain<=100?rain:null};
  }catch{
    signal.throwIfAborted();
    return;
  }
}
