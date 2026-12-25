import type {Browser,Page} from 'playwright-core';
import {setTimeout as delay} from 'node:timers/promises';
import {fareVariantKey} from '../../shared/trip-charges.js';
import {airportMatch,localMinute,localStamp} from '../../shared/trip-airports.js';
import {serviceKey,serviceMinutes,travelQuery,type ServiceOffer,type TravelQuery} from '../../shared/trip-services.js';
import {browserUpstreamFromEnv} from '../browser/upstream.js';
import {flightPort} from './flight-search.js';
import {fareTerms} from './fare-terms.js';

const messages={
  launch:'Google Flights 需要主机上可正常启动的 Chrome 浏览器，未使用个人浏览器数据。',
  offline:'主机无法连接 Google Flights，请检查网络或在原站查询。',
  limited:'Google Flights 暂时限制访问或需要验证，已暂停自动查询，请在原站查看。',
  slow:'Google Flights 查询超时，可稍后重查。',
  busy:'Google Flights 正在查询其他航线，请稍后重查。',
  format:'Google Flights 未能确认单程条件和含税价格，请在原站查看。',
};
export class GoogleFlightPageError extends Error{
  constructor(public readonly reason:keyof typeof messages){super(messages[reason]);}
}
const mainland=(zone:string)=>zone==='Asia/Shanghai'||zone==='Asia/Urumqi';
function route(q:TravelQuery){
  if(q.mode!=='飞机'||!travelQuery.safeParse(q).success)return;
  const a=flightPort(q.from),b=flightPort(q.to);
  if(!a||!b||a.city===b.city||mainland(a.zone)&&mainland(b.zone))return;
  const from=a.airport??a.city,to=b.airport??b.city;
  const query='One way nonstop flights from '+from+' to '+to+' on '+q.date;
  return {a,b,url:'https://www.google.com/travel/flights?'+new URLSearchParams({q:query,curr:'CNY',hl:'en'})};
}
export function supportsGooglePage(q:TravelQuery){
  return (!process.env.VITEST||process.env.CLOUSTRA_GOOGLE_FLIGHTS_LIVE==='1')&&!!route(q);
}

const calendar=new Intl.DateTimeFormat('en-US',{weekday:'long',month:'long',day:'numeric',timeZone:'UTC'});
function clock(value:string){
  const t=/^(1[0-2]|[1-9]):([0-5]\d) ([AP]M)$/.exec(value);
  if(t)return String(Number(t[1])%12+(t[3]==='PM'?12:0)).padStart(2,'0')+':'+t[2];
}
type Details={label:string;tokens:string[]};
const summary=/^From ([1-9]\d{0,6}|[1-9]\d{0,2}(?:,\d{3}){1,2}) Chinese yuan\. Nonstop flight with (.{1,80}?)\. Leaves (.{1,160}?) at (\d\d?:\d\d [AP]M) on (\w+, \w+ \d\d?) and arrives at (.{1,160}?) at (\d\d?:\d\d [AP]M) on (\w+, \w+ \d\d?)\. Total duration ((?:(\d\d?) hr)?(?: ?(\d\d?) min)?)\./;
const spacing=(text:string)=>text.replace(/[\u00a0\u202f]/gu,' ');
const denied=/unusual traffic|not a robot|automated queries|verify (?:that )?you|before you continue to Google|captcha/i;

