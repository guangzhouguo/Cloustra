import {airportMatch,airportTerminal,otherCityAirports} from '../../shared/trip-airports';
import {schedulePlan,ticketMode,type PlanLeg,type TripPlan} from '../../shared/trip-plan';
import {isUpcoming,searchKey,serviceExpired,type TravelQuery} from '../../shared/trip-services';
import {newLeg} from './planning';
import {airportName,gateways} from './round-trip';
import {describeRoute,queriesFor,type Choice,type Draft} from './service-plans';
import {preferenceConflict} from './travel-rules';
import atlas from './route-atlas.json';

type Problem='衔接时间不足'|'超过全程预算'|'未匹配到可用票价';
type Repair=Draft&{changedRides:number[]};
type Request={question:string;maps:boolean;today:string;searched:TravelQuery[]};

export function routeProblem(p:TripPlan,t=schedulePlan(p)):Problem|undefined{
  if((t.left??0)<0||t.rows.some(r=>(r.margin??0)<0||r.stay<0))return '衔接时间不足';
  if(p.budget!==null&&t.subtotal>p.budget)return '超过全程预算';
  if(p.legs.some(l=>!l.entry&&ticketMode(l.mode)&&(!l.ticket||l.ticket.offer.price===null||serviceExpired(l.ticket))))
    return '未匹配到可用票价';
}

// Never publish an unconfirmed change of transport as an improvement.
function confirmedRepair(route:Repair,p:TripPlan){
  const t=schedulePlan(p);
  if(routeProblem(p,t)||t.unknown||p.budget!==null&&t.missing>0)return false;
  if(p.legs.some((l,i)=>l.mode==='住宿'&&!l.entry&&t.rows[i].cost===null))return false;
  for(const i of route.changedRides){
    if(!p.legs[i].transfer||!t.rows[i].mapped)return false;
  }
  return true;
}

const airports=atlas.airports as Record<string,(string|number)[]>;
function hubs(from:string,to:string){
  const a=airportMatch(from),b=airportMatch(to);
  if(!a||!b||a.city===b.city||a.zone!=='Asia/Shanghai'||b.zone!=='Asia/Shanghai')return [];
  const start=a.codes[0],end=b.codes[0];
  // Use coordinates only to bound detours, never for time or fare estimates.
  const distance=(x:string,y:string)=>{
    const u=airports[x],v=airports[y];
    if(!u||!v)return Infinity;
    const scale=Math.cos((Number(u[2])+Number(v[2]))*Math.PI/360);
    return Math.hypot((Number(u[1])-Number(v[1]))*scale,Number(u[2])-Number(v[2]));
  };
  const direct=distance(start,end);
  const via=(code:string)=>distance(start,code)+distance(code,end);
  const nearby=Number.isFinite(direct)?['WUH','XIY','CKG','KMG','CAN','TFU','CSX','HGH','CGO','NKG','PKX','PVG']
    .filter(c=>via(c)<direct*1.38&&Math.min(distance(start,c),distance(c,end))>2)
    .sort((x,y)=>via(x)-via(y)):[];
  return [...new Set([...(gateways[end]??[]),...(gateways[start]??[]),...nearby])]
    .filter(c=>![a.city,b.city].includes(airportMatch(c)?.city??'')).slice(0,2);
}

// Use known station names only. They are search candidates, not evidence
// of a service. The rail providers still validate both stations and date.
const stationCity=(station:string)=>station==='福田站'?'深圳':station.replace(/(?:虹桥|[东西南北])?站$/u,'');
const stationNames=Object.keys(atlas.rail);
const stations=new Map<string,string>();
for(const name of stationNames){
  const city=airportMatch(stationCity(name))?.city;
  if(city&&(!stations.has(city)||name.includes('虹桥')))stations.set(city,name);
}
function railStation(port:string){
  const city=airportMatch(port)?.city;
  return city&&stations.get(city);
}
const rail=(l?:PlanLeg)=>l?.mode==='高铁'||l?.mode==='火车';
const stationary=(l:PlanLeg)=>!!(l.stay||l.until||l.notBefore);
function stationName(place:string){
  return stationNames.find(n=>n===place||n.slice(0,-1)===place&&stationCity(n)!==place);
}
function namedStation(q:string,station:string){
  const city=stationCity(station);
  const name=station.slice(0,-1);
  return q.includes(station)||name!==city&&q.includes(name)||name.endsWith('虹桥')&&q.includes('虹桥');
}

