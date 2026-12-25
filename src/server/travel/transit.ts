import {setTimeout as delay} from 'node:timers/promises';
import {z} from 'zod';
import {amapLocation,isMapPin,pinProblem} from '../../shared/trip-map-pin.js';
import {hotelCity,providerIds} from '../../shared/trip-hotel-cities.js';
import {cityHubQuery,cityStopReason,stopCity} from '../../shared/trip-stop-city.js';
import {hotelLabel,hotelStreet} from '../../shared/trip-hotels.js';
import {airportMatch,airportTerminal,localStamp} from '../../shared/trip-airports.js';
import airportData from '../../shared/trip-airport-data.json' with {type:'json'};
import type {TransferIssue,TransferQuery,TransferResult} from '../../shared/trip-services.js';
import {didiEstimate} from './didi.js';
import {amapTaxiSearch} from './amap-taxi.js';
import {publicPage} from './public-page.js';
import {travelSetting} from './source-context.js';
import {cityHub,hubLabels,type Hub} from './city-hubs.js';
import {taxiRouteResult,taxiTollDetail,transitRouteResult} from './transit-routes.js';

type Provider=NonNullable<TransferQuery['provider']>;
type Config={provider:Provider;key:string;blocked?:MapIssue};
type Point={location:string;city?:string;label?:string;level?:string;cityName?:string};
type Outcome=TransferResult|TransferIssue;
type Lookup=(address:string,other:string,explicit:boolean,metro?:boolean,street?:string)=>Promise<Point[]>;
type Directions=(path:string,params:Record<string,string>)=>Promise<unknown>;
type TaxiPreview=(estimate:TransferResult,from:Point,to:Point,origin:string,destination:string)=>Promise<TransferResult>;

// Bind a request to the provider the user accepted. Never retry it on another map service.
function configuration():Config|undefined{
  const amap=travelSetting('CLOUSTRA_AMAP_KEY'),baidu=travelSetting('CLOUSTRA_BAIDU_MAP_AK');
  const selected=travelSetting('CLOUSTRA_MAP_PROVIDER')?.toLowerCase();
  if(amap&&(selected==='amap'||!selected&&!baidu))return {provider:'高德',key:amap};
  if(baidu&&(selected==='baidu'||!selected&&!amap))return {provider:'百度',key:baidu};
}
export const mapProvider=():Provider|undefined=>configuration()?.provider;

type Failure='denied'|'limited'|'unavailable'|'timeout';
type Check={status:Failure|'ok'|'partial';message:string};
class MapIssue extends Error{
  constructor(message:string,readonly status:Failure='unavailable'){super(message);}
}
const response=z.object({
  status:z.union([z.string(),z.number()]),infocode:z.union([z.string(),z.number()]).optional(),
  count:z.union([z.string(),z.number()]).optional(),
  route:z.unknown().optional(),result:z.unknown().optional(),geocodes:z.unknown().optional(),
  poi_infos:z.unknown().optional(),pois:z.unknown().optional(),regeocode:z.unknown().optional(),
});
const limited='地图查询额度或频率受限，请稍后再试。';
const denied='地图授权不可用，请检查主机密钥、访问范围及服务权限。';
const unavailable='地图暂时无法核实路线，请稍后重查。';
// Neither provider errors nor fetch exceptions are safe for display. A provider
// status of 401 (Baidu concurrency) is distinct from an HTTP 401 (credentials).
function failure(error:unknown,signal:AbortSignal):MapIssue{
  if(signal.aborted||error instanceof Error&&error.name==='TimeoutError')return new MapIssue('地图查询超时，请稍后重查。','timeout');
  if(error instanceof MapIssue)return error;
  const http=(error as {httpStatus?:number})?.httpStatus;
  if(http===429)return new MapIssue(limited,'limited');
  if(http===401||http===403)return new MapIssue(denied,'denied');
  return new MapIssue(unavailable);
}
function rejected(amap:boolean,code:string){
  // https://lbs.amap.com/api/webservice/guide/tools/info
  // https://lbsyun.baidu.com/faq/api?title=webapi/appendix
  if(amap&&code==='10010')return new MapIssue('高德单 IP 访问受限（10010），无法自动恢复。请核对出口 IP 白名单并向高德提交工单。','limited');
  if(amap&&code==='10003')return new MapIssue('高德日额度受限，次日零点恢复。','limited');
  if(amap&&code==='10004')return new MapIssue('高德每分钟查询次数受限，下一分钟可再试。','limited');
  if(amap?['10014','10015','10019','10020','10021','10029','10044','10045','40000','40003'].includes(code)
      :/^(?:4|3\d\d|401|402)$/.test(code))return new MapIssue(limited,'limited');
  if(amap&&code==='10001')return new MapIssue('高德授权失败，请核对 Web 服务 Key 是否正确且仍有效。','denied');
  if(!amap&&code==='240')return new MapIssue('百度授权缺少服务权限，请在服务端 AK 中检查地理编码和路线规划。','denied');
  if(code===(amap?'10005':'210'))return new MapIssue('地图授权未通过，请在服务商控制台核对主机出口 IP 白名单。','denied');
  if(code===(amap?'10007':'211'))return new MapIssue('地图授权要求额外签名，当前仅支持无需签名的服务端密钥。','denied');
  if(code===(amap?'10009':'203'))return new MapIssue('地图授权类型不符，请使用'+(amap?'高德 Web 服务 Key。':'百度服务端 AK。'),'denied');
  if(amap?['10001','10002','10006','10008','10012','10013','10026','10041','40002'].includes(code)
      :/^(?:3|5|9|101|102|2\d\d)$/.test(code))return new MapIssue(denied,'denied');
  if(amap&&['20011','20800'].includes(code))return new MapIssue('起点或终点超出地图接驳服务范围。');
  if(amap&&['20801','20802','20803'].includes(code))return new MapIssue('地图无法连通起终点，请核对距离或将上下车点改到附近道路。');
  if(amap?['20000','20001'].includes(code):code==='2')return new MapIssue('地图未接受查询参数，请检查地点和出行日期。');
  return new MapIssue(unavailable);
}
// Baidu personal accounts have separate 3 QPS limits for geocoding and
// directions. Share timestamps across concurrent trips and probes on this host.
// https://lbsyun.baidu.com/solutions/privilege
// Queue slot reservations in request order, but let the HTTP calls overlap.
// Racing timers for the same window otherwise allow later points to jump ahead.
function throttle(){
  const starts:number[]=[];
  let tail=Promise.resolve();
  return (signal:AbortSignal)=>{
    const slot=tail.then(()=>waitForSlot(starts,signal));
    tail=slot.catch(()=>{});
    return slot;
  };
}
const geocodes=throttle(),directions=throttle();
function baiduSlot(path:string,signal:AbortSignal){
  return (path==='geocoding/v3/'?geocodes:directions)(signal);
}
// Conservative local pacing, independent of any particular Amap plan.
// Keys are fixed API paths. Never store a credential or an address here.
const amapWindows=new Map<string,ReturnType<typeof throttle>>();
function amapSlot(path:string,signal:AbortSignal){
  if(!amapWindows.has(path))amapWindows.set(path,throttle());
  return amapWindows.get(path)!(signal);
}
async function waitForSlot(starts:number[],signal:AbortSignal){
  for(;;){
    signal.throwIfAborted();
    const now=performance.now();
    while(starts.length&&starts[0]<=now-1000)starts.shift();
    if(starts.length<3){starts.push(now);return;}
    await delay(Math.ceil(starts[0]+1000-now),undefined,{signal});
  }
}
async function load(config:Config,path:string,params:Record<string,string>,signal:AbortSignal){
  signal.throwIfAborted();
  const {key,provider}=config;
  const amap=provider==='高德';
  if(config.blocked)throw config.blocked;
  await (amap?amapSlot:baiduSlot)(path,signal);
  signal.throwIfAborted();
  if(config.blocked)throw config.blocked;
  const base=amap?'https://restapi.amap.com/v3/':'https://api.map.baidu.com/';
  const query=new URLSearchParams({...params,...(amap?{key}:{ak:key,output:'json'})});
  try{
    const raw=await publicPage(base+path+'?'+query,signal);
    const data=response.parse(JSON.parse(raw));
    if(String(data.status)===(amap?'1':'0'))return data;
    throw rejected(amap,String(amap?data.infocode:data.status));
  }catch(error){
    const issue=failure(error,signal);
    // A failed credential or a quota limit should not be retried for each leg.
    if(issue.status==='limited'||issue.status==='denied')config.blocked=issue;
    throw issue;
  }
}

