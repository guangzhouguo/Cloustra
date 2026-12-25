import {parse,type DefaultTreeAdapterMap} from 'parse5';
import {z} from 'zod';
import {airportMatch,airportTerminal} from '../../shared/trip-airports.js';
import {fareVariantKey} from '../../shared/trip-charges.js';
import {serviceKey,type TravelQuery,type ServiceOffer} from '../../shared/trip-services.js';
import {publicPage} from './public-page.js';
import {fareTerms} from './fare-terms.js';

type Port={city:string;airport?:string};
const names=new Map<string,Port>(),codes=new Map<string,Port>(),cities=new Map<string,string>();
// A city query intentionally includes both airports. A literal IATA airport code does not.
const airports=`
北京:首都:PEK:BJS 北京:大兴:PKX:BJS 上海:虹桥:SHA 上海:浦东:PVG:SHA 成都:双流:CTU 成都:天府:TFU:CTU
广州:白云:CAN 深圳:宝安:SZX 重庆:江北:CKG 南京:禄口:NKG 杭州:萧山:HGH 西安:咸阳:XIY 武汉:天河:WUH
天津:滨海:TSN 长沙:黄花:CSX 厦门:高崎:XMN 昆明:长水:KMG 海口:美兰:HAK 三亚:凤凰:SYX 福州:长乐:FOC
郑州:新郑:CGO 青岛:胶东:TAO 济南:遥墙:TNA 宁波:栎社:NGB 合肥:新桥:HFE 南昌:昌北:KHN 大连:周水子:DLC
沈阳:桃仙:SHE 哈尔滨:太平:HRB 长春:龙嘉:CGQ 贵阳:龙洞堡:KWE 桂林:两江:KWL 南宁:吴圩:NNG 丽江:三义:LJG
珠海:金湾:ZUH 惠州:平潭:HUZ 揭阳:潮汕:SWA 温州:龙湾:WNZ 泉州:晋江:JJN 无锡:硕放:WUX 常州:奔牛:CZX
南通:兴东:NTG 扬州:泰州:YTY 徐州:观音:XUZ 石家庄:正定:SJW 太原:武宿:TYN 呼和浩特:白塔:HET
烟台:蓬莱:YNT 威海:大水泊:WEH 兰州:中川:LHW 乌鲁木齐:天山:URC 西宁:曹家堡:XNN 银川:河东:INC
拉萨:贡嘎:LXA 大理:荒草坝:DLU 西双版纳:嘎洒:JHG 张家界:荷花:DYG 九寨沟:九寨黄龙:JZH 绵阳:南郊:MIG
喀什:徕宁:KHG 武夷山:武夷山:WUS 义乌:义乌:YIW 佳木斯:东郊:JMU 宜宾:五粮液:YBP 遵义:新舟:ZYI
洛阳:北郊:LYA 宜昌:三峡:YIH 北海:福成:BHY 柳州:白莲:LZH 黄山:屯溪:TXN 景德镇:罗家:JDZ 敦煌:莫高:DNH`;
for(const row of airports.trim().split(/\s+/)){
  const [cityName,airportName,airport,city=airport]=row.split(':');
  const port={city,airport};
  cities.set(city,cityName);
  codes.set(airport,port);
  names.set(cityName,{city});
  if(cityName!==airportName)names.set(cityName+airportName,port);
  names.set(airportName+'机场',port);
}
names.set('BJS',{city:'BJS'});
names.set('金华',{city:'YIW'});
names.set('金华义乌',codes.get('YIW')!);
function portLabel(name:string){
  const key=name.normalize('NFKC').replace(/\s+/g,'').toUpperCase().replace(/市/,'').replace(/国际机场/,'机场');
  const code=key.match(/\(([A-Z]{3})\)/)?.[1];
  const place=key.replace(/\([A-Z]{3}\)/,'');
  const suffix=place.match(/(?:T(\d[A-Z]?)|(\d)号)(?:航站楼)?$/);
  return {code,label:suffix?place.slice(0,suffix.index):place,terminal:suffix?.[1]??suffix?.[2]};
}
export function airPort(name:string):Port|undefined{
  const {code,label,terminal}=portLabel(name);
  const match=codes.get(label)??names.get(label)??names.get(label.replace(/机场$/,''))
    ??(terminal||['天府','双流','首都','大兴','虹桥','浦东','禄口','江北','贡嘎','萧山'].includes(label)?names.get(label+'机场'):undefined);
  if(!match){
    const known=airportMatch(name);
    // The local table adds site-specific aliases only. Use the same mainland
    // airport inventory as the planner, still excluding ambiguous terminals.
    if(!known||known.zone!=='Asia/Shanghai')return;
    return known.airport?{city:known.city,airport:known.airport}:{city:known.city};
  }
  // A terminal number alone cannot distinguish airports in a multi-airport city.
  if(terminal&&match&&!match.airport&&!code){
    const options=[...codes.values()].filter(port=>port.city===match.city);
    return options.length===1?options[0]:undefined;
  }
  if(!match||!code)return match;
  const specific=codes.get(code);
  return specific&&match.city===specific.city&&(!match.airport||match.airport===specific.airport)?specific:undefined;
}

