import {schedulePlan,ticketMode,type TripPlan} from '../../shared/trip-plan';
import type {TransferQuery,TravelResponse} from '../../shared/trip-services';
import {routeProblem} from './route-recovery';
import {describeRoute,transferFor,type Choice,type Draft} from './service-plans';
import {transferId} from './transfer-queries';
import {allowed,preferenceConflict,rulesFor} from './travel-rules';

// Try a different local mode only on a new, flexible trip. An ambiguous
// pickup needs confirmation, even when the other mode could return a fare.
export function recoverRides(routes:Draft[],choices:Choice[],reply:TravelResponse,question:string,provider?:TransferQuery['provider']){
  const added:Draft[]=[];
  if(!provider||!question||reply.transferIssues?.some(x=>x.blocked)||
    /必须|仅限|只(?:坐|乘|打车)|限定|指定|保留|不要|不坐|不乘|不想|禁止|不打车|打车|出租车|网约车|地铁|公交|巴士|公共交通|自驾/.test(question))return added;
  const seen=new Set(routes.map(r=>JSON.stringify(r.draft.legs.map(l=>[l.mode,l.to]))));
  for(const {draft:p,option} of choices){
    const seed=routes.find(r=>r.option===option);
    if(!seed||seed.accept||p.version||p.legs.some(l=>l.entry)||routeProblem(p))continue;
    const t=schedulePlan(p),changed:number[]=[];
    // A model may split a last mile at an arbitrary station. If the
    // requested landmark is explicit, ask the map for the whole transfer.
    // No intermediate visit or selected pickup may be lost.
    const original=seed.draft.legs,k=original.length-2;
    const stop=original[k],walk=original[k+1];
    const destination=question.normalize('NFKC').match(/(?:再到|再去|接着去)([\p{Script=Han}]{2,30})(?=[,。]|$)/u)?.[1];
    if(k>0&&ticketMode(original[k-1].mode)&&destination&&destination.endsWith(walk.to)&&walk.to.length>=2&&
      !/途[经径]|必须|换乘|停留|顺路|步行/.test(question)&&!question.includes(stop.to.replace(/站$/u,''))&&
      ['地铁','公交'].includes(stop.mode)&&walk.mode==='步行'&&t.rows[k].cost===null&&
      [stop,walk].every(l=>!l.stay&&!l.at&&!l.until&&!l.notBefore&&!l.pickup&&!l.dropoff&&!l.quotes.length&&l.estimate===null)&&
      !reply.transferIssues?.some(x=>x.endpoint==='from'&&x.query.from===original[k-1].to)){
      const legs=[...original.slice(0,k),{...stop,to:destination,mode:'打车' as const,detail:undefined,transfer:undefined,
        travel:(stop.travel??0)+(walk.travel??0),buffer:stop.buffer+walk.buffer}];
      const draft={...seed.draft,legs},key=JSON.stringify(legs.map(l=>[l.mode,l.to]));
      if(!seen.has(key)&&!preferenceConflict(draft)){
        const next=describeRoute(draft,'到站后打车直达');
        next.option.reason='保留指定车站与目的地，按地图重新核对下车后的接驳费用和时间。';
        added.push({...seed,...next,accept:plan=>{
          const result=schedulePlan(plan);
          return !routeProblem(plan,result)&&!result.unknown&&!result.missing&&result.rows[k].mapped;
        }});
        seen.add(key);
        if(added.length>=3)break;
      }
    }
    const legs=original.map((l,i)=>{
      if(!['打车','公交','地铁','机场巴士'].includes(l.mode)||l.at||l.pickup||l.dropoff||l.quotes.length||
        l.estimate!==null||t.rows[i]?.cost!==null||changed.length>=4)return l;
      const query=transferFor(p,i,provider,t.rows[i]);
      if(!query||reply.transferIssues?.some(x=>x.endpoint&&transferId(x.query)===transferId(query)))return l;
      const mode:'公交'|'打车'=l.mode==='打车'?'公交':'打车';
      if(!allowed(mode,rulesFor(p,i)))return l;
      changed.push(i);
      return {...l,mode,detail:undefined,transfer:undefined};
    });
    if(!changed.length)continue;
    const draft:TripPlan={...seed.draft,legs};
    const key=JSON.stringify(legs.map(l=>[l.mode,l.to]));
    if(seen.has(key)||preferenceConflict(draft))continue;
    seen.add(key);
    const terms=changed.map(i=>'第 '+(i+1)+' 段改查'+(legs[i].mode==='打车'?'打车':'公共交通')).join('、');
    const next=describeRoute(draft,'接驳备选 · '+[...new Set(changed.map(i=>legs[i].mode))].join('和'));
    next.option.reason='原接驳缺价，'+terms+'，已按地图结果重算时间和费用。';
    added.push({...seed,...next,accept:plan=>{
      const result=schedulePlan(plan);
      return !routeProblem(plan,result)&&!result.unknown&&result.missing<t.missing&&
        (plan.budget===null||!result.missing)&&changed.every(i=>result.rows[i]?.mapped)&&
        result.rows.every((row,i)=>row.cost!==null||t.rows[i].cost===null);
    }});
    if(added.length>=3)break;
  }
  return added;
}