const label=z.string().trim().min(1).max(100).regex(/^[^<>\p{Cc}]+$/u).optional().catch(undefined);
const preciseLevel=(level?:string)=>!level||!/^(?:UNKNOWN|未知|国家|省|市|城市|区县|区|县|乡镇|街道|道路|商圈|村庄|乡镇村|村庄级地名|开发区|乡镇级地名)$/i.test(level);
const amapPoint=z.object({
  location:z.string().regex(/^\d{1,3}(?:\.\d+)?,\d{1,2}(?:\.\d+)?$/),
  citycode:z.string().regex(/^\d+$/),city:label,formatted_address:label,level:label,
});
const baiduPoint=z.object({
  location:z.object({lng:z.number(),lat:z.number()}),city:label,formatted_address:label,name:label,
  precise:z.number().optional(),confidence:z.number().optional(),level:label,
});
const valid=(lng:number,lat:number)=>lng>0&&lng<=180&&lat>0&&lat<=90;
function amapCoordinates(value:string){
  const coordinates=value.split(',');
  if(!valid(Number(coordinates[0]),Number(coordinates[1])))return '';
  // The direction service accepts at most six decimal places.
  return coordinates.map(n=>(n.split('.')[1]?.length??0)>6?Number(n).toFixed(6):n).join(',');
}
async function locate(config:Config,address:string,signal:AbortSignal):Promise<Point[]>{
  if(isMapPin(address)){
    // https://lbs.amap.com/api/webservice/guide/api/georegeo
    // Only resolve administrative metadata. Do not move to the nearest POI
    // or use the user's exact coordinates for another service's taxi quote.
    const location=amapLocation(address);
    if(config.provider!=='高德'||!location)return [];
    const raw=await load(config,'geocode/regeo',{location,extensions:'base'},signal);
    const result=z.object({addressComponent:z.object({citycode:z.string().regex(/^\d{3,4}$/),
      adcode:z.string().regex(/^\d{6}$/),city:label,province:label})}).safeParse(raw.regeocode);
    if(!result.success||!/^(?:1[1-5]|2[1-3]|3[1-7]|4[1-6]|5[0-4]|6[1-5])/.test(result.data.addressComponent.adcode))return [];
    const {citycode,city,province}=result.data.addressComponent;
    return [{location,city:citycode,cityName:city??province}];
  }
  if(config.provider==='高德'){
    const raw=await load(config,'geocode/geo',{address},signal);
    const geos=z.array(amapPoint).safeParse(raw.geocodes).data;
    if(!geos||Number(raw.count)>geos.length)return [];
    return geos.map(p=>{
      const location=preciseLevel(p.level)?amapCoordinates(p.location):'';
      return {location,city:p.citycode,cityName:p.city,level:p.level,label:location?p.formatted_address:undefined};
    });
  }
  const raw=await load(config,'geocoding/v3/',{address,extension_poi_infos:'true'},signal);
  const infos=z.array(baiduPoint).safeParse(raw.poi_infos).data;
  const single=baiduPoint.safeParse(raw.result).data;
  // The first POI describes the same point as result. Some responses put
  // accuracy metadata only on result. Do not transfer it to a different POI.
  const points=infos?.length?infos:single?[single]:[];
  if(Number(raw.count)>points.length)return [];
  if(single&&infos?.length===1&&single.location.lat===infos[0].location.lat&&single.location.lng===infos[0].location.lng)
    points[0]={...single,...infos[0]};
  return points.map(p=>{
    const {lng,lat}=p.location;
    // Baidu directions require latitude first, in BD-09, at most six decimals.
    const precise=valid(lng,lat)&&preciseLevel(p.level)&&p.precise!==0&&
      (p.confidence===undefined?p.precise===1:p.confidence>=75);
    const title=p.name&&p.formatted_address?.endsWith(p.name)?p.formatted_address:[p.formatted_address,p.name].filter(Boolean).join('');
    return {location:precise?lat.toFixed(6)+','+lng.toFixed(6):'',city:p.city,label:precise?title:undefined};
  });
}

