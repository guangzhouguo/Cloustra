import {afterEach,expect,it} from 'vitest';
import {randomUUID} from 'node:crypto';
import {PhoneDevices,type PlanPhoneTurn} from '../src/server/phone-devices';
import {appCatalog,deskChange} from '../src/server/phone-apps';
import {isAllowedPublicRequest} from '../src/server/public-policy';

const cleanup:PhoneDevices[]=[];
afterEach(()=>{while(cleanup.length)cleanup.pop()!.close();});
const one={id:'demo.a',name:'淘宝',version:'1',stamp:'42'};
const two={...one,id:'demo.b',name:'京东'};
const railway={...one,id:'com.MobileTicket',name:'铁路 12306'};
const calendar={...one,id:'demo.calendar',name:'日历',calendar:true};
const catalog={apps:[one,two,railway,calendar],summaries:true,rail:true};
function setup(plan:PlanPhoneTurn=async()=>({action:'reply',reply:'帮助'})){
 let now=Date.now();
 const db=new PhoneDevices(':memory:',plan,()=>now);cleanup.push(db);
 const account=randomUUID(),id=randomUUID(),proof='a'.repeat(64),auth={accountId:account,sessionId:randomUUID()};
 const info={id,name:'手机',proof};
 db.enroll(auth,info);
 const sync=(data:Parameters<typeof db.catalog>[3]=catalog)=>db.catalog(auth,id,proof,data);
 const view=()=>db.view(account,id);
 const grant=(app=one,access:'none'|'open'|'summary'|'both'='both',revision=view().desk.revision)=>
  db.configure(account,id,{type:'access',id:app.id,access,revision});
 const send=(message:string,target?:string,request=randomUUID())=>{db.submit(account,id,request,message,target);return request;};
 const receipt=(request:string,text:string)=>db.receipt(auth,id,proof,request,true,text);
 return {db,account,id,proof,auth,info,sync,view,grant,send,receipt,poll:()=>db.poll(auth,id,proof),advance:(n:number)=>now+=n};
}
it('enforces phone-side consent, paired session, catalog bounds and a narrow public API',()=>{
 const f=setup();
 expect(()=>f.send('打开淘宝')).toThrow(/共享/);
 expect(()=>f.db.catalog({...f.auth,sessionId:randomUUID()},f.id,f.proof,catalog)).toThrow();
 expect(()=>f.db.catalog(f.auth,f.id,'b'.repeat(64),catalog)).toThrow();
 expect(()=>f.db.configure('other',f.id,{type:'refresh'})).toThrow();
 expect(appCatalog.safeParse({...catalog,apps:[one,one]}).success).toBe(false);
 expect(deskChange.safeParse({type:'access',id:one.id,access:'anything',revision:randomUUID()}).success).toBe(false);
 for(const route of ['catalog','desk']){
  const path='/api/phone-devices/'+f.id+'/'+route;
  expect(isAllowedPublicRequest('POST',path)).toBe(true);
  expect(isAllowedPublicRequest('GET',path)).toBe(false);
 }
 f.sync();
 expect(f.db.view(f.account,f.id,f.view().desk.revision).desk).not.toHaveProperty('apps');
 expect(()=>f.send('打开淘宝')).toThrow(/授权/);
 expect(()=>f.send('查京东通知')).toThrow(/授权/);
 f.db.configure(f.account,f.id,{type:'refresh'});expect(f.db.deskHint(f.account,f.id).refresh).toBe(true);
 f.sync();expect(f.db.deskHint(f.account,f.id).refresh).toBe(false);
 f.grant(one,'open');
 expect(()=>f.send('查淘宝通知')).toThrow();
 f.sync(null);
 expect(f.view().desk).toMatchObject({shared:false,apps:[]});
});
it('scopes grants to one installation and cancels held, stale or re-paired commands',()=>{
 const f=setup();f.sync();
 const rev=f.view().desk.revision;f.grant();
 expect(()=>f.grant(two,'open',rev)).toThrow(/刷新/);
 const id=f.send('打开淘宝');
 expect(f.poll()).toMatchObject({id,action:'app_open',targets:[one]});
 expect(f.poll()).toMatchObject({id});
 f.grant(one,'none');expect(f.poll()).toBeNull();
 expect(()=>f.receipt(id,'ok')).toThrow();
 f.grant();f.send('点击 搜索',one.id);
 expect(f.poll()).toMatchObject({action:'app_tap',label:'搜索',targets:[one]});
 f.db.configure(f.account,f.id,{type:'hold',held:true});expect(f.poll()).toBeNull();
 expect(()=>f.send('查手机电量')).toThrow(/暂停/);
 f.db.configure(f.account,f.id,{type:'hold',held:false});
 f.sync({...catalog,apps:[{...one,stamp:'43'}]});expect(()=>f.send('打开淘宝')).toThrow();
 f.grant();f.db.enroll({...f.auth,sessionId:randomUUID()},f.info);
 expect(f.view().desk).toMatchObject({shared:false});
});
it('rejects ambiguous names, mixed targets, cross-scope retries and late receipts',()=>{
 const f=setup();f.sync({...catalog,apps:[one,{...two,name:one.name}]});f.grant();
 expect(()=>f.send('打开淘宝')).toThrow(/同名/);
 const id=f.send('打开',one.id);
 expect(()=>f.send('打开',two.id,id)).toThrow();
 expect(f.poll()).toMatchObject({id,targets:[one]});
 f.advance(181000);expect(()=>f.receipt(id,'ok')).toThrow();expect(f.poll()).toBeNull();
 f.sync();expect(()=>f.send('打开淘宝',two.id)).toThrow();
});
it('limits grouped summaries and does not attach device output to a model turn',async()=>{
 let seen='';const f=setup(async(_msg,history)=>{seen=history;return {action:'reply',reply:'已回复'};});
 f.sync();f.grant();f.grant(railway,'summary');
 expect(()=>f.send('查询淘宝和京东的物流')).toThrow();
 const id=f.send('汇总快递');expect(f.poll()).toMatchObject({action:'app_summary',targets:[one]});
 f.receipt(id,'PRIVATE-FIXTURE');f.grant(two,'summary');
 const both=f.send('查看淘宝和京东的快递');
 expect(f.poll()).toMatchObject({targets:[one,two]});f.receipt(both,'PRIVATE-FIXTURE');
 f.send('有什么功能');await new Promise(done=>setTimeout(done,0));
 expect(seen).toBe('');expect(f.view().messages.at(-1)?.reply).toBe('已回复');
});
it('binds the calendar preview to a validated recent rail receipt and a separately allowed calendar',()=>{
 const f=setup();f.sync();f.grant(railway,'summary');
 const source=f.send('把我明天的高铁加到日历');
 expect(f.poll()).toMatchObject({action:'app_train',targets:[railway],tomorrow:true});
 const event={train:'G123',origin:'上海虹桥',destination:'杭州东',departure:Date.now()+86400000};
 expect(()=>f.receipt(source,'invalid')).toThrow();
 expect(()=>f.receipt(source,JSON.stringify({...event,passenger:'private'}))).toThrow();
 f.receipt(source,JSON.stringify(event));
 expect(f.view().messages[0].event).toEqual(event);
 const id=randomUUID(),draft=(target:string,request=id)=>f.db.submit(f.account,f.id,request,'预填日历',target,{source,lead:30});
 expect(()=>draft(calendar.id)).toThrow();
 f.grant(one);f.grant(calendar,'open');
 expect(()=>draft(one.id)).toThrow();
 draft(calendar.id);draft(calendar.id);
 expect(f.poll()).toMatchObject({action:'app_calendar',targets:[calendar],event,lead:30,source});
 f.receipt(id,'日历草稿已交给系统');
 expect(()=>draft(calendar.id,randomUUID())).toThrow(/提交过/);
 f.advance(601000);expect(()=>draft(calendar.id,randomUUID())).toThrow(/重新查询/);
});
it('withholds a rail preview for a different requested destination or date',()=>{
 const f=setup();f.sync();f.grant(railway,'summary');
 for(const [destination,days] of [['南京南',1],['杭州东',2]] as const){
  const request=f.send('查明天去杭州的高铁');expect(f.poll()).toMatchObject({tomorrow:true,destination:'杭州'});
  f.receipt(request,JSON.stringify({train:'G221',origin:'上海虹桥',destination,departure:Date.now()+days*86400000}));
  expect(f.view().messages.at(-1)).toMatchObject({state:'failed',event:undefined});
 }
});
it('resolves a planner app name only in the current turn, with a live grant',async()=>{
 const f=setup(async()=>({action:'app_open',reply:'淘宝'}));f.sync();f.grant();
 const tick=()=>new Promise(resolve=>setTimeout(resolve,0));
 f.send('请调起上次那个软件');await tick();expect(f.poll()).toBeNull();
 const request=f.send('我想进入淘宝看看');await tick();
 expect(f.poll()).toMatchObject({id:request,action:'app_open',targets:[one]});
 f.receipt(request,'已请求打开');
 f.grant(one,'none');f.send('我想进入淘宝看看');await tick();
 expect(f.poll()).toBeNull();expect(f.view().messages.at(-1)?.state).toBe('failed');
});
