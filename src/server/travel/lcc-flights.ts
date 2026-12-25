import type {Browser} from 'playwright-core';
import {serviceKey,serviceMinutes,travelQuery,type ServiceOffer,type TravelQuery} from '../../shared/trip-services.js';
import {flightPort} from './flight-search.js';
import {ProviderQueryError} from './provider-results.js';
import {yenRate,type YenRate} from './yen-rate.js';

function route(q:TravelQuery){
  if(q.mode!=='飞机'||!travelQuery.safeParse(q).success)return;
  const a=flightPort(q.from),b=flightPort(q.to);
  if(!a||!b||a.city===b.city||a.codes.length!==1||b.codes.length!==1||
    !(a.zone==='Asia/Tokyo'||b.zone==='Asia/Tokyo'))return;
  const from=a.codes[0],to=b.codes[0];
  return {from,to,fromZone:a.zone,toZone:b.zone,url:'https://dsk.ne.jp/'+from+'-'+to+'/'+q.date.replaceAll('-','')+'/'};
}
export function supportsLcc(query:TravelQuery){
  return (!process.env.VITEST||process.env.CLOUSTRA_LCC_LIVE==='1')&&!!route(query);
}

type Card={carrier:string;flight:string;day:string;clocks:string;detail:string;label:string;price:string};
type Listing={heading:string;yen:boolean;cards:Card[]};
const denied=/確認をお願い|認証が必要|確認してください|verify you|captcha|access denied|unusual traffic/i;
const dayOfWeek=(date:string)=>'日月火水木金土'[new Date(date).getUTCDay()];
export function readLccFares(q:TravelQuery,page:Listing,fx?:YenRate):ServiceOffer[]{
  const trip=route(q);
  if(!trip)return [];
  const {from,to,fromZone,toZone,url}=trip,day=dayOfWeek(q.date);
  const date=q.date.replaceAll('-','/'),[month,num]=q.date.split('-').slice(1).map(Number);
  const head=page.heading.trim().split(/\n+/);
  if(head[0]==='航空券の検索結果')head.shift();
  if(!page.yen||!head[0]?.endsWith(from)||head[1]!=='片道'||!head[2]?.endsWith(to)||
    head[3]!=='片道：出発日 '+date+'('+day+')')return [];
  const offers=new Map<string,ServiceOffer>();
  for(const c of page.cards){
    if(c.day!==month+'/'+num+'('+day+')発'||!c.carrier||c.carrier.length>80||/[<>\p{Cc}\p{Cf}]/u.test(c.carrier))continue;
    const number=/^([A-Z\d]{2}) (\d{1,4})$/.exec(c.flight);
    const times=/^((?:[01]\d|2[0-3]):[0-5]\d) ([A-Z]{3}) ((?:[01]\d|2[0-3]):[0-5]\d)(?: ([+-][12]))? ([A-Z]{3})$/.exec(c.clocks.replace(/\s+/gu,' '));
    const duration=/^(?:(\d{1,2})時間)?(?:(\d{1,2})分)? \| 直行便$/.exec(c.detail.replace(/\s+/gu,' '));
    const fare=/^¥([1-9]\d{0,2}(?:,\d{3}){0,2})(?:最安)?$/.exec(c.price);
    if(!number||!times||times[2]!==from||times[5]!==to||!duration||!fare||c.label!=='総額（最安）')continue;
    const minutes=Number(duration[1]||0)*60+Number(duration[2]||0);
    if(!minutes||minutes>1440||Number(duration[2]||0)>59)continue;
    const amount=Number(fare[1].replaceAll(',',''));
    if(amount>10000000)continue;
    const price=fx?Math.round(amount*fx.rate*100)/100:null;
    if(price!==null&&(price<=0||price>1e6))continue;
    const item:ServiceOffer={source:'LCCjp',url,from,to,fromZone,toZone,date:q.date,
      number:number[1]+number[2],operator:c.carrier,depart:times[1],arrive:times[3],days:Number(times[4]||0),
      price,foreign:{currency:'JPY',amount,...fx},seat:fx?'单程 · 日元折算估价':'单程 · 日元参考价',
      policy:'单人 '+amount.toLocaleString('en-US')+' 日元'+(fx?'，按 '+fx.asOf+' 的 Frankfurter 汇率折算':'，暂无可核对汇率，未计入总价')+'。舱位、余量、税费、行李和退改请在原站核实。'};
    if(serviceMinutes(item)!==minutes)continue;
    const key=serviceKey(item);
    if(amount<(offers.get(key)?.foreign?.amount??Infinity))offers.set(key,item);
  }
  return [...offers.values()];
}

