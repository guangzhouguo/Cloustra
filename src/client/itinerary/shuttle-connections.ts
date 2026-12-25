import {airportMatch} from '../../shared/trip-airports';
import type {PlanLeg,TripPlan} from '../../shared/trip-plan';
import {newLeg} from './planning';
import {allowed,rulesFor} from './travel-rules';

// https://www.xizang.gov.cn/zmhd/hygq/202602/t20260210_524341.html
// https://www.csair.com/h5/cn/guonei/Lhasa/1altgbqdve9dh.shtml
const terminal='拉萨市城关区娘热路1号民航售票处';

function connection(p:TripPlan,i:number,to:string):PlanLeg{
  const rules=rulesFor(p,i);
  const choices=rules.preferred?.includes('公交')?['公交','打车'] as const:['打车','公交'] as const;
  const mode=choices.find(m=>allowed(m,rules))??'其他';
  const travel=mode==='打车'?30:45;
  const detail=mode==='其他'?'机场巴士不到酒店，当前偏好未允许打车或公交，请指定接驳方式。':
    '民航售票处与酒店之间暂留 '+travel+' 分钟，按实际酒店位置另核时间和费用。';
  // Keep the hotel side adjacent to the stay so transferFor can substitute
  // the selected branch, including when a different hotel is selected later.
  return {...newLeg(to),mode,travel,detail};
}

// Only expand the unpriced hotel connection in freshly generated LXA drafts.
// Keep the airport buffers and the fare on the published bus interval alone.
export function completeShuttles(p:TripPlan):TripPlan{
  if(p.version||p.legs.some(l=>l.entry||l.ticket||l.hotel||l.transfer||l.quotes.length||l.at||
    l.notBefore||l.pickup||l.dropoff||l.charges||l.estimate!==null&&
    (l.mode!=='机场巴士'||l.estimate!==30*p.people||!l.detail?.startsWith('拉萨机场大巴 · '))))return p;
  const legs=p.legs.flatMap((l,i)=>{
    if(l.mode!=='机场巴士'||l.travel!==90||l.estimate===null||l.stay||l.until||l.optional)return [l];
    const prev=p.legs[i-1],next=p.legs[i+1];
    const outward=prev?.mode==='飞机'&&airportMatch(prev.to)?.airport==='LXA'&&l.to===next?.to;
    const returning=next?.mode==='飞机'&&airportMatch(l.to)?.airport==='LXA';
    if(!outward&&!returning)return [l];
    const stay=outward?next:prev;
    if(stay?.mode!=='住宿'||stay.lodging?.city!=='拉萨'||stay.to!=='拉萨市区酒店')return [l];
    const detail='拉萨机场大巴 · '+(outward?'机场 T3 5号门外至民航售票处，按进港航班发车。':
      '娘热路1号至机场，首班 04:45，末班 19:30。')+'车程约 70 分钟，另留 20 分钟候车，按每人 30 元估算。请核实当日班次。';
    return outward?[{...l,to:terminal,detail},connection(p,i,stay.to)]:
      [connection(p,i,terminal),{...l,detail}];
  });
  return legs.length===p.legs.length||legs.length>16?p:{...p,legs};
}