// Street-address geocoding often stops at the campus or airport. Keep the gate
// or terminal in the query. A single fuzzy POI is a suggestion, never a fix.
const landmark=amapPoint.extend({name:label,cityname:label,adname:label,adcode:label,typecode:label,address:label});
// Amap's city limit covers the entire prefecture, including several airports.
// Keep verified administrative identifiers, never a fixed pickup coordinate.
const airportDistricts=new Map([
  ['AAT',{name:'阿勒泰机场',city:'阿勒泰市',region:'阿勒泰地区',citycode:'0906',adcode:'654301'}],
]);
function airportDistrict(address:string){
  const code=airportMatch(address)?.airport;
  return code&&!airportTerminal(address)?airportDistricts.get(code):undefined;
}
type District=NonNullable<ReturnType<typeof airportDistrict>>;
const normalizedName=(s:string)=>s.normalize('NFKC').toUpperCase().replace(/[\s()·-]/gu,'')
  .replace('国际机场','机场').replace(/T?(\d+)号航站楼$/,'T$1').replace(/(T\d+)航站楼$/,'$1');
const stationName=(name:string)=>/站$/.test(name)&&!/(公交|地铁|汽车|客运|巴士|加油|收费)站$/.test(name);
function onlyCity(points:Point[]){
  const city=points[0]?.city;
  return city&&points.every(p=>p.city===city)?city:undefined;
}
function addressCity(address:string,points:Point[]){
  return onlyCity(points)??onlyCity(points.filter(p=>p.cityName?.endsWith('市')&&p.cityName.length>2&&address.startsWith(p.cityName.slice(0,-1))));
}
const hotelBranch=(address:string)=>/(?:酒店|客栈|宾馆|民宿|公寓|别院).*店[)）]?$/u.test(hotelLabel(address));
function branchCity(address:string){
  const city=hotelBranch(address)&&hotelCity(hotelLabel(address));
  return city&&!providerIds(city)?.zone?city:undefined;
}
const inCity=(name:string|undefined,city:string)=>name===city||name===city+'市';
function needsLandmark(address:string,points:Point[]){
  if(hotelBranch(address)){
    const [point]=points;
    return points.length!==1||!point.location||!point.label||
      !normalizedName(hotelLabel(point.label)).endsWith(normalizedName(hotelLabel(address)));
  }
  // Re-check a fully qualified candidate picked in the transfer editor.
  if(points.length>1&&points.some(p=>p.cityName&&address.startsWith(p.cityName)&&/市.+[区县].+/.test(address)))return true;
  if(points.length&&stationName(address)&&(points.length>1||!points[0].location||['公交地铁站点','门牌号'].includes(points[0].level??'')))return true;
  if(points.some(p=>p.level==='道路'||p.level==='商圈'||p.level==='未知')&&!points.some(p=>p.location))return true;
  if(points.some(p=>p.level==='公交地铁站点')&&!/(?:公交|地铁)站[)）]?$/.test(address))return true;
  if(points.length>1&&/机场.*(?:T\d+|航站楼)$/i.test(address))return true;
  if(points.length>1||!/(?:机场.*(?:T\d+|航站楼)|(?:大学|校区|学院).*门|酒店.*店[)）]?)$/i.test(address))return false;
  if(!points[0]?.location)return true;
  const suffix=normalizedName(address).match(/(?:T\d+|[东南西北正]+门|\d+号门)$/)?.[0];
  return !!(suffix&&points[0].label&&!normalizedName(points[0].label).includes(suffix));
}
// Compare the map's public address locally. Do not use a nearby landmark,
// stripped branch, prefix of a street number or a shared brand by itself.
// E.g. some agencies add (将军山团结路店) to a hotel's registered name.
function sameBuilding(name:string,street:string,city:string,p:z.infer<typeof landmark>){
  if(!p.address||!p.name||!p.typecode||!/^10(?:01\d\d|0000)$/u.test(p.typecode))return false;
  const local=(s:string)=>{
    const value=hotelLabel(s).replace(/\s+/gu,'');
    return value.startsWith(city)?value.slice(city.length).replace(/^市/u,''):value;
  };
  const building=(s:string)=>{
    let value=hotelLabel(s).replace(/\s+/gu,'');
    for(const prefix of [p.cityname,p.adname])if(prefix&&value.startsWith(prefix))value=value.slice(prefix.length);
    value=value.replace(/(栋|幢|号楼)\d{1,4}室$/u,'$1').replace(/十区(?=\d+栋$)/u,'10区');
    return hotelStreet.safeParse(value).data;
  };
  const door=building(street);
  if(!door||door!==building(p.address))return false;
  const parts=(s:string)=>local(s).match(/^(.{2,}(?:酒店|宾馆|客栈|民宿|公寓|别院))(?:\(([^()]+)店\))?$/u);
  const expected=parts(name),actual=parts(p.name);
  if(!expected||!actual||expected[1]!==actual[1])return false;
  if(!actual[2])return true;
  if(!expected[2])return false;
  const branch=local(actual[2]),full=local(expected[2]);
  return branch===full||branch.length>=4&&full.startsWith(branch);
}
async function landmarks(config:Config,address:string,city:string|undefined,signal:AbortSignal,metro=false,district?:District,street?:string):Promise<Point[]>{
  const limit=10;
  // A hotel's explicit city takes precedence over a fuzzy geocode and the
  // airport's municipality. County-level cities may be returned as adname.
  const branch=hotelBranch(address);
  const propertyCity=district?undefined:street?hotelCity(address):branchCity(address);
  const area=district?.city??propertyCity??city;
  const raw=await load(config,'place/text',{keywords:address,offset:String(limit),page:'1',extensions:'all',
    ...(area&&{city:area,citylimit:'true'})},signal);
  const pois=z.array(landmark).safeParse(raw.pois).data;
  if(!pois)return [];
  const points:Point[]=[],matches:Point[]=[];
  for(const p of pois){
    // Geographic names (roads, business districts) have no specific pick-up point.
    if(!p.name||city&&p.citycode!==city||p.typecode?.startsWith('19'))continue;
    if(propertyCity&&!inCity(p.cityname,propertyCity)&&!inCity(p.adname,propertyCity))continue;
    // Some hotels are listed under the generic accommodation code 100000.
    if(branch&&!p.typecode?.startsWith('10'))continue;
    const location=amapCoordinates(p.location);
    if(!location)continue;
    if(street){
      const town=district?.city.slice(0,-1)??propertyCity;
      if(!town||!p.typecode?.startsWith('10')||!p.adname||!p.cityname||
        district&&(p.cityname!==district.region||p.adname!==district.city||p.adcode!==district.adcode))continue;
      const prefix=inCity(p.adname,town)?p.adname:p.cityname+p.adname;
      const label=p.name.startsWith(prefix)?p.name:prefix+p.name;
      if(Number(raw.count)===pois.length&&sameBuilding(address,street,town,p))
        matches.push({location,city:p.citycode,cityName:district?.city??p.cityname,label});
      points.push({location:'',city:p.citycode,label});
      continue;
    }
    if(district){
      if(p.cityname!==district.region||p.adname!==district.city||p.adcode!==district.adcode)continue;
      const site=address===district.name;
      if(site?p.typecode!=='150104':!p.typecode?.startsWith('1001')&&p.typecode!=='100000')continue;
      const code=airportMatch(address)?.airport;
      const exact=site?!!code&&airportMatch(p.name)?.airport===code&&p.name.endsWith('机场')&&!airportTerminal(p.name):
        [p.name,district.city+p.name,district.city.slice(0,-1)+p.name].some(n=>
          normalizedName(hotelLabel(n))===normalizedName(hotelLabel(address)));
      const label=p.name.startsWith(district.city)?p.name:district.city+p.name;
      // Amap can advertise more results than it emits on a single page.
      // Only the verified IATA + district identity can resolve that discrepancy.
      const count=Number(raw.count);
      const complete=count===pois.length||site&&Number.isInteger(count)&&count>pois.length&&count<=limit;
      if(exact&&complete)matches.push({location,city:p.citycode,cityName:district.city,label});
      points.push({location:'',city:p.citycode,label});
      continue;
    }
    const cityName=p.cityname?.replace(/市$/,'')??'';
    const label=(p.cityname??'')+(p.adname&&!p.name.includes(p.adname)?p.adname:'')+p.name;
    const key=(name:string)=>normalizedName(branch?hotelLabel(name):name);
    const metroName=metro&&p.typecode==='150500'&&/[(（]地铁站[)）]$/u.test(p.name)?
      p.name.replace(/[(（]地铁站[)）]$/u,'站'):'';
    // Scenic areas often publish “景区全名-景点”. Only drop the
    // administrative suffix between two complete name components.
    const attraction=city&&p.typecode?.startsWith('1102')&&/^.+风景名胜区-.{2,}$/u.test(p.name)?
      p.name.replace('风景名胜区-',''):'';
    const names=[attraction,metroName,p.name,(p.cityname??'')+p.name,cityName+p.name,label];
    if(propertyCity&&inCity(p.adname,propertyCity))names.push(propertyCity+p.name,propertyCity+'市'+p.name);
    const exact=names.some(n=>key(n)===key(address));
    // A POI search often lists the station followed by dozens of entrances.
    // Require the full name and the parent category. Do not accept a child POI,
    // a different terminal or the first fuzzy result on a truncated page.
    const selected=p.cityname&&p.adname&&address===label&&p.typecode;
    const parent=city&&(selected||
      p.typecode==='150200'&&stationName(address)||
      p.typecode==='150104'&&(/机场.*(?:T\d+|航站楼)$/i.test(address)||
        address.endsWith('机场')&&!!airportMatch(address)?.airport&&airportMatch(address)?.airport===airportMatch(p.name)?.airport)||
      p.typecode==='140100'&&/(?:博物馆|博物院)$/.test(address)||
      p.typecode==='150500'&&metro&&stationName(address)||
      p.typecode==='061000'&&address.endsWith('步行街')||
      (branch||hotelCity(address)&&/(?:酒店|宾馆)$/u.test(address))&&p.typecode?.startsWith('1001')||
      p.typecode?.startsWith('1102'));
    const verified=propertyCity?Number(raw.count)===pois.length:parent||pois.length===1&&Number(raw.count)===1;
    if(exact&&verified)matches.push({location,city:p.citycode,cityName:p.cityname,label});
    points.push({location:'',city:p.citycode,label});
  }
  return matches.length===1?matches:points;
}