let active=0,pauseUntil=0;
export const lccLimitedUntil=()=>pauseUntil;
function limited(){
  pauseUntil=Date.now()+15*60_000;
  throw Object.assign(Error('LCCjp 暂时限制访问。'),{httpStatus:429});
}
// Read only the visible, single-leg search cards in a fresh browser context.
// No account session, click-through, private data endpoint or follow-up to a challenge.
export async function lccFlights(q:TravelQuery,signal:AbortSignal):Promise<ServiceOffer[]>{
  signal.throwIfAborted();
  if(!supportsLcc(q))return [];
  if(Date.now()<pauseUntil)throw Object.assign(Error('LCCjp 暂时限制访问。'),{httpStatus:429});
  if(active>=2)throw new ProviderQueryError('busy','LCCjp 查询繁忙。');
  active++;
  const {url}=route(q)!;
  const end=new AbortController();
  const until=AbortSignal.any([signal,end.signal,AbortSignal.timeout(7500)]);
  const fx=yenRate(until).catch(()=>undefined);
  let browser:Browser|undefined;
  const close=()=>browser?.close().catch(()=>{});
  try{
    const {chromium}=await import('playwright-core');
    until.throwIfAborted();
    const env=Object.fromEntries(Object.entries(process.env).filter(([name,value])=>value!==undefined&&
      /^(?:PATH|HOME|TMP|TMPDIR|TEMP|SystemRoot|WINDIR|LOCALAPPDATA|PROGRAMFILES(?:\(x86\))?|USERPROFILE|XDG_RUNTIME_DIR|XDG_CURRENT_DESKTOP|XDG_CONFIG_DIRS|XDG_DATA_DIRS|DBUS_SESSION_BUS_ADDRESS)$/i.test(name))) as Record<string,string>;
    browser=await chromium.launch({channel:'chrome',headless:true,chromiumSandbox:true,timeout:3500,env,
      args:['--disable-quic','--disable-background-networking','--force-webrtc-ip-handling-policy=disable_non_proxied_udp']});
    until.addEventListener('abort',close,{once:true});
    until.throwIfAborted();
    const ctx=await browser.newContext({locale:'ja-JP',acceptDownloads:false,permissions:[],serviceWorkers:'block'});
    const page=await ctx.newPage();
    ctx.on('page',popup=>{if(popup!==page)void popup.close().catch(()=>{});});
    await ctx.routeWebSocket(/.*/,socket=>socket.close());
    await ctx.route(/.*/,async r=>{
      const req=r.request(),u=new URL(req.url());
      if(u.origin!=='https://dsk.ne.jp'||u.username||u.password||
         !['document','script','stylesheet','xhr','fetch'].includes(req.resourceType())||
         (req.isNavigationRequest()&&(u.href!==url||req.frame()!==page.mainFrame()||req.method()!=='GET')))return r.abort();
      return r.continue();
    });
    if(Date.now()<pauseUntil)return [];
    const response=await page.goto(url,{waitUntil:'domcontentloaded',timeout:5500});
    if(!response||[403,429].includes(response.status())||page.url()!==url)limited();
    if(!response?.ok())throw Error();
    await page.waitForFunction(pattern=>document.querySelector('li.rc .price')||new RegExp(pattern,'i').test(document.body.innerText),
      denied.source,{timeout:4500,polling:200}).catch(()=>{});
    if(page.url()!==url||denied.test(await page.locator('body').innerText({timeout:700})))limited();
    const listing=await page.evaluate(()=>{
      const heading=document.querySelector<HTMLElement>('main .srhead')?.innerText??'';
      const yen=document.body.innerText.includes('価格（総額）の範囲\n円');
      const cards=[];
      for(const row of document.querySelectorAll<HTMLElement>('li.rc')){
        if(!row.offsetWidth||row.querySelectorAll('.leg').length!==1||!row.querySelector('.stops.direct'))continue;
        const fields:Record<string,string>={};
        for(const name of ['aname','fno','lg-dt','lg-time','lg-meta','lb','price']){
          const els=row.querySelectorAll<HTMLElement>('.'+name);
          fields[name]=els.length===1&&els[0].offsetWidth&&getComputedStyle(els[0]).visibility==='visible'?els[0].innerText.trim():'';
        }
        cards.push({carrier:fields.aname,flight:fields.fno,day:fields['lg-dt'],clocks:fields['lg-time'],
          detail:fields['lg-meta'],label:fields.lb,price:fields.price});
        if(cards.length>=60)break;
      }
      return {heading,yen,cards};
    });
    until.throwIfAborted();
    return readLccFares(q,listing,await fx);
  }catch(error){
    signal.throwIfAborted();
    if(error instanceof Error&&'httpStatus' in error&&error.httpStatus===429)throw error;
    throw Object.assign(Error('LCCjp 暂时无法核实。'),{name:until.aborted?'TimeoutError':'Error'});
  }finally{
    until.removeEventListener('abort',close);end.abort();await close();active--;
  }
}
