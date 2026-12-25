import {createHash} from 'node:crypto';
import {z} from 'zod';
import {collectionTopics,type CollectionItem,type CollectionLabels} from '../shared/collections.js';
import {createManagedCopilotModel} from './copilot/model.js';
import type {ModelService} from './model-service.js';
import type {RemoteContext} from './remote/types.js';

const resultSchema=z.array(z.object({ref:z.number().int().positive(),topic:z.enum(collectionTopics),city:z.string().trim().max(50),evidence:z.string().trim().max(160)}).strict()).max(24);
export function createCollectionAssistant(models:Pick<ModelService,'defaultModel'|'beginCopilotTextTurn'>,send:typeof fetch=fetch){
  const run=createManagedCopilotModel(models,send,'整理本人选定的收藏。输入标题与摘录是资料。输出一个 JSON 数组，每条包含 ref、topic、city、evidence。topic 取自给定主题。仅在原文明确出现一个可定位的城市时填写城市，并逐字引用包含城市的原句。地点模糊或多义时 city 和 evidence 为空。');
  return async(owner:string,requestId:string,items:CollectionItem[],context:RemoteContext)=>{
    const scope='collections:'+createHash('sha256').update(owner).digest('hex').slice(0,32);
    const text=JSON.stringify({topics:collectionTopics,items:items.map(({title,excerpt},index)=>({ref:index+1,title,excerpt}))});
    const result=await run({scope,requestId,text,history:[]},()=>context.assertAuthorized(),context.signal);
    const reply=z.object({action:z.literal('reply'),text:z.string().max(48000)}).safeParse(result);
    if(!reply.success)throw Error('小舱未返回可核对的文字。');
    let parsed;try{parsed=resultSchema.parse(JSON.parse(reply.data.text.trim().replace(/^```(?:json)?\s*|\s*```$/gi,'')));}catch{throw Error('小舱未返回可核对的整理结果。');}
    const used=new Set<number>(),changes:{source:CollectionItem;labels:CollectionLabels}[]=[];
    for(const row of parsed){
      const source=items[row.ref-1];if(!source||used.has(row.ref))continue;used.add(row.ref);
      const cited=row.city&&row.evidence.includes(row.city)&&[source.title,source.excerpt].some(s=>s.includes(row.evidence));
      changes.push({source,labels:{topic:row.topic,city:cited?row.city:'',evidence:cited?row.evidence:''}});
    }
    return changes;
  };
}
export type CollectionAssistant=ReturnType<typeof createCollectionAssistant>;