// A fare must agree with the expanded, visible details in the same card. Never
// infer a flight number or use a calendar minimum, mixed cabin, or a return fare.
export function readGoogleFares(q:TravelQuery,body:string,cards:Details[]):ServiceOffer[]{
  const trip=route(q);
  if(!trip)return [];
  if(denied.test(body))throw new GoogleFlightPageError('limited');
  body=spacing(body);
  const dates=[...body.matchAll(/^Track prices from [^\n]+ departing (\d{4}-\d\d-\d\d)\s*$/gm)];
  // US routes can explicitly include basic-economy fares. The expanded
  // details must still identify the exact service as Economy.
  const cabin=/^Flight search\nOne way\n1\n(Economy(?: \(include Basic\))?)$/m.exec(body)?.[1];
  if(dates.length!==1||dates[0][1]!==q.date||!cabin||
     !body.includes('Prices include required taxes + fees for 1 adult.'))throw new GoogleFlightPageError('format');
  const offers=new Map<string,ServiceOffer>();
  for(const card of cards){
    const match=summary.exec(spacing(card.label));
    if(!match)continue;
    const tokens=card.tokens.map(spacing);
    const [,fare,operator,dep,dt,dd,arr,at,ad,duration,h,m]=match;
    const price=Number(fare.replaceAll(',','')),depart=clock(dt),arrive=clock(at),minutes=Number(h||0)*60+Number(m||0);
    if(!depart||!arrive||minutes<=0||minutes>1440||price>1e6||/[<>\p{Cc}\p{Cf}]/u.test(operator))continue;
    const i=tokens.indexOf(dep),j=tokens.indexOf(arr);
    if(i<1||j<=i||tokens[i-1]!==dt||tokens[i+1]!=='('||tokens[i+3]!==')'||tokens[j+1]!=='('||tokens[j+3]!==')'||
       tokens[i+4]!=='Travel time: '+duration||!tokens.slice(i+5,j).includes(at)||tokens[j+4]!==operator||tokens[j+5]!=='Economy')continue;
    const from=tokens[i+2],to=tokens[j+2];
    const formatted=price.toLocaleString('en-US');
    if(!trip.a.codes.includes(from)||!trip.b.codes.includes(to)||
       !tokens.slice(0,i).some(t=>t.replace(/^CN¥ /,'CN¥')==='CN¥'+formatted||t==='CN¥'+price))continue;
    const carrier=tokens.slice(j+6,j+9).findIndex((code,k)=>/^[A-Z0-9]{2}$/.test(code)&&/^\d{1,4}$/.test(tokens[j+7+k]));
    if(carrier<0)continue;
    const number=tokens[j+6+carrier]+tokens[j+7+carrier];
    const fromZone=airportMatch(from)?.zone,toZone=airportMatch(to)?.zone;
    if(!fromZone||!toZone)continue;
    const finish=localStamp(localMinute(q.date+'T'+depart,fromZone)+minutes,toZone);
    if(!finish||finish.slice(11)!==arrive||dd!==calendar.format(Date.parse(q.date))||ad!==calendar.format(Date.parse(finish.slice(0,10))))continue;
    const days=(Date.parse(finish.slice(0,10))-Date.parse(q.date))/86400000;
    // The disclosure may render checked bags as icons. Only use complete
    // terms from this card's matching accessibility summary and details.
    const clauses=spacing(card.label).slice(match[0].length).trim().replace(/\.$/u,'').split(/\.\s+/u);
    const terms=fareTerms([...tokens,...clauses].map(s=>/^0 checked bags? included$/iu.test(s)?'不含免费托运':s),true);
    if(terms.taxIncluded!==true)continue;
    const item:ServiceOffer={source:'Google Flights',operator,number,from,to,fromZone,toZone,date:q.date,depart,arrive,days,
      price,seat:cabin==='Economy'?'经济舱':'经济舱（可能为基础经济舱）',...terms,url:trip.url,policy:'单程 1 位成人含税起价，同行余票、行李和退改请在原站核实。'};
    if(days< -1||days>2||serviceMinutes(item)!==minutes)continue;
    const key=serviceKey(item)+fareVariantKey(item);
    if(price<(offers.get(key)?.price??Infinity))offers.set(key,item);
  }
  return [...offers.values()];
}

