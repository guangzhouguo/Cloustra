import {interfaceLanguage, uiText} from './language';
import type {TokenBreakdown as Counts} from '../shared/token-breakdown';
export function TokenBreakdown({value}:{value?:Counts}) {
  if(!value)return <p className="orchestration-muted">{uiText('缓存分类尚未记录，不能按零计算。')}</p>;
  const display=(v:number|null)=>v===null?'未知或不完整':v.toLocaleString(interfaceLanguage());
  return <div className="agent-cost-summary" aria-label={uiText('Token 分类')}>
    <div><span>{uiText('非缓存输入 token')}</span><strong>{display(value.uncachedInputTokens)}</strong></div>
    <div><span>{uiText('缓存输入 token')}</span><strong>{display(value.cachedInputTokens)}</strong></div>
    <div><span>{uiText('输出 token')}</span><strong>{display(value.outputTokens)}</strong></div>
    <p>{uiText('总量 = 非缓存输入 + 缓存输入 + 输出。缓存属于输入，推理属于输出，不重复相加；token 不等于账单费用或订阅额度。')}</p>
  </div>;
}
