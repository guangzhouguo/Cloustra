import {uiText} from '../language';
import type {ProviderIssue,ProviderResult} from '../../shared/trip-links';

const issues:Record<ProviderIssue,string>={
  limited:'查询受限，稍后再试',denied:'访问被拒，请核对授权',timeout:'超时，稍后重查',busy:'查询繁忙，稍后重查',
  station:'未识别车站，请填写完整站名',date:'日期未核实，请在原站核对',terminal:'未匹配指定航站楼',
  invalid:'结果未通过核对',overCap:'超出每晚限价',
};
function providerLabel({name,count,priced,failed,issue,references=0}:ProviderResult){
  if(issue&&Object.hasOwn(issues,issue))return issues[issue];
  if(failed)return '暂不可用，可在原站核对';
  if(references)return (priced>references?(priced-references)+' 条整段房价，':'')+references+' 条参考起价';
  if(priced)return priced+' 条有价';
  if(!count)return '暂无合适报价';
  if(name==='Aviasales')return '仅历史参考价';
  if(name==='LCCjp')return '仅日元报价，汇率待核';
  return '仅时刻，票价待核';
}

export function TravelSources({providers}:{providers?:ProviderResult[]}){
  if(!providers?.length)return null;
  return <div className="tc-providers" aria-label={uiText('查价来源')}>
    {providers.map(p=><span key={p.name} className={p.priced>(p.references??0)?'tc-priced':''}>
      {p.name} · {providerLabel(p)}
    </span>)}
  </div>;
}
