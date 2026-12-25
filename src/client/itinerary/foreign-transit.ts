import {airportMatch} from '../../shared/trip-airports';
import {airportStationAccess,exactForeignFare} from '../../shared/foreign-rides';
import type {PlanLeg,TripPlan} from '../../shared/trip-plan';

const fixed=(l:PlanLeg)=>!!(l.entry||l.at||l.notBefore||l.until||l.ticket||l.hotel||l.transfer||l.estimate!==null||l.quotes.length||l.pickup||l.dropoff);

// Airport express trains are local transfers, not mainland national-rail
// inventory. Only normalize a known airport-station pair in an unbooked
// draft. Preserve airport procedures and walks to the station as buffers.
export function normalizeForeignTransit(p:TripPlan,text:string):TripPlan{
  if(p.version||p.legs.some(l=>l.entry)||/高铁|动车|新干线|特急|特快车次|指定|不坐|不要|禁止|(?<!东)京成|慢车|地铁|只坐|巴士|大巴|Rapi[:：]?t|Skyliner|\d+号(?:列车|车次)?|[A-Z]{1,2}\d{2,5}/iu.test(text.replace(/\d+月\d+号/g,'')))return p;
  const legs=p.legs.slice();
  let changed=false;
  for(let i=legs.length-1;i>=0;i--){
    const l=legs[i];
    if(!['高铁','火车','其他'].includes(l.mode)||fixed(l))continue;
    const prev=legs[i-1],before=i>1?legs[i-2].to:p.origin;
    const walk=prev?.mode==='步行'&&!fixed(prev)&&!prev.stay&&airportStationAccess(before,prev.to);
    const from=walk?before:prev?.to??p.origin;
    const match=exactForeignFare({from,to:l.to,date:p.date,time:'12:00'});
    if(!match||match.row.kind!=='rail')continue;
    if(airportMatch(from)?.airport==='KIX'){
      // A model may explicitly warn against the limited express while
      // describing an ordinary Airport Express transfer.
      const detail=(l.detail??'').normalize('NFKC')
        .replace(/(?:不要|切勿|避免|不能)(?:误)?(?:乘坐|搭乘|坐|乘)\s*(?:JR\s*(?:列车|电车)?(?:或|和|、)?\s*)?(?:需另购特急券的)?(?:特急\s*)?Rapi:?t(?:特急)?(?=[,。;！!]|$)/giu,'')
        .replace(/(?:无需|不必|不含)(?:乘坐|搭乘|购买)?\s*(?:特急\s*)?Rapi:?t/giu,'');
      if(/特急|Rapi:?t|HARUKA|はるか|JR|关空快速|指定席/iu.test(text+' '+detail))continue;
    }
    if(l.mode==='其他'&&!/机场(?:快线|急行)|空港急行|成田特快|南海电铁|机场铁路|公共交通|火车|轨道交通/.test(text))continue;
    const buffer=l.buffer+(walk?prev.buffer+(prev.travel??20):0);
    if(buffer>1440)continue;
    legs.splice(walk?i-1:i,walk?2:1,{...l,mode:'公交',buffer,travel:match.minutes,
      detail:match.row.label+' · 按机场铁路站间参考用时估算，需另核站内步行、候车时间和班次。'});
    if(walk)i--;
    changed=true;
  }
  return changed?{...p,legs}:p;
}