// Never geocode the centre of a street as a pickup. Use one city-limited
// keyword search for named places and return only suggestions, even if unique.
// https://lbs.amap.com/api/webservice/guide/api-advanced/search
function nearbyQuery(address:string,other:string){
  const own=hotelCity(address);
  const airport=airportMatch(other);
  const city=hotelCity(other)??(airport?.airport&&own&&airportMatch(own)?.city===airport.city?own:undefined);
  if(!city||providerIds(city)?.zone)return;
  if(own&&own!==city)return;
  const local=address.replace(/^[\p{Script=Han}]{2,3}省/u,'');
  const part=local.startsWith(city)?local.slice(city.length).replace(/^市/,''):local;
  const m=part.match(/^(?:([\p{Script=Han}]{1,7}[区县]))?([\p{Script=Han}]{2,12})(街道|大道|大街|路|街|站|酒店|宾馆|广场|公园)$/u);
  if(!m||part.includes('市')||/^(?:地铁|火车|公交|汽车|机场|市区|附近|中心)$/.test(m[2]))return;
  return {city:city+'市',district:m[1],name:m[2],suffix:m[3]};
}
// The base POI response supplies cityname/adname but may omit citycode.
const publicPlace=landmark.omit({citycode:true});
const hubPlace=publicPlace.extend({address:z.string().max(500).optional().catch(undefined)});
async function searchHubs(config:Config,city:string,outer:AbortSignal):Promise<Hub[]>{
  // A single city-limited type search. Never include a trip address, pin,
  // itinerary or the other endpoint. Discard coordinates after validation.
  const signal=AbortSignal.any([outer,AbortSignal.timeout(3500)]);
  const raw=await load(config,'place/text',{types:'150200|150500',city,citylimit:'true',offset:'20',page:'1',extensions:'base'},signal);
  const result:Hub[]=[];
  for(const row of Array.isArray(raw.pois)?raw.pois.slice(0,20):[]){
    const p=hubPlace.safeParse(row).data;
    if(!p?.name||!amapCoordinates(p.location)||p.name.includes(config.key))continue;
    const hub=cityHub(city,p);
    if(hub)result.push(hub);
  }
  return result;
}
async function nearbyPlaces(config:Config,hint:NonNullable<ReturnType<typeof nearbyQuery>>,outer:AbortSignal):Promise<Point[]>{
  const {city,district,name,suffix}=hint;
  const signal=AbortSignal.any([outer,AbortSignal.timeout(3500)]);
  const raw=await load(config,'place/text',{keywords:city+(district??'')+name+suffix,
    city,citylimit:'true',offset:'12',page:'1',extensions:'base'},signal);
  const options=new Map<string,number>();
  for(const row of Array.isArray(raw.pois)?raw.pois.slice(0,12):[]){
    const p=publicPlace.safeParse(row).data;
    // County-level cities such as Yiwu are districts in the Amap response.
    if(!p?.name||!p.typecode||!amapCoordinates(p.location)||p.cityname!==city&&p.adname!==city||
      district&&p.adname!==district||!p.name.includes(name)||p.name.includes(config.key)||/[<>:/\\]|https?|[0-9]{7}/i.test(p.name))continue;
    const transit=/^150[1257]/.test(p.typecode);
    const hotel=/^10/.test(p.typecode);
    const lodging=suffix==='酒店'||suffix==='宾馆';
    if(lodging?!hotel:!transit&&!/^(?:11|13|14|060[17])/.test(p.typecode))continue;
    if(suffix!=='街道'&&!hotel&&!p.name.includes(name+suffix))continue;
    const prefix=city+(district??'');
    const label=p.name.startsWith(city)?p.name:prefix+p.name;
    if(label.length>100||label.endsWith('街道'))continue;
    options.set(label,transit?0:1);
  }
  return [...options].sort((a,b)=>a[1]-b[1]).slice(0,3).map(([label])=>({label,location:''}));
}

