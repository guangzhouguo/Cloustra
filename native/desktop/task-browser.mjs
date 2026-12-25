import {randomUUID,createHash} from 'node:crypto';
const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);
const exact=(value,keys)=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).every(k=>keys.includes(k));
function validURL(value){const url=new URL(value);if(!['https:','http:'].includes(url.protocol)||url.username||url.password||value.length>8192)throw Error('仅允许 HTTP/HTTPS 网页');return url.href;}
function validate(job){
 if(!uuid(job?.id)||!uuid(job?.taskId))throw Error('无效任务命令');
 if(job.kind==='open'&&exact(job,['id','taskId','kind','url'])){validURL(job.url);return;}
 if(job.kind==='close'&&exact(job,['id','taskId','kind']))return;
 const c=job.command;
 if(job.kind==='command'&&exact(job,['id','taskId','kind','command'])){
  if(c?.kind==='read'&&exact(c,['kind']))return;
  if(c?.kind==='websiteLogin'&&exact(c,['kind','origin','sessionId'])&&uuid(c.sessionId)&&typeof c.origin==='string'&&
    c.origin.length<=2048&&c.origin.startsWith('https://')&&new URL(c.origin).origin===c.origin)return;
  if(c?.kind==='navigate'&&exact(c,['kind','url'])){validURL(c.url);return;}
  if(['click','fill'].includes(c?.kind)&&exact(c,c.kind==='click'?['kind','selector']:['kind','selector','text'])&&typeof c.selector==='string'&&c.selector.length>0&&c.selector.length<=1000&&(c.kind==='click'||typeof c.text==='string'&&c.text.length<=4096))return;
  if(c?.kind==='key'&&exact(c,['kind','key'])&&['Enter','Tab','Escape','Backspace','ArrowDown','ArrowUp'].includes(c.key))return;
 }
 throw Error('不支持的任务命令');
}
// The bridge owns command receipts only. Normal tabs own all presentation.
export class TaskBrowserController {
 constructor({adapter,label='云舱浏览器',onChange=()=>{}}){
  Object.assign(this,{adapter,label,onChange});this.clientId=randomUUID();
  this.tasks=new Set();this.lostTasks=new Set();this.receipts=new Map();this.tail=Promise.resolve();
 }
 state(){
  for(const id of this.tasks){
   try{this.adapter.info(id);}catch(error){if(error.lost){this.lostTasks.add(id);this.tasks.delete(id);}}
  }
  return {lostTasks:[...this.lostTasks].slice(-500),clientId:this.clientId,label:this.label};
 }
 acknowledge(id){const r=this.receipts.get(id);if(r?.done)r.promise=Promise.resolve({id,ok:false,error:'此操作已确认，不重复执行。'});}
 execute(job,admit=()=>{}){
  try{admit();validate(job);}catch(error){return Promise.resolve({id:uuid(job?.id)?job.id:randomUUID(),ok:false,error:error.message});}
  const hash=createHash('sha256').update(JSON.stringify(job)).digest('hex'),old=this.receipts.get(job.id);
  if(old)return old.hash===hash?old.promise:Promise.resolve({id:job.id,ok:false,error:'命令编号内容不一致。'});
  if(this.receipts.size>=4096)return Promise.resolve({id:job.id,ok:false,error:'本次客户端任务记录已满，请结束任务后重新打开浏览器。'});
  const record={hash,done:false,promise:null};
  record.promise=this.tail.catch(()=>{}).then(async()=>{
   try{
    admit();
    let value;
    if(job.kind==='open'){
     if(this.tasks.has(job.taskId))throw Error('网页已存在。');
     await this.adapter.open(job.taskId,job.url);this.tasks.add(job.taskId);this.lostTasks.delete(job.taskId);
    }else{
     if(!this.tasks.has(job.taskId))throw Object.assign(Error('原网页已关闭。'),{lost:true});
     if(job.kind==='command'){
      const result=await this.adapter.execute(job.taskId,job.command,{admit,jobId:job.id});
      if(job.command.kind==='read')value=result;
     }
     else if(job.kind==='close'){await this.adapter.close(job.taskId);this.tasks.delete(job.taskId);}
    }
    admit();this.onChange();return {id:job.id,ok:true,...(job.kind!=='close'?{info:this.adapter.info(job.taskId)}:{}),...(value!==undefined?{value}:{})};
   }catch(error){
    if(job.command?.kind==='websiteLogin')return {id:job.id,ok:false,error:'请本人在原设备核对登录页和网页密码授权。'};
    return {id:job.id,ok:false,error:'任务操作未完成：'+String(error.lost?'原任务标签已关闭。':error.message).slice(0,450),...(error.lost?{lost:true}:{})};
   }
   finally{record.done=true;}
  });this.receipts.set(job.id,record);this.tail=record.promise;return record.promise;
 }
}
