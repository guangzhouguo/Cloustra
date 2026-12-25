import {normalizedCookie,cookieKey,fingerprint,reconcileCookie,checkedSnapshot} from './cookies.mjs';

/** Replica cookies live in a dedicated target Session, never the local Session. */
export class CookieReplica {
 constructor({cookies,request,onState=()=>{},onFailure=()=>{}}){Object.assign(this,{cookies,request,onState,onFailure});this.ready=false;this.closed=false;this.generation=0;this.entries=new Map();this.jobs=new Set();this.epoch=null;this.version=0;this.queue=Promise.resolve();this.outgoing=Promise.resolve();this.buffer=[];
  this.changed=(_e,raw,cause,removed)=>{
   if(!this.ready||this.closed||removed&&cause==='overwrite')return;
   try{const c=normalizedCookie(raw),key=cookieKey(c),cookie=removed?null:c,current=this.entries.get(key);if(fingerprint(current?.cookie??null)===fingerprint(cookie))return;
    if(this.jobs.size>=1024)throw Error('网站登录更新过多');
    const generation=this.generation,epoch=this.epoch,job={key,cookie,base:current?.revision??0};this.jobs.add(job);
    const work=this.outgoing.catch(()=>{}).then(async()=>{try{
     if(this.closed||!this.ready||generation!==this.generation||!this.jobs.has(job))return;
     const result=await this.request({type:'write',epoch,...job});if(generation!==this.generation||this.closed)return;
     // Deltas precede their reply on this ordered channel. Keep the job present
     // until those deltas apply, so an acknowledged write cannot echo itself.
     await this.queue;
     if(result.accepted){for(const next of this.jobs)if(next!==job&&next.key===key&&next.base===job.base)next.base=result.entry.revision;}
     else {this.jobs.clear();const apply=this.queue.catch(()=>{}).then(async()=>{if(generation!==this.generation||this.closed)return;await this.apply({type:'reset'});});this.queue=apply;await apply;}
    }finally{this.jobs.delete(job);}});
    this.outgoing=work;void work.catch(error=>{if(generation===this.generation&&!this.closed)return this.fail({clear:!error.syncTransport});}).catch(()=>{});
   }catch{void this.fail().catch(()=>{});}
  };cookies.on('changed',this.changed);
 }
 state(ready){this.ready=ready;this.onState(ready);}
 async install(raw){
  const snapshot=checkedSnapshot(raw);this.state(false);
  const entries=new Map(snapshot.entries.map(e=>[e.key,e]));this.entries=entries;this.epoch=snapshot.epoch;this.version=snapshot.version;
  const existing=(await this.cookies.get({})).map(normalizedCookie);
  for(const c of existing)if(!entries.get(cookieKey(c))?.cookie)await reconcileCookie(this.cookies,cookieKey(c),null);
  for(const e of entries.values())if(e.cookie&&fingerprint(existing.find(c=>cookieKey(c)===e.key)??null)!==fingerprint(e.cookie))await reconcileCookie(this.cookies,e.key,e.cookie);
 }
 async start(){
  const generation=++this.generation;this.jobs.clear();this.state(false);this.buffer=[];
  const snapshot=await this.request({type:'snapshot'});if(this.closed||generation!==this.generation)return;
  const work=this.queue.catch(()=>{}).then(async()=>{if(this.closed||generation!==this.generation)return;await this.install(snapshot);if(generation!==this.generation||this.closed)return;const buffered=this.buffer;this.buffer=null;for(const delta of buffered)await this.apply(delta);if(generation===this.generation&&!this.closed)this.state(true);});this.queue=work;await work;
 }
 receive(delta){if(this.closed)return;if(this.buffer){this.buffer.push(delta);if(this.buffer.length>10000)void this.fail().catch(()=>{});return;}const generation=this.generation,work=this.queue.catch(()=>{}).then(()=>generation===this.generation?this.apply(delta):undefined);this.queue=work;void work.catch(error=>{if(generation===this.generation&&!this.closed)return this.fail({clear:!error.syncTransport});}).catch(()=>{});}
 async apply(delta){
  if(this.closed)return;if(delta.type==='unavailable')throw Error('主机网站会话不可用');
  if(delta.type==='reset'||delta.epoch!==this.epoch||delta.version>this.version+1){const generation=this.generation;this.state(false);this.buffer=[];const snapshot=await this.request({type:'snapshot'});if(generation!==this.generation||this.closed)return;await this.install(snapshot);if(generation!==this.generation||this.closed)return;const buffered=this.buffer;this.buffer=null;for(const change of buffered)await this.apply(change);if(generation===this.generation&&!this.closed)this.state(true);return;}
  if(!Number.isSafeInteger(delta.version)||delta.version<=this.version)return;
  const e={key:delta.key,cookie:delta.cookie,revision:delta.revision};checkedSnapshot({epoch:delta.epoch,version:delta.version,entries:[e]});this.entries.set(e.key,e);this.version=delta.version;
  const pending=[...this.jobs].filter(j=>j.key===e.key),own=pending.some(j=>fingerprint(j.cookie)===fingerprint(e.cookie));
  if(own)return; // The native jar already holds this write or its newer successor.
  for(const job of pending)this.jobs.delete(job); // A host logout/other writer wins.
  await reconcileCookie(this.cookies,e.key,e.cookie);
 }
 async invalidate({clear=true}={}){++this.generation;this.jobs.clear();this.state(false);this.buffer=[];const work=this.queue.catch(()=>{}).then(async()=>{if(clear)for(const cookie of await this.cookies.get({}))await reconcileCookie(this.cookies,cookieKey(normalizedCookie(cookie)),null);this.entries.clear();this.epoch=null;this.version=0;});this.queue=work;return work;}
 async fail({clear=true}={}){this.onFailure({clear});await this.invalidate({clear});}
 async idle(){for(let i=0;i<3;i++){await this.outgoing;await this.queue;}}
 async flush(){
  if(!this.ready||this.closed)throw Error('主机登录同步未就绪');const generation=this.generation,epoch=this.epoch;
  for(let i=0;i<10;i++){
   await this.outgoing;await this.queue;
   if(!this.ready||this.closed||this.generation!==generation||this.epoch!==epoch)throw Error('主机登录同步已变化，请重新核对');
   if(this.jobs.size)continue;
   const checked=await this.request({type:'check'});await this.queue;
   if(!this.ready||this.closed||this.generation!==generation||checked.epoch!==epoch)throw Error('主机登录同步已中断');
   if(!this.jobs.size&&checked.version===this.version)return;
  }
  throw Error('登录状态仍在同步，请稍后再完成');
 }
 close(){if(this.closed)return;this.closed=true;++this.generation;this.state(false);this.cookies.removeListener('changed',this.changed);this.entries.clear();}
}