const flightPath=(u:URL)=>u.origin==='https://www.google.com'&&/^\/travel\/flights(?:\/search)?\/?$/.test(u.pathname);
async function readPage(page:Page,q:TravelQuery,url:string){
  const response=await page.goto(url,{waitUntil:'domcontentloaded',timeout:8500});
  if(!response||[403,429].includes(response.status())||!flightPath(new URL(page.url())))throw new GoogleFlightPageError('limited');
  if(!response.ok())throw new GoogleFlightPageError('offline');
  const detail='button[aria-label^="Flight details."]';
  // The first paint can contain cards before the disclosure handlers are
  // active, or results that still have a provisional price.
  await page.waitForFunction(selector=>{
    const body=document.body.innerText;
    return document.querySelector(selector)&&body.includes('Track prices from ')&&!body.includes('Fetching results')||
      /no (?:matching |nonstop )?flights|unusual traffic|not a robot|captcha/i.test(body);
  },detail,{timeout:5000,polling:180}).catch(()=>{});
  const body=await page.locator('body').innerText({timeout:1500});
  if(denied.test(body))throw new GoogleFlightPageError('limited');
  if(/no (?:matching |nonstop )?flights/i.test(body)&&!body.includes('Chinese yuan')&&!body.includes('CN¥'))return [];
  // Only open the local flight-detail disclosure. Never click selection,
  // sign-in, price tracking, purchase or verification controls.
  const cards=page.locator(detail);
  const opened=await cards.evaluateAll(buttons=>{
    let count=0;
    for(const button of buttons){
      if(count>=60)break;
      if(!(button instanceof HTMLButtonElement)||button.disabled||!button.offsetWidth||button.form)continue;
      const row=button.closest('li');
      if(!row?.querySelector('[aria-label^="From "][aria-label*="Chinese yuan. Nonstop flight with "]')||
        !row.innerText.includes('CN¥')||row.innerText.includes('Travel time:'))continue;
      button.click();count++;
    }
    return count;
  });
  if(opened)await page.waitForFunction(({detail,opened})=>{
    let n=0;
    for(const b of document.querySelectorAll<HTMLButtonElement>(detail)){
      if(b.offsetWidth&&b.closest('li')?.innerText.includes('Travel time:'))n++;
    }
    return n>=opened;
  },{detail,opened},{timeout:1500}).catch(()=>{});
  const rows=await cards.evaluateAll(buttons=>{
    const result:{label:string;tokens:string[]}[]=[];
    for(const button of buttons){
      if(!(button instanceof HTMLButtonElement)||!button.offsetWidth)continue;
      const row=button.closest('li');
      const label=row?.querySelector('[aria-label^="From "][aria-label*="Chinese yuan. Nonstop flight with "]')?.getAttribute('aria-label');
      if(!row||!label||label.length>1024||!row.innerText.includes('Travel time:'))continue;
      const tokens:string[]=[],walker=document.createTreeWalker(row,NodeFilter.SHOW_TEXT);
      while(walker.nextNode()&&tokens.length<120){
        const parent=walker.currentNode.parentElement,value=walker.currentNode.nodeValue?.trim();
        if(value&&value.length<=200&&parent?.getClientRects().length&&getComputedStyle(parent).visibility==='visible')tokens.push(value);
      }
      result.push({label,tokens});
      if(result.length>=60)break;
    }
    return result;
  });
  if(!flightPath(new URL(page.url())))throw new GoogleFlightPageError('limited');
  if(!rows.length&&(opened||body.includes('CN¥')))throw new GoogleFlightPageError('format');
  return readGoogleFares(q,body,rows);
}