function endpointIssue(query:TransferQuery,endpoint:'from'|'to',points:Point[]=[]):TransferIssue{
  const candidates=query.provider?[...new Set(points.map(p=>p.label).filter((v):v is string=>!!v&&v.length<=100))].slice(0,3):[];
  const city=stopCity(query[endpoint]);
  if(city)return {query,endpoint,...(candidates.length&&{candidates}),reason:cityStopReason(city,endpoint,!!candidates.length)};
  if(candidates.length&&query[endpoint].trim().endsWith('街道'))
    return {query,endpoint,candidates,reason:(endpoint==='from'?'起点':'终点')+'只定位到街道。请从同城候选地点选择实际上下车点，或补充门牌后重查。'};
  const reason=(endpoint==='from'?'起点':'终点')+(points.length>1?'有多个匹配地点':'定位不够精确')+'，请补全门牌、站名、酒店分店或航站楼。';
  return {query,endpoint,reason,...(candidates.length&&{candidates})};
}
function addressFor(name:string){
  const normalized=name.normalize('NFKC').trim();
  const match=airportMatch(normalized);
  const bare=/^[a-z]{3}(?:\s*T\d+(?:航站楼)?)?$/i.test(normalized);
  // Do not geocode an unknown airport code or drop a conflicting IATA hint.
  if(!match&&(bare||/机场/.test(normalized)&&/\([a-z]{3}\)/i.test(normalized)))return '';
  if(match&&match.zone!=='Asia/Shanghai'&&match.zone!=='Asia/Urumqi')throw new MapIssue('该境外或跨境接驳暂不支持地图估价，请在当地核实。');
  if(match&&!match.airport||stopCity(normalized))return '';
  if(/^(?:酒店|住所|家|市区|市中心|机场|火车站|地铁站)$|(?:市区|市中心|附近)酒店$|街道$/.test(normalized))return '';
  // A bare IATA code may geocode to an unrelated shop. Expand only exact airport
  // matches using the bundled names, keeping an explicit terminal if provided.
  if(match?.airport&&bare){
    const district=airportDistricts.get(match.airport);
    if(district)return district.name+normalized.slice(3).trim();
    const label=[airportData.sites,airportData.short].map(names=>Object.entries(names)
      .filter(([key,code])=>code===match.airport&&/^[\p{Script=Han}]+$/u.test(key))
      .sort(([a],[b])=>b.length-a.length)[0]?.[0]).find(Boolean);
    return label?label+'机场'+normalized.slice(3).trim():'';
  }
  return match?.airport?normalized.replace(/\([a-z]{3}\)/i,''):normalized;
}