type Node=DefaultTreeAdapterMap['node'];
type Element=DefaultTreeAdapterMap['element'];
const attr=(e:Element,key:string)=>e.attrs.find(a=>a.name===key)?.value??'';
function* walk(root:Node):Generator<Node>{
  const stack=[root];
  while(stack.length){
    const node=stack.pop()!;
    if('tagName' in node&&(['script','style','template','noscript'].includes(node.tagName)||node.attrs.some(a=>a.name==='hidden')))continue;
    yield node;
    if('childNodes' in node)for(let i=node.childNodes.length-1;i>=0;i--)stack.push(node.childNodes[i]);
  }
}
function parts(node:Node,cls:string){
  const found:Element[]=[];
  for(const n of walk(node))if('tagName' in n&&attr(n,'class').split(/\s+/).includes(cls))found.push(n);
  return found;
}
function text(node:Node){
  const values:string[]=[];
  for(const item of walk(node))if(item.nodeName==='#text'&&'value' in item)values.push(item.value);
  return values.join(' ').replace(/\s+/g,' ').trim();
}
const field=(node:Node,cls:string)=>parts(node,cls).map(text)[0]??'';
const time=/^(?:[01]\d|2[0-3]):[0-5]\d$/;
const minutes=(clock:string)=>Number(clock.slice(0,2))*60+Number(clock.slice(3));
// Tongcheng uses SIA for Xi'an searches and dcc/acc, but XIY for the
// actual airport. Keep that translation local to this site's city fields.
const searchCity=(city:string)=>city==='XIY'?'SIA':city;
const localCity=(city:string)=>city==='SIA'?'XIY':city;
function matches(requested:Port,city:string,airport:string){
  if(!/^[A-Z]{3}$/.test(airport)||requested.city!==localCity(city)||requested.airport&&requested.airport!==airport)return false;
  const actual=airportMatch(airport);
  return actual?.airport===airport&&actual.city===requested.city&&actual.zone==='Asia/Shanghai';
}

function cityLabel(code:string,name:string){
  return cities.get(localCity(code))===name||/^[\p{Script=Han}]{2,12}$/u.test(name)&&airportMatch(name)?.city===localCity(code)||
    code==='YIW'&&['金华','金华市'].includes(name)||code==='KHG'&&name==='喀什地区'||
    code==='AAT'&&name==='阿勒泰地区'||code==='JHG'&&name==='西双版纳傣族自治州';
}
// Some short card labels (e.g. 雪都) have no stand-alone entry in the
// planner. Use the verified airport code in that case, never the city code.
function cardAirport(value:string,requested:string,code:string){
  const terminal=airportTerminal(value),expected=airportTerminal(requested);
  const {label,code:hint}=portLabel(value);
  if(hint&&hint!==code||expected&&terminal&&terminal!==expected)return;
  const shown=airportMatch(value)??airportMatch(label+'机场');
  if(shown&&!shown.codes.includes(code))return;
  if(shown?.codes.length===1)return value;
  if(!/^[\p{Script=Han}]{2,12}$/u.test(label))return;
  const alias=airPort(label+'机场');
  if(alias?.airport&&alias.airport!==code)return;
  return code+(terminal?' '+terminal:'');
}
function bookingLink(link:URL,param:(key:string)=>string,people:number,fallback:string){
  if(link.pathname!=='/ft/touch/book15'||param('tt')!=='1'||param('pt')!=='0'||param('cabin')!=='0'||param('dct')!=='1'
    ||!cityLabel(param('dcc'),param('dcn'))||!cityLabel(param('acc'),param('acn')))return fallback;
  // The public cards show a one-adult price. Only the original site's search
  // party changes. Never forward referral IDs, tracking or unknown parameters.
  const result=new URL(link.pathname,link.origin);
  for(const key of ['tt','dcn','acn','dcc','acc','dac','aac','dd','depDateTime','fn','pt','dct','an','cn','baby','cabin'])
    result.searchParams.set(key,key==='an'?String(people):param(key));
  return result.href;
}