const ride=(l?:PlanLeg)=>!!l&&['打车','地铁','公交','机场巴士'].includes(l.mode);
const fixed=(l:PlanLeg)=>!!(l.entry||l.ticket||l.transfer||l.at||l.pickup||l.dropoff||l.quotes.length||l.estimate!==null);
const identity=(p:TripPlan)=>JSON.stringify([p.origin,p.date,p.start,p.people,p.legs.map(l=>[l.to,l.mode,l.at,l.until,l.bag])]);

// One bounded recovery pass. Start from unpriced seeds, never a selected
// departure. Keep user endpoints, stays and time constraints intact.
export function recoverRoutes(routes:Draft[],choices:Choice[],{question,maps,today,searched}:Request){
  const extra:Repair[]=[],queries=new Map<string,TravelQuery>();
  const known=new Set(searched.map(searchKey)),seen=new Set(routes.map(r=>identity(r.draft)));
  const q=question.normalize('NFKC').replace(/\s/g,'');
  const reason=choices.length?routeProblem(choices[0].draft):'未匹配到可用票价';
  if(!reason||choices.some(c=>!routeProblem(c.draft))||!q||/保留|必须|指定|按原|不改|只坐|只能|不要|不走|不坐|不乘|不可|避免|不能|仅限|限定|途经|途径|经停|经过|中转|转机|经由/.test(q))
    return {extra,queries:[],reason};
  const missed=reason==='未匹配到可用票价';
  const localPinned=/打车|出租车|地铁|公交|巴士|网约车/.test(q);
  const railRequested=/高铁|动车|火车|列车|铁路|普速|卧铺|硬座|软座|二等座|一等座|车次/.test(q);
  const pinnedPort=/机场|航站|空港|[A-Za-z]{3}/u.test(q);
  function namedPort(place:string){
    const code=airportMatch(place)?.airport;
    const name=code&&String(airports[code]?.[0]??'');
    return pinnedPort||!!airportTerminal(place)||q.includes(place)||!!name&&name.length>=4&&q.includes(name.slice(-2));
  }
  const order=new Set([...choices.map(c=>c.option),...routes.map(r=>r.option)]);
  for(const option of order){
    if(extra.length>=6)break;
    const route=routes.find(r=>r.option===option);
    if(!route)continue;
    const {draft:p,autoStays:automatic,flexibleCheckout}=route;
    if(p.legs.some(l=>l.entry))continue;
    const directOnly=p.preferences?.direct||/直达|直飞|不转|不经|不换车|不换乘|不绕行|无需换乘|免换乘/.test(q);
    const chosen=choices.find(c=>c.option===option)?.draft;
    const bad=(i:number)=>{
      const ticket=chosen?.legs[i]?.ticket;
      return !ticket||ticket.offer.price===null||serviceExpired(ticket);
    };
    function add(legs:PlanLeg[],title:string,description:string,changedRides:number[]=[]){
      if(extra.length>=6||legs.length>16)return;
      // Preserve text-only direct requests during fare filtering too. A
      // single ticket can still describe a marketed connecting itinerary.
      const draft={...p,legs,preferences:directOnly?{...p.preferences,direct:true}:p.preferences};
      const key=identity(draft);
      if(seen.has(key)||preferenceConflict(draft))return;
      const suggestion=describeRoute(draft,title.slice(0,32));
      const fresh=queriesFor([suggestion],false,16).queries.filter(t=>!known.has(searchKey(t))&&!queries.has(searchKey(t)));
      if(fresh.some(t=>!isUpcoming(t,today))||queries.size+fresh.length>6)return;
      fresh.forEach(t=>queries.set(searchKey(t),t));
      seen.add(key);
      const autoStays=automatic?.map(i=>legs.indexOf(p.legs[i])).filter(i=>i>=0);
      suggestion.option.reason='原方案'+reason+'，'+description;
      const repair={...suggestion,autoStays,flexibleCheckout,changedRides};
      extra.push({...repair,accept:candidate=>confirmedRepair(repair,candidate)});
    }
    for(const [i,l] of p.legs.entries()){
      if(fixed(l))continue;
      const prev=p.legs[i-1],next=p.legs[i+1];
      const from=prev?.to??p.origin;
      if(!missed&&!directOnly&&ride(l)&&maps&&!localPinned){
        const mode=l.mode==='打车'?'公交':'打车';
        add(p.legs.map((v,j)=>i===j?{...v,mode,detail:undefined}:v),mode==='公交'?'改用公共交通接驳':'改用打车接驳','按地图返回的用时和费用重新核对接驳。',[i]);
      }
      if(!ticketMode(l.mode))continue;
      if(rail(l)){
        // Collapse a same-city train transfer without removing a requested
        // visit. Keep the first boarding window and last arrival constraints.
        const mid=stationName(l.to);
        const cross=ride(next)&&!fixed(next)&&!stationary(next)&&!localPinned&&stationName(next.to);
        const j=cross?i+2:i+1,last=p.legs[j];
        if(rail(last)&&mid&&!namedStation(q,mid)&&!q.includes(stationCity(mid))&&
          (!cross||stationCity(mid)===stationCity(cross)&&!namedStation(q,cross))&&
          (!missed||bad(i)||bad(j))&&!fixed(last)&&!l.stay&&!l.until&&!last.notBefore&&
          l.mode===last.mode&&l.bag===last.bag&&last.to!==from){
          const direct={...last,buffer:l.buffer,notBefore:l.notBefore,travel:null,detail:undefined};
          add([...p.legs.slice(0,i),direct,...p.legs.slice(j+1)],'补查直达列车','查两端车站之间的直达列车，减少换乘。');
        }
        if(missed&&!bad(i))continue;
        if(!directOnly&&l.mode==='高铁'&&!/高铁|动车/.test(q)){
          const alternate=(v:PlanLeg):PlanLeg=>({...v,mode:'火车',detail:undefined});
          const missing=p.legs.flatMap((v,k)=>v.mode==='高铁'&&bad(k)&&!fixed(v)?[k]:[]);
          if(missed&&missing.length>1)add(p.legs.map((v,k)=>missing.includes(k)?alternate(v):v),
            '多段同站比较列车','只补查缺票的区间，保留其余班次、车站及停留。');
          add(p.legs.map((v,j)=>i===j?alternate(v):v),'同站比较普速列车','保留两端车站，补查其他列车。');
        }
        // Changing a station is meaningful only if we can reprice the
        // adjacent ride. Never attach a new fare to an old ride or city label.
        if(!maps||/车站|高铁站/.test(q))continue;
        const a=stationName(from),b=mid;
        if(a&&b&&stationCity(a)===stationCity(b))continue;
        const move=(v:PlanLeg|undefined,name:string|undefined)=>!!v&&!!name&&ride(v)&&v.mode!=='机场巴士'&&
          !fixed(v)&&!stationary(v)&&!namedStation(q,name);
        const start=move(prev,a),end=move(next,b)&&!l.stay&&!l.until;
        const detail='已更换站点，请核对接驳路线与进站时间。';
        if(!directOnly&&start&&end&&a&&b&&!railRequested&&!l.bag&&!pinnedPort&&!/托运|不飞|除外|不想坐|拒绝/.test(q)){
          const origin=airportMatch(stationCity(a)),destination=airportMatch(stationCity(b));
          if(origin&&destination&&origin.city!==destination.city){
            const dep=airportName(origin.codes[0]),arr=airportName(destination.codes[0]);
            if(airportMatch(dep)?.airport===origin.codes[0]&&airportMatch(arr)?.airport===destination.codes[0]){
              const legs=p.legs.slice();
              legs[i-1]={...prev,to:dep,detail};
              legs[i]={...l,mode:'飞机',to:arr,travel:null,detail:undefined,buffer:Math.max(l.buffer,90)};
              legs[i+1]={...next,detail,buffer:Math.max(next.buffer,25)};
              add(legs,'改乘飞机','比较同城机场的航班，重新核对两端接驳、值机与落地时间。',[i-1,i+1]);
            }
          }
        }
        const others=(name:string)=>stationNames.filter(n=>n!==name&&stationCity(n)===stationCity(name));
        const starts=start&&a?others(a):[],ends=end&&b?others(b):[];
        function switchStops(dep?:string,arr?:string){
          const legs=p.legs.slice(),changed:number[]=[];
          if(dep){legs[i-1]={...prev,to:dep,detail};changed.push(i-1);}
          legs[i]={...l,to:arr??l.to,travel:null,detail:undefined};
          if(arr){legs[i+1]={...next,detail};changed.push(i+1);}
          add(legs,'改经'+[dep,arr].filter(Boolean).join('、'),'比较同城车站的直达列车，按新站点重新核对接驳。',changed);
        }
        for(const dep of starts)switchStops(dep);
        for(const arr of ends)switchStops(undefined,arr);
        if(starts.length&&ends.length)switchStops(starts[0],ends[0]);
      }
      if(l.mode!=='飞机'||missed&&!bad(i)&&!(next?.mode==='飞机'&&bad(i+1)))continue;
      // Both stations must be internal stops. Do not turn an airport
      // endpoint or an explicit request to fly into a station.
      if(!directOnly&&!namedPort(from)&&!namedPort(l.to)&&!/飞|航班|机票|托运|不乘|除外/.test(q)&&!l.bag&&ride(prev)&&ride(next)&&
        prev.mode!=='机场巴士'&&next.mode!=='机场巴士'&&!fixed(prev)&&!fixed(next)&&!stationary(prev)&&!stationary(next)&&!l.stay&&!l.until){
        const a=railStation(from),b=railStation(l.to);
        if(a&&b&&a!==b){
          const detail='接驳地点已调整，暂按原预留时间估算，请核对路线。';
          const legs=p.legs.slice();
          legs[i-1]={...prev,to:a,detail};
          legs[i]={...l,mode:'高铁',to:b,travel:null,detail:undefined};
          legs[i+1]={...next,detail};
          add(legs,'改乘高铁','按同城车站补查直达高铁，保留原出发地与目的地。',maps?[i-1,i+1]:[]);
        }
      }
      // Only move an intermediate airport inserted by the planner, with a
      // flexible ground ride on the other side. A named airport stays fixed.
      if(!pinnedPort)for(const j of [i-1,i]){
        const stop=p.legs[j],after=p.legs[j+1];
        if(!stop||!after||fixed(stop)||fixed(after)||stop.stay||stop.until||stop.notBefore||!(j===i?ride(after):ride(stop)))continue;
        const port=airportMatch(stop.to)?.airport;
        if(!port||namedPort(stop.to))continue;
        for(const code of otherCityAirports(stop.to).slice(0,2)){
          const name=airportName(code);
          if(airportMatch(name)?.airport!==code)continue;
          const ground=j===i?j+1:j;
          const detail='机场已调整，暂按原预留时间估算，请核对接驳。';
          const legs=p.legs.map((v,k)=>k===j||k===j+1?{...v,to:k===j?name:v.to,detail:k===ground?detail:undefined}:v);
          add(legs,'改经'+name,'比较同城其他机场，接驳时间和费用另行核对。',maps?[ground]:[]);
        }
      }
      if(prev?.mode==='飞机'||next?.mode==='飞机'){
        const port=airportMatch(l.to);
        const city=String(airports[port?.airport??'']?.[0]??'').slice(0,2);
        if(next?.mode==='飞机'&&from!==next.to&&!namedPort(l.to)&&(!city||!q.includes(city))&&!fixed(next)&&!l.stay&&!l.until&&!next.notBefore&&l.bag===next.bag){
          const direct={...next,buffer:l.buffer,notBefore:l.notBefore,detail:undefined,travel:null};
          add([...p.legs.slice(0,i),direct,...p.legs.slice(i+2)],'补查直达航班','跳过未指定的中转机场，保留起降地点。');
          // A broken connection may have no direct flight. Keep the two
          // endpoint airports and try another single-airport connection.
          if(!directOnly)for(const code of hubs(from,next.to)){
            const name=airportName(code);
            if(airportMatch(name)?.airport!==code||port?.city===airportMatch(name)?.city)continue;
            const legs=p.legs.slice();
            legs[i]={...l,to:name,detail:undefined,travel:null};
            legs[i+1]={...next,buffer:Math.max(120,next.buffer),travel:null,detail:undefined};
            add(legs,'改经'+name+'转机','保留起降地点，另查中转机场。请核实行李提取与重新值机。');
          }
        }
        continue;
      }
      if(directOnly)continue;
      for(const code of hubs(from,l.to)){
        const name=airportName(code);
        if(airportMatch(name)?.airport!==code)continue;
        const connect=(leg:PlanLeg):PlanLeg[]=>[
          {...newLeg(name),mode:'飞机',bag:leg.bag,buffer:leg.buffer,notBefore:leg.notBefore},
          {...leg,buffer:Math.max(120,leg.buffer),travel:null,detail:undefined,notBefore:undefined},
        ];
        const advice='各段航班分别查价。分开购票请核实行李提取和中转条件。';
        add(p.legs.flatMap((v,k)=>k===i?connect(v):[v]),'经'+name+'转机',advice);
        // When neither direction is priced, changing just one cannot produce
        // a bookable return. Preserve the stay itself and its checkout anchor.
        const back=p.legs.findIndex((v,k)=>k>i&&v.mode==='飞机'&&v.to===from&&p.legs[k-1].to===l.to);
        if(back>i&&bad(back)&&!fixed(p.legs[back])&&p.legs.slice(i+1,back).some(v=>v.mode==='住宿'&&v.until)){
          add(p.legs.flatMap((v,k)=>k===i||k===back?connect(v):[v]),'往返经'+name+'转机',advice);
        }
      }
    }
  }
  return {extra,queries:[...queries.values()],reason};
}