const amapStrategies={'推荐':0,'少换乘':2,'少步行':3,'地铁优先':0,'不坐地铁':5,'时间优先':0,'费用优先':1};
const baiduStrategies={'推荐':0,'少换乘':1,'少步行':2,'地铁优先':5,'不坐地铁':3,'时间优先':4,'费用优先':0};
async function route(query:TransferQuery,provider:Provider,lookup:Lookup,directions:Directions,preview?:TaxiPreview):Promise<Outcome>{
  const issue=(reason:string)=>({query,reason});
  // Clients from before the provider selector only obtained consent for Amap.
  if((query.provider??'高德')!==provider)return issue('地图来源已变更，请重新确认本次接驳查询。');
  const pins=query.provider==='高德';
  const invalid=pinProblem(query.from,pins)??pinProblem(query.to,pins);
  if(invalid)return issue(invalid);
  const from=addressFor(query.from),to=addressFor(query.to);
  if(query.provider==='高德'&&(!from||!to)){
    const endpoint=!from?'from':'to',other=!from?to:from;
    const address=query[endpoint].normalize('NFKC').trim();
    if(other&&(address.endsWith('街道')||stopCity(address)))return endpointIssue(query,endpoint,await lookup(address,other,true));
  }
  if(!from||provider==='百度'&&Buffer.byteLength(from)>128)return endpointIssue(query,'from');
  if(!to||provider==='百度'&&Buffer.byteLength(to)>128)return endpointIssue(query,'to');
  // A failed endpoint must not leave a queued lookup running after return.
  const points=await Promise.allSettled([lookup(from,to,!!query.provider,query.mode==='地铁',query.fromHotel),
    lookup(to,from,!!query.provider,query.mode==='地铁',query.toHotel)]);
  const [start,end]=points.map(point=>{
    if(point.status==='rejected')throw point.reason;
    return point.value;
  });
  if(start.length!==1||!start[0].location)return endpointIssue(query,'from',start);
  if(end.length!==1||!end[0].location)return endpointIssue(query,'to',end);
  const a=start[0],b=end[0],amap=provider==='高德';
  if(a.location===b.location)return issue('起终点定位重合，请核对具体地址。');
  if(a.city&&b.city&&a.city!==b.city){
    // Some airports serve a neighbouring city. Allow these explicit transfer requests
    // but keep intercity journeys and legacy requests out of local comparison.
    if(!query.provider||from.includes('机场')===to.includes('机场'))return issue('两端定位不在同一城市，请核对地点或改用城际交通。');
  }
  const pair={origin:a.location,destination:b.location};
  const strategy=query.strategy??'推荐';
  const publicTransit=()=>amap?directions('direction/transit/integrated',{
    ...pair,city:a.city!,...(a.city!==b.city&&{cityd:b.city!}),date:query.date,time:query.time,strategy:String(amapStrategies[strategy]),
    ...((query.time>='22:00'||query.time<'06:00')&&{nightflag:'1'}),
  }):directions('direction/v2/transit',{
    ...pair,coord_type:'bd09ll',departure_date:query.date,departure_time:query.time,tactics_incity:String(baiduStrategies[strategy]),
  });
  if(query.taxi){
    const drive=amap?await directions('direction/driving',{...pair,extensions:'all'})
      :await directions('direction/v2/driving',{...pair,coord_type:'bd09ll'});
    const estimate=taxiRouteResult(query,provider,drive);
    if(!estimate)return issue('未查到可核实的驾车用时与估价。');
    if(!query.provider)return estimate;
    const finish=(t:TransferResult)=>preview&&!isMapPin(from)&&!isMapPin(to)?preview(t,a,b,from,to):t;
    if(estimate.fare!==null)return finish(estimate);
    // Same provider and endpoints only. Keep the known drive time if its
    // optional fare supplement is unavailable, including on partial timeout.
    try{
      const alternative=taxiRouteResult(query,provider,drive,await publicTransit());
      if(alternative&&alternative.fare!==null)return finish(alternative);
    }
    catch(error){
      if(error instanceof MapIssue&&error.status==='unavailable')return finish(estimate);
      const extra=error instanceof MapIssue?error.message:'补查出租车价格未完成。';
      return {...estimate,detail:estimate.detail+extra};
    }
    return finish(estimate);
  }
  return transitRouteResult(query,provider,await publicTransit())??issue('未找到能核实时间、方式和步行换乘要求的公交路线，请核对首末班或调整偏好。');
}

