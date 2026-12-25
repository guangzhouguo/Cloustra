import type {AgentTaskCardContent} from '../../shared/agent-task.js';

export function boundedCardContent(objective:string,result:string|null,files:AgentTaskCardContent['files']=[]):AgentTaskCardContent{
 let remaining=24000;
 return {objective:objective.slice(0,12000),result:result?.slice(0,800000)??null,files:files.filter(f=>f.after!==null&&/\.(md|markdown|txt|csv)$/i.test(f.path)).slice(0,3).map(f=>{const after=f.after.slice(0,remaining);remaining-=after.length;return {path:f.path.slice(0,500),before:null,after};}).filter(f=>f.after.length>0)};
}

/** Reconstruct only an unambiguous saved write-chain endpoint. No filesystem,
 * process, model, tree verification or ordering assumptions about receipt keys. */
export function savedCardFiles(receipts:{key:string;value:any}[],paths:string[]):AgentTaskCardContent['files']{
 const allowed=new Set(paths),writes=new Map<string,{before:string|null;after:string|null}[]>();
 for(const receipt of receipts){
  if(!receipt.key.startsWith('effect:main:')||receipt.value?.kind!=='write'||receipt.value.state!=='applied'||!Array.isArray(receipt.value.files))continue;
  for(const file of receipt.value.files){
   if(!allowed.has(file.path)||!/\.(md|markdown|txt|csv)$/i.test(file.path)||!(file.before===null||typeof file.before==='string')||!(file.after===null||typeof file.after==='string')||file.before===file.after)continue;
   const list=writes.get(file.path)??[];list.push({before:file.before,after:file.after});writes.set(file.path,list);
  }
 }
 const files:AgentTaskCardContent['files']=[];
 for(const [path,changes] of writes){
  const before=new Set(changes.map(c=>c.before)),ends=[...new Set(changes.map(c=>c.after))].filter(after=>!before.has(after));
  if(ends.length===1&&typeof ends[0]==='string')files.push({path,before:null,after:ends[0]});
 }
 return files;
}
