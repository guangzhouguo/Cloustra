import {randomUUID} from 'node:crypto';
import {normalizedCookie,cookieKey,fingerprint,reconcileCookie,checkedSnapshot,SESSION_COOKIES} from './cookies.mjs';

/** Only the host's own Electron website Session supplies this authority. */
export class CookieAuthority {
 constructor({cookies}){this.cookies=cookies;this.epoch=randomUUID();this.version=0;this.entries=new Map();this.listeners=new Set();this.queue=Promise.resolve();this.closed=false;this.initial=[];this.error=null;
  this.changed=(_event,cookie,cause,removed)=>{if(removed&&cause==='overwrite')return;try{const c=normalizedCookie(cookie);if(this.initial)this.initial.push([c,removed]);else this.record(c,removed);}catch{this.error=Error('主机网站登录资料暂不能同步');this.emit({type:'unavailable'});}};
 }
 async start(){this.cookies.on('changed',this.changed);try{const values=await this.cookies.get({});for(const value of values){const cookie=normalizedCookie(value);this.entries.set(cookieKey(cookie),{key:cookieKey(cookie),cookie,revision:0});}const initial=this.initial;this.initial=null;for(const [cookie,removed]of initial)this.record(cookie,removed);await this.snapshot();}catch(error){this.close();throw error;}}
 onChange(fn){this.listeners.add(fn);return()=>this.listeners.delete(fn);}
 emit(delta){for(const fn of this.listeners)fn(delta);}
 record(cookie,removed){
  const key=cookieKey(cookie),value=removed?null:cookie,previous=this.entries.get(key);
  if(fingerprint(previous?.cookie??null)===fingerprint(value))return;
  const entry={key,cookie:value,revision:++this.version};this.entries.set(key,entry);
  if(this.entries.size>SESSION_COOKIES){
   // Retire tombstones with a new epoch, so old writes can never be reused.
   this.epoch=randomUUID();this.version=0;this.entries=new Map([...this.entries].filter(([,e])=>e.cookie!==null).map(([k,e])=>[k,{...e,revision:0}]));
   if(this.entries.size>SESSION_COOKIES){this.error=Error('主机网站登录资料过多');this.emit({type:'unavailable'});}else this.emit({type:'reset',epoch:this.epoch});return;
  }
  this.emit({type:'delta',epoch:this.epoch,version:this.version,...entry});
 }
 async snapshot(){if(this.closed||this.error)throw Error('主机网站会话暂不可用');return structuredClone(checkedSnapshot({epoch:this.epoch,version:this.version,entries:[...this.entries.values()]}));}
 write(request){
  const work=this.queue.catch(()=>{}).then(async()=>{
   if(this.closed||this.error)throw Error('主机网站会话暂不可用');
   const {key,base,epoch}=request;if(typeof key!=='string'||key.length>12500||!Number.isSafeInteger(base)||base<0)throw Error('网站会话更新无效');
   const cookie=request.cookie===null?null:normalizedCookie(request.cookie);if(cookie!==null&&cookieKey(cookie)!==key)throw Error('网站会话范围不匹配');
   const current=this.entries.get(key)??{key,cookie:null,revision:0};
   if(epoch!==this.epoch||base!==current.revision)return {accepted:false,...await this.snapshot()};
   await reconcileCookie(this.cookies,key,cookie);
   // Observe actual storage, including browser normalization and local changes.
   const actual=(await this.cookies.get({})).map(normalizedCookie).find(c=>cookieKey(c)===key);
   if(actual)this.record(actual,false);else if(current.cookie)this.record(current.cookie,true);else if(cookie)this.record(cookie,true);
   return {accepted:true,epoch:this.epoch,version:this.version,entry:structuredClone(this.entries.get(key)??{key,cookie:null,revision:0})};
  });this.queue=work;return work;
 }
 close(){if(this.closed)return;this.closed=true;this.cookies.removeListener('changed',this.changed);this.listeners.clear();this.entries.clear();}
}