function requestScope(config:Config,signal:AbortSignal,notes?:TransferIssue[],compareDidi=false){
  const locations=new Map<string,Promise<Point[]>>();
  const hubs=new Map<string,Promise<Hub[]>>();
  const places=new Map<string,Promise<Point[]>>();
  const paths=new Map<string,Promise<unknown>>();
  // Never retain private locations beyond one provider and one request.
  function geocode(address:string){
    if(!locations.has(address))locations.set(address,locate(config,address,signal));
    return locations.get(address)!;
  }
  const suggestions=(address:string,other:string)=>{
    const hint=nearbyQuery(address,other);
    if(!hint)return [];
    const key=JSON.stringify(hint);
    if(!places.has(key))places.set(key,nearbyPlaces(config,hint,signal));
    return places.get(key)!;
  };
  const lookup:Lookup=async(address,other,explicit,metro,street)=>{
    if(stopCity(address)){
      const hint=explicit&&config.provider==='高德'&&cityHubQuery(address,other);
      if(!hint)return [];
      if(!hubs.has(hint.city))hubs.set(hint.city,searchHubs(config,hint.city,signal));
      return hubLabels(await hubs.get(hint.city)!,hint).map(label=>({label,location:''}));
    }
    if(address.endsWith('街道'))return explicit&&config.provider==='高德'?suggestions(address,other):[];
    if(explicit&&config.provider==='高德'&&!isMapPin(address)){
      // A verified county-level city can scope a named lodging search too.
      // Require the entire hotel name and branch, never a fuzzy street match.
      const site=airportDistrict(address);
      const area=site??airportDistrict(other);
      if(street){
        const city=hotelCity(address);
        if(site||!city||!providerIds(city)?.tongcheng||!hotelStreet.safeParse(street).success)return [];
        const district=area?.city===city+'市'?area:undefined;
        const key=JSON.stringify(['hotel',district?.adcode,city,address,street]);
        if(!places.has(key))places.set(key,landmarks(config,address,district?.citycode,signal,false,district,street));
        return places.get(key)!;
      }
      if(area&&(site||hotelCity(address)===area.city.slice(0,-1)&&
        (hotelBranch(address)||/(?:酒店|宾馆)$/u.test(address)))){
        const name=site?.name??address;
        const key=JSON.stringify([area.adcode,name]);
        if(!places.has(key))places.set(key,landmarks(config,name,area.citycode,signal,false,area));
        return places.get(key)!;
      }
    }
    const points=await geocode(address);
    if(!explicit||config.provider!=='高德'||isMapPin(address))return points;
    const propertyCity=branchCity(address);
    if(propertyCity){
      const local=points.filter(p=>inCity(p.cityName,propertyCity));
      if(!needsLandmark(address,local))return local;
      const key=JSON.stringify(['hotel',propertyCity,address]);
      if(!places.has(key))places.set(key,landmarks(config,address,undefined,signal));
      return places.get(key)!;
    }
    // Keep exact terminal, campus-gate and hotel-branch fallback checks below.
    const airport=address.endsWith('机场')&&airportMatch(address)?.airport;
    const attraction=/(?:博物馆|博物院|喷泉|景区|名胜区|公园|乐园|海滩)$/u.test(address)||
      /^.+市.+[区县].{2,}$/u.test(address);
    const hotel=/(?:酒店|宾馆)$/u.test(address)&&!!hotelCity(address);
    const named=attraction||hotel;
    if(!airport&&!named&&(!points.length&&!needsLandmark(address,points)||
      points.every(p=>!p.location)&&/(?:酒店|宾馆|广场|公园)$/.test(address)))return suggestions(address,other);
    // An airport can lie outside the municipality it serves. For a coarse
    // city result, try the other exact name only if it resolves to the same
    // airport code. A terminal-specific request must never be broadened.
    const impreciseSite=airport&&(points.length!==1||!points[0].location||points[0].level==='公交地铁站点'||
      !!points[0].label&&!normalizedName(points[0].label).endsWith(normalizedName(address)));
    if(impreciseSite){
      const originals=points.filter(p=>p.location&&p.level==='兴趣点'&&p.label&&normalizedName(p.label).endsWith(normalizedName(address)));
      if(originals.length)return originals;
      const alias=address.endsWith('国际机场')?address.replace(/国际机场$/,'机场'):address.replace(/机场$/,'国际机场');
      if(airport&&airportMatch(alias)?.airport===airport){
        const matches=(await geocode(alias)).filter(p=>p.location&&p.level==='兴趣点'&&p.label&&
          normalizedName(p.label).endsWith(normalizedName(alias)));
        if(matches.length)return matches;
      }
      // Never promote a municipality centroid to an airport pickup.
      if(points.length&&points.every(p=>!p.location)&&!needsLandmark(address,points))return points;
    }
    const city=addressCity(address,points);
    const hint=city??addressCity(other,await geocode(other));
    // The other endpoint can narrow ambiguous suggestions, never move an
    // explicitly located endpoint to a different city.
    const local=hint?points.filter(p=>p.city===hint):[];
    const candidates=local.length?local:points;
    const narrowed=local.length>0&&local.length<points.length;
    const exactLocal=narrowed&&local.length===1&&local[0].level==='兴趣点'&&local[0].label?.endsWith(address);
    const verifyName=named&&(candidates.length!==1||!candidates[0].location);
    if(!impreciseSite&&!verifyName&&!needsLandmark(address,candidates)&&(!narrowed||exactLocal))return candidates;
    const sameCity=named&&!points.length&&!!hotelCity(address)&&hotelCity(address)===hotelCity(other);
    const scope=city??(local.length||sameCity?hint:undefined);
    if(named&&!scope&&!points.length)return suggestions(address,other);
    if(points.length>1&&!scope)return candidates;
    const key=JSON.stringify([scope,address,metro]);
    if(!places.has(key))places.set(key,landmarks(config,address,scope,signal,metro));
    const results=await places.get(key)!;
    return results.length?results:candidates.map(p=>({...p,location:''}));
  };
  const directions:Directions=(path,params)=>{
    const key=JSON.stringify([path,params]);
    if(!paths.has(key))paths.set(key,load(config,path,params,signal)
      .then(raw=>config.provider==='高德'?raw.route:raw.result)
      .catch(error=>{throw failure(error,signal);}));
    return paths.get(key)!;
  };
  // Only an explicit Amap itinerary lookup may send a taxi preview. Ordinary
  // map connection checks, Baidu and old clients never initiate an MCP call.
  const taxi=notes&&config.provider==='高德'&&amapTaxiSearch(config.key,signal,async deadline=>{
    await amapSlot('get_taxi_service',deadline);
    if(config.blocked)throw config.blocked;
  });
  const key=notes&&compareDidi&&travelSetting('CLOUSTRA_DIDI_MCP_KEY');
  const quotes=new Map<string,ReturnType<typeof didiEstimate>>();
  let paused=false;
  return (query:TransferQuery)=>route(query,config.provider,lookup,directions,taxi||key?async(estimate,a,b,from,to)=>{
    const city=(v?:string)=>v&&/^[\p{Script=Han}]{2,20}(?:市|自治州|地区|盟)$/u.test(v)?v:undefined;
    const start=city(a.cityName??a.city),end=city(b.cityName??b.city);
    if(!start||!end||config.blocked||signal.aborted)return estimate;
    let preview:string|undefined,fare=estimate.fare;
    if(fare===null&&taxi){
      const offer=await taxi({from:{name:from,location:a.location,city:start},to:{name:to,location:b.location,city:end},
        departure:query.date+' '+query.time});
      if(offer.endpoint)notes?.push({query,reason:offer.message,endpoint:offer.endpoint,candidates:offer.candidates});
      fare=offer.fare??null;
      preview=offer.message;
    }
    // A separate opt-in is mandatory. DiDi resolves its own places, receives
    // no other provider's coordinates, and quotes current rides only.
    let comparison='';
    if(key&&!paused&&!signal.aborted){
      const id=JSON.stringify([start,from,end,to]);
      if(!quotes.has(id))quotes.set(id,didiEstimate(key,{city:start,name:from},{city:end,name:to},signal));
      const result=await quotes.get(id)!;
      if(result.status==='limited'||result.status==='denied')paused=true;
      const fill=fare===null&&result.fare!==undefined;
      comparison=result.message+(result.fare===undefined?'':fill?'地图缺价，采用滴滴估价。':'仅供对比，未另计。');
      if(fill)fare=result.fare!;
    }
    if(estimate.fare!==null)return {...estimate,detail:estimate.detail+comparison};
    if(fare===null)return {...estimate,detail:estimate.detail+(preview??'')+comparison};
    const distance=estimate.distanceMeters?'约 '+(estimate.distanceMeters/1000).toFixed(1)+' 公里，':'';
    const toll=taxiTollDetail(estimate.toll);
    return {...estimate,checkedAt:new Date().toISOString(),fare,
      detail:(preview??'')+comparison+config.provider+'驾车参考 · '+distance+'按查询时路况估时，未计候车。'+toll};
  }:undefined);
}

