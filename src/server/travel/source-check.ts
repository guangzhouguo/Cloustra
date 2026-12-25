import {travelToday} from '../../shared/trip-dates.js';
import {serviceOffer,type TravelQuery} from '../../shared/trip-services.js';
import type {TravelSourceId,TravelCheck} from '../../shared/travel-sources.js';
import {travelKeys,travelSetting} from './source-context.js';
import {GoogleFlightPageError,googleFlightPage} from './google-flight-page.js';
import {FliggyRateLimit,fliggyFlights} from './fliggy.js';
import {historicalOffer} from './flight-history.js';
import {flightSearch} from './flight-search.js';
import {lccFlights} from './lcc-flights.js';
import {extraFlights} from './flight-providers.js';
import {tripHotels} from './hotel-pages.js';
import {providerIds} from './hotel-cities.js';
import {tongcheng} from './tongcheng.js';
import {rail} from './rail.js';
import {qunarRail} from './qunar-rail.js';
import {readPage} from './public-page.js';
import {didiEstimate} from './didi.js';
import {checkAmapTaxi} from './amap-taxi.js';
import {tourmindFlights} from './tourmind-flights.js';
import {tourmindHotels} from './tourmind-hotels.js';
import {testMapConnection} from './transit.js';

type Outcome=Omit<TravelCheck,'checkedAt'>;
function outcome(status:Outcome['status'],message:string):Outcome{return {status,message};}
function diagnostic(e:unknown,signal:AbortSignal):Outcome{
  if(e instanceof GoogleFlightPageError)
    return outcome(e.reason==='limited'?'limited':e.reason==='slow'?'timeout':'unavailable',e.message);
  const code=e instanceof Error&&'httpStatus' in e?e.httpStatus:undefined;
  if(e instanceof FliggyRateLimit||code===429)return outcome('limited','平台限制查询，请稍后重试或前往原站。');
  if(code===401||code===403)return outcome('denied','平台拒绝访问，请核对密钥、服务权限及网络访问范围。');
  if(signal.aborted||e instanceof Error&&e.name==='TimeoutError')return outcome('timeout','查询超时，请稍后重试。');
  return outcome('unavailable','连接失败或结果格式无法核实，请检查主机网络或前往原站。');
}
// Use the production adapters on fixed, non-personal samples. Never send a saved trip to a test.
export async function checkSource(id:TravelSourceId,signal:AbortSignal):Promise<Outcome>{
  const day=(n:number)=>travelToday(Date.now()+n*86400000);
  const flight:TravelQuery={mode:'飞机',from:'PVG',to:'NRT',date:day(21),people:1,bag:false};
  try{
    if(id==='didi'){
      const key=travelSetting(travelKeys.didi);
      if(!key)return outcome('unconfigured','请先配置滴滴个人 MCP Key。');
      const {status,message}=await didiEstimate(key,{name:'北京南站',city:'北京市'},{name:'北京西站',city:'北京市'},signal);
      return outcome(status,message);
    }
    if(id==='variflight'){
      const key=travelSetting(travelKeys.variflight);
      if(!key)return outcome('unconfigured','请先配置飞常准 API Key。');
      // Read-only discovery is free. Do not spend points or infer whether the
      // provider includes taxes in its undocumented price response.
      const response=await fetch('https://ai.variflight.com/servers/aviation/mcp',{
        method:'POST',redirect:'error',credentials:'omit',signal,
        headers:{'Content-Type':'application/json',Accept:'application/json, text/event-stream','X-API-Key':key},
        body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'}),
      });
      if(!response.ok||!response.body){
        await response.body?.cancel();
        throw Object.assign(Error('连接失败。'),{httpStatus:response.status});
      }
      const reply=JSON.parse(await readPage(response.body));
      if(reply?.jsonrpc!=='2.0'||reply.id!==1||reply.error||!Array.isArray(reply.result?.tools))throw Error('无法核实服务。');
      return reply.result.tools.some((t:unknown)=>t&&typeof t==='object'&&'name' in t&&t.name==='getFlightPriceByCities')
        ?outcome('partial','已发现机票工具。仅检查连接，未调用付费查价，暂不计入行程。')
        :outcome('empty','未发现按城市查机票的工具。');
    }
    if(id==='amapTaxi'){
      const key=travelSetting(travelKeys.amap);
      return key?await checkAmapTaxi(key,signal):outcome('unconfigured','请先配置高德 Web 服务 Key。');
    }
    if(id==='tourmindHotel'){
      const rows=await tourmindHotels({city:'杭州',people:4,rooms:2,checkIn:day(10),checkOut:day(12),maxNight:null},signal);
      const n=rows.filter(o=>o.kind==='exact').length;
      return n?outcome('ok','杭州 4 人、2 间、2 晚，取得 '+n+' 条整段房价。'):outcome('empty','杭州样例未核实整段房价。');
    }
    if(id==='amap'||id==='baidu'){
      const key=travelSetting(travelKeys[id]);
      if(!key)return outcome('unconfigured','请先保存地图服务密钥。');
      return await testMapConnection(id==='amap'?'高德':'百度',key,signal);
    }
    if(id==='aviasales'){
      if(!travelSetting(travelKeys.aviasales))return outcome('unconfigured','请先配置 Travelpayouts 令牌。');
      const found=await historicalOffer({query:flight,offers:[],notices:[],checkedAt:new Date().toISOString()},signal);
      return found?outcome('ok','已获取历史参考价，仅供参考，不计入全程费用。'):outcome('empty','已连接，样例日期没有可核实的历史价格。');
    }
    if(id==='trip'){
      const offers=await tripHotels({city:'上海',people:1,checkIn:day(7),checkOut:day(8),rooms:1,maxNight:null},providerIds('上海')!.trip,signal);
      if(!offers.length)return outcome('empty','上海住宿样例没有可核实的报价。');
      const n=offers.filter(o=>o.kind==='exact').length;
      return n?outcome('ok','上海住宿样例取得 '+n+' 条指定日期报价。'):outcome('partial','上海住宿仅返回参考起价，未确认指定日期房型。');
    }
    if(id==='serpapi'&&!travelSetting(travelKeys.serpapi))return outcome('unconfigured','请先配置 SerpApi 密钥。');
    const query:TravelQuery=id==='ctrip'||id==='qunar'
      ?{...flight,mode:'高铁',from:'南京南',to:'上海虹桥',date:day(5)}
      :id==='tongcheng'?{...flight,from:'TFU',to:'NKG'}:flight;
    const load={tourmindAir:tourmindFlights,lcc:lccFlights,ctrip:rail,qunar:qunarRail,google:googleFlightPage,serpapi:flightSearch,fliggy:fliggyFlights,spring:extraFlights,tongcheng}[id];
    const rows=(await load(query,signal)).filter(o=>o.date===query.date&&serviceOffer.safeParse(o).success);
    const label=query.from+' → '+query.to+' · '+query.date;
    const count=rows.filter(o=>o.price!==null).length;
    if(id==='lcc'&&rows.length)return count?outcome('ok',label+'，已取得 '+count+' 条日元报价和参考汇率。')
      :outcome('partial',label+'，仅取得日元报价，暂无汇率。');
    return count?outcome('ok',label+'，取得 '+count+' 条报价。')
      :rows.length?outcome('partial',label+'，仅取得班次，未确认价格。')
      :outcome('empty',label+'，没有可核实的班次或报价。');
  }catch(e){return diagnostic(e,signal);}
}