// At most two ephemeral sandboxes may run at a time. A ticket query has a
// bounded shared deadline, including time spent waiting for a slot.
let active=0,resumeAt=0,nextStart=0;
export const googleLimitedUntil=()=>resumeAt;
const queue=new Set<()=>void>();
async function reserve(signal:AbortSignal){
  if(active<2){active++;return;}
  if(queue.size>=4)throw new GoogleFlightPageError('busy');
  await new Promise<void>((resolve,reject)=>{
    const take=()=>{signal.removeEventListener('abort',abort);queue.delete(take);resolve();};
    const abort=()=>{queue.delete(take);reject(signal.reason);};
    queue.add(take);signal.addEventListener('abort',abort,{once:true});
  });
}
export async function googleFlightPage(q:TravelQuery,signal:AbortSignal):Promise<ServiceOffer[]>{
  signal.throwIfAborted();
  if(!supportsGooglePage(q))return [];
  const trip=route(q)!;
  if(Date.now()<resumeAt)throw new GoogleFlightPageError('limited');
  const until=AbortSignal.any([signal,AbortSignal.timeout(16000)]);
  let browser:Browser|undefined,reserved=false;
  const close=()=>browser?.close().catch(()=>{});
  try{
    await reserve(until);reserved=true;until.throwIfAborted();
    if(Date.now()<resumeAt)throw new GoogleFlightPageError('limited');
    // Don't launch outbound and return searches in one burst. If the first
    // search is refused, pending searches must respect the same pause.
    const now=Date.now(),wait=Math.max(0,nextStart-now);
    nextStart=now+wait+1000;
    if(wait)await delay(wait,undefined,{signal:until});
    if(Date.now()<resumeAt)throw new GoogleFlightPageError('limited');
    const {chromium}=await import('playwright-core');
    until.throwIfAborted();
    // Chrome's temporary profile uses the system network settings, never a
    // user's existing Chrome profile, browser session, API key or cookies.
    const env=Object.fromEntries(Object.entries(process.env).filter(([name,value])=>value!==undefined&&
      /^(?:PATH|HOME|TMP|TMPDIR|TEMP|SystemRoot|WINDIR|LOCALAPPDATA|PROGRAMFILES(?:\(x86\))?|USERPROFILE|XDG_RUNTIME_DIR|XDG_CURRENT_DESKTOP|XDG_CONFIG_DIRS|XDG_DATA_DIRS|DBUS_SESSION_BUS_ADDRESS)$/i.test(name))) as Record<string,string>;
    const upstream=URL.parse(browserUpstreamFromEnv()??'');
    const proxy=upstream&&!upstream.username&&!upstream.password?{server:upstream.origin}:undefined;
    browser=await chromium.launch({proxy,channel:'chrome',headless:true,chromiumSandbox:true,timeout:4500,env,
      args:['--disable-quic','--disable-background-networking','--force-webrtc-ip-handling-policy=disable_non_proxied_udp']});
    until.addEventListener('abort',close,{once:true});until.throwIfAborted();
    const ctx=await browser.newContext({locale:'en-US',acceptDownloads:false,permissions:[],serviceWorkers:'block'});
    const page=await ctx.newPage();
    ctx.on('page',popup=>{if(popup!==page)void popup.close().catch(()=>{});});
    await ctx.routeWebSocket(/.*/,socket=>socket.close());
    await ctx.route(/.*/,async r=>{
      const req=r.request(),u=new URL(req.url());
      if(u.protocol!=='https:'||u.username||u.password||!['www.google.com','www.gstatic.com'].includes(u.host)||
        !['document','script','stylesheet','xhr','fetch'].includes(req.resourceType())||
        (req.isNavigationRequest()&&(!flightPath(u)||req.frame()!==page.mainFrame()||req.method()!=='GET')))return r.abort();
      return r.continue();
    });
    if(Date.now()<resumeAt)throw new GoogleFlightPageError('limited');
    return await readPage(page,q,trip.url);
  }catch(error){
    signal.throwIfAborted();
    if(error instanceof GoogleFlightPageError){
      if(error.reason==='limited'&&Date.now()>=resumeAt)resumeAt=Date.now()+15*60000;
      throw error;
    }
    throw new GoogleFlightPageError(until.aborted||error instanceof Error&&error.name==='TimeoutError'?'slow':browser?'offline':'launch');
  }finally{
    until.removeEventListener('abort',close);
    await close();
    if(reserved){const next=queue.values().next().value;if(next)next();else active--;}
  }
}