export async function lookupTransfers(queries:TransferQuery[],signal:AbortSignal,today?:string,compareDidi=false){
  const config=configuration();
  const notes:TransferIssue[]=[];
  const search=config&&requestScope(config,signal,notes,compareDidi);
  const outcomes:Outcome[]=[];
  let next=0;
  async function worker(){
    while(next<queries.length){
      const index=next++,query=queries[index];
      const fail=(reason:string)=>({query,reason});
      if(today&&query.date<today){outcomes[index]=fail('接驳日期已过，请改期后再查。');continue;}
      if(!search){outcomes[index]=fail('主机未配置可用的地图来源，请先配置并指定一个来源。');continue;}
      try{
        signal.throwIfAborted();
        outcomes[index]=await search(query);
      }catch(error){
        const issue=failure(error,signal);
        outcomes[index]={...fail(issue.message),...((issue.status==='limited'||issue.status==='denied')&&{blocked:true})};
      }
    }
  }
  await Promise.all([worker(),worker()]);
  const transfers=outcomes.filter(r=>'minutes' in r),issues=[...outcomes.filter(r=>'reason' in r),...notes];
  return {transfers,...(issues.length&&{transferIssues:issues})};
}

export async function transit(query:TransferQuery,signal:AbortSignal):Promise<TransferResult|undefined>{
  return (await lookupTransfers([query],signal)).transfers[0];
}

/** Exercise geocoding, driving and public transit with the supplied provider
 * only. No itinerary, response payload, URL or key is included in diagnostics. */
export async function testMapConnection(provider:Provider,key:string,signal:AbortSignal):Promise<Check>{
  if(!key.trim())return {status:'denied',message:'请先配置地图服务端密钥。'};
  const search=requestScope({provider,key:key.trim()},signal);
  const sample:TransferQuery={provider,from:'北京南站',to:'北京西站',time:'10:00',
    date:localStamp(Math.floor(Date.now()/60000)+1440,'Asia/Shanghai').slice(0,10)};
  async function check(taxi:boolean):Promise<Check>{
    const name=taxi?'打车':'公交';
    try{
      const result=await search({...sample,taxi});
      if('reason' in result)return {status:'unavailable',message:name+'查询未完成，'+result.reason};
      const duration=name+'约 '+result.minutes+' 分钟';
      if(result.fare===null)return {status:'partial',message:duration+'，未返回可核实的价格。'};
      const price=taxi?'单车估价':'每人票价';
      return {status:'ok',message:duration+'，'+price+' ¥'+result.fare+'。'};
    }catch(error){
      const {status,message}=failure(error,signal);
      return {status,message:name+'查询未完成，'+message};
    }
  }
  const parts=await Promise.all([check(true),check(false)]);
  const message=parts.map(p=>p.message).join('');
  if(parts.every(p=>p.status==='ok'))return {status:'ok',message:'北京南站至北京西站，'+message};
  const usable=parts.some(p=>p.status==='ok'||p.status==='partial');
  const problem=parts.find(p=>p.status==='denied'||p.status==='limited')??parts.find(p=>p.status==='timeout')??parts[0];
  return {status:usable?'partial':problem.status,message};
}
