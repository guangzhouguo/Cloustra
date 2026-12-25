import airportData from '../../shared/trip-airport-data.json';
import {airportMatch} from '../../shared/trip-airports';
import {hotelCity,providerIds} from '../../shared/trip-hotel-cities';
import {nightsBetween} from '../../shared/trip-hotels';
import {ticketMode,type TripPlan} from '../../shared/trip-plan';

// Resolve airport aliases to a public city label. Prefer the local directory's
// spelling (e.g. 首尔 over 汉城), then a Chinese label over a Latin one.
const labels=new Map<string,string>();
const rank=(city:string)=>providerIds(city)?3:/^\p{Script=Han}+$/u.test(city)?2:1;
for(const [city,code] of Object.entries(airportData.cities)){
  if(!/^[\p{Script=Han}A-Z]{2,22}$/u.test(city))continue;
  const previous=labels.get(code);
  if(!previous||rank(city)>rank(previous))labels.set(code,city);
}

const interchange=new Map([
  ['汉口','武汉'],['武昌','武汉'],['福田','深圳'],['西九龙','香港'],['香港西九龙','香港'],
  ['北京朝阳','北京'],['北京丰台','北京'],['广州白云','广州'],['上海虹桥','上海'],
]);
function cityOf(place:string){
  const text=place.normalize('NFKC').trim();
  const port=airportMatch(text);
  if(port)return labels.get(port.city)??hotelCity(text);
  if(text.endsWith('站')){
    const station=text.replace(/(?:高铁|火车)?站$/u,'');
    const city=interchange.get(station)??(providerIds(station)?station:station.replace(/[东南西北]$/u,''));
    if(providerIds(city))return city;
  }
  // hotelCity only returns directory keys. No fallback to the address, the
  // name of a particular property, ticket metadata or the user's request.
  return hotelCity(text);
}

export function guideTopics(plan:TripPlan):string[]{
  const {legs}=plan;
  const stops=[cityOf(plan.origin),...legs.map(l=>l.mode==='住宿'&&l.lodging?cityOf(l.lodging.city):cityOf(l.to))];
  const route=stops.filter((s):s is string=>!!s).filter((city,i,list)=>city!==list[i-1]);
  const firstTicket=legs.findIndex(l=>ticketMode(l.mode));
  const origin=stops[0]??(firstTicket>=0?stops[firstTicket]:route[0]);
  const returning=route.length>2&&origin===route.at(-1);
  const stays=new Map<string,number>();
  for(const [i,l] of legs.entries()){
    if(l.mode!=='住宿')continue;
    const city=stops[i+1]??stops[i];
    if(!city||city===origin&&route.length>1)continue;
    const nights=l.lodging?nightsBetween(l.lodging.checkIn,l.lodging.checkOut):l.stay/1440;
    stays.set(city,(stays.get(city)??0)+Math.max(1,nights));
  }
  const longest=[...stays].sort((a,b)=>b[1]-a[1])[0]?.[0];
  const city=longest??(returning?route[Math.floor(route.length/2)]:route.at(-1));
  if(!city||city===origin&&firstTicket>=0&&route.length===1)return [];

  const topics=new Set<string>();
  const modes=new Set(legs.map(l=>l.mode));
  const air=modes.has('飞机');
  const rail=modes.has('高铁')?'高铁':modes.has('火车')?'火车':'';
  if(origin&&city!==origin){
    const mode=air?'交通':rail||(modes.has('自驾')?'自驾':'交通');
    topics.add(origin+' 到 '+city+' '+mode+'攻略');
  }
  topics.add(city+' 旅游路线');
  if(stays.has(city))topics.add(city+' 住宿攻略');
  for(let i=1;i<legs.length;i++){
    const hub=stops[i];
    const prev=ticketMode(legs[i-1].mode),next=ticketMode(legs[i].mode);
    if(!hub||hub===origin||hub===city||!prev||!next)continue;
    const topic=prev==='飞机'&&next==='飞机'?'机场转机':prev==='飞机'||next==='飞机'?'空铁换乘':'火车站换乘';
    topics.add(hub+' '+topic);
  }
  const zone=providerIds(city)?.zone??airportMatch(city)?.zone;
  if(air&&zone&&zone!=='Asia/Shanghai'&&origin&&airportMatch(origin)?.zone==='Asia/Shanghai')topics.add(city+' 入境交通');
  if(air||modes.has('机场巴士')||[plan.origin,...legs.map(l=>l.to)].some(s=>airportMatch(s)?.airport))
    topics.add(city+' 机场交通');
  if(rail)topics.add(city+' 火车站接驳');
  topics.add(city+' 市内交通');
  if(modes.has('地铁')||modes.has('公交'))topics.add(city+' 公共交通攻略');
  if(modes.has('打车'))topics.add(city+' 打车攻略');
  topics.add(city+' 景点攻略');
  return [...topics].filter(visibleKeyword).slice(0,6);
}

function visibleKeyword(word:string){
  const privateInfo=/订单|票号|证件|身份证|护照|电话|手机号|住址|门牌|收件人|联系人|卡号|账号|帐号|密码|验证码|微信号|passport|password|phone/iu;
  return word.length<=48&&/^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}a-zA-Z0-9 ·&-]+$/u.test(word)
    &&/\p{L}/u.test(word)&&(word.match(/\d/g)?.length??0)<4
    &&!privateInfo.test(word)&&!/(?:\d+月\d+[日号]|\d+号楼|[零〇一二三四五六七八九幺]{6})/u.test(word);
}

// Produces links only. Opening a search is a separate user action.
export function guideSites(keyword:string):{name:string;url:string}[]{
  if(keyword.length>120||/[\p{C}\p{Zl}\p{Zp}]/u.test(keyword))return [];
  const word=keyword.normalize('NFKC').trim().replace(/ +/g,' ');
  if(!visibleKeyword(word))return [];
  const encoded=encodeURIComponent(word);
  return [
    {name:'小红书',url:'https://www.xiaohongshu.com/search_result?keyword='+encoded},
    {name:'抖音',url:'https://www.douyin.com/search/'+encoded},
    {name:'哔哩哔哩',url:'https://search.bilibili.com/all?keyword='+encoded},
    {name:'知乎',url:'https://www.zhihu.com/search?type=content&q='+encoded},
  ];
}