// Only public flight cards carry the actual airport pair, day and cabin. Calendar
// prices cover the whole city and can refer to another date, airport or fare.
function offer(card:Element,start:Port,end:Port,query:TravelQuery,search:string):ServiceOffer|undefined{
  const {date,people}=query;
  const link=URL.parse(attr(card,'href'));
  if(!link||link.origin!=='https://m.ly.com'||link.username||link.password)return;
  const param=(name:string)=>{
    const values=link.searchParams.getAll(name);
    return values.length===1?values[0]:'';
  };
  if(param('dd')!==date||!matches(start,param('dcc'),param('dac'))||!matches(end,param('acc'),param('aac')))return;
  if(param('an')!=='1'||param('cn')!=='0'||param('baby')!=='0')return;
  const number=param('fn'),label=field(card,'airline-tag');
  if(!/^[A-Z\d]{2}\d{3,4}$/.test(number)||!label.endsWith(' '+number))return;
  const operator=label.slice(0,-number.length).trim(),summary=text(card);
  if(!operator||operator.length>40||/共享|代码共用|售罄|已售完/.test(summary))return;
  const columns=parts(card,'flight-time-col');
  if(columns.length!==2)return;
  const names=columns.map(col=>field(col,'airport'));
  if(names.some(name=>!name||name.length>40))return;
  const from=cardAirport(names[0],query.from,param('dac')),to=cardAirport(names[1],query.to,param('aac'));
  const [depart,arrive]=columns.map(col=>field(col,'time'));
  if(!from||!to||!time.test(depart)||!time.test(arrive)||param('depDateTime')!==date+' '+depart)return;
  // All supported domestic endpoints use the same civil clock. Cross-check
  // overnight arithmetic with the displayed duration before accepting the row.
  const duration=/^(?:(\d{1,2})h)?(?:(\d{1,2})m)?$/.exec(field(card,'duration'));
  const days=arrive<depart?1:0;
  if(!duration||arrive===depart||minutes(arrive)+days*1440-minutes(depart)!==Number(duration[1]||0)*60+Number(duration[2]||0))return;
  const cabin=parts(card,'cabin-row').find(row=>field(row,'cabin-name')==='经济舱');
  if(!cabin||/超级经济舱|会员专享|仅限|新客|学生专享/.test(text(cabin)))return;
  const priceText=field(cabin,'price');
  if(!/^[¥￥]\s*[1-9]\d{0,5}(?:\.\d{1,2})?$/.test(priceText))return;
  const price=Number(priceText.slice(1));
  const via=summary.match(/经停|中转|转机/)?.[0];
  const policy=(people>1?'单人票价，同行余票待核。':'')+(field(cabin,'cabin-save')?'优惠条件及退改待核实':'退改待核实');
  const url=bookingLink(link,param,people,search);
  return {source:'同程旅行',url,date,number,operator,from,to,depart,arrive,days,price,seat:'经济舱',policy,
    ...fareTerms(cabin.childNodes.map(text),false,!!via),...via&&{via}};
}

export function airSearchLink(query:TravelQuery):string|undefined{
  const start=airPort(query.from),end=airPort(query.to);
  if(query.mode!=='飞机'||!start||!end||start.city===end.city||!z.iso.date().safeParse(query.date).success)return;
  return 'https://m.ly.com/travel/flight/'+searchCity(start.city)+'-'+searchCity(end.city)+'?date='+query.date;
}

export async function tongcheng(query:TravelQuery,signal:AbortSignal):Promise<ServiceOffer[]>{
  const start=airPort(query.from),end=airPort(query.to),url=airSearchLink(query);
  if(!url||!start||!end)return [];
  const html=await publicPage(url,signal);
  signal.throwIfAborted();
  const results=new Map<string,ServiceOffer>();
  for(const card of parts(parse(html),'flight-card')){
    if(card.tagName!=='a')continue;
    const row=offer(card,start,end,query,url);
    if(!row)continue;
    const key=serviceKey(row)+fareVariantKey(row);
    if(row.price!<(results.get(key)?.price??Infinity))results.set(key,row);
  }
  return [...results.values()];
}
