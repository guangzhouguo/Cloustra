import {afterEach,describe,expect,it} from 'vitest';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';import {randomUUID} from 'node:crypto';
import {HumanBrowserService} from '../src/server/browser/human/service.js';
const folders:string[]=[],services:HumanBrowserService[]=[];const id=()=>randomUUID();
function fixture(){const directory=mkdtempSync(join(tmpdir(),'human-handoff-'));folders.push(directory);let release=()=>{},hold=false,contents='initial',began=()=>{};const started=new Promise<void>(resolve=>began=resolve),clientId=id();
 const runtime={clientId,info:()=>({pageId:'page-1',epoch:'page-epoch',origin:'https://example.com',pages:[{id:'page-1',origin:'https://example.com'}]}),act:async()=>{began();if(hold)await new Promise<void>(resolve=>release=resolve);contents='changed';},read:async()=>({text:contents}),close:async()=>{},alive:()=>true};
 const service=new HumanBrowserService({directory,pages:{returnRevision:0,homePage:pageId=>({id:pageId,away:false,transferring:false,lastReturn:undefined})},factory:async()=>runtime});services.push(service);return {service,runtime,directory,clientId,started,open:()=>service.open({requestId:id(),label:'Task',url:'https://example.com'}),hold:()=>hold=true,release:()=>release(),human:()=>contents='human complete'};}
afterEach(async()=>{await Promise.all(services.splice(0).map(s=>s.close()));for(const f of folders.splice(0))rmSync(f,{recursive:true,force:true});});
it('returns an explicit action receipt over the private CLI protocol',async()=>{const f=fixture(),t=await f.open();expect(await f.service.agent(t.taskId,t.taskToken,{kind:'click',selector:'button'})).toEqual({applied:true});});
it('does not create another native tab after an uncertain open with the same request ID',async()=>{const f=fixture();let opens=0;const service=new HumanBrowserService({directory:join(f.directory,'uncertain'),factory:async()=>{opens++;throw Error('connection lost after opening');}});services.push(service);const input={requestId:id(),label:'Task',url:'https://example.com'};await expect(service.open(input)).rejects.toThrow();await expect(service.open(input)).rejects.toThrow();expect(opens).toBe(1);});

it('links the current session to a directory page without claim, polling approval or an extra read',async()=>{
 const f=fixture(),sessionId=id();
 const t=await f.service.open({sessionId,label:'控制台',url:'https://example.com/?private=1',requestId:id()});
 const {taskId,taskToken}=t;
 expect(f.service.list()).toEqual([{id:'page-1',sessionId,label:'控制台'}]);
 expect(()=>f.service.status(taskId,id())).toThrow(/权限/);
 expect(f.service.requestHuman(taskId,taskToken,id()).available).toBe(true);
 f.runtime.read=async()=>{throw Error('unexpected read');};
 expect(await f.service.agent(taskId,taskToken,{kind:'click',selector:'button'})).toEqual({applied:true});
 expect(readFileSync(join(f.directory,'state.json'),'utf8')).not.toContain('private=1');
 await f.service.closeTask(taskId,taskToken);expect(f.service.list()).toEqual([]);
});

it('retires a returned prompt even when both transfers finish between directory pushes',async()=>{
 const {PageRegistry}=await import('../src/server/native-browser/page-registry.js');
 const registry=new PageRegistry(),f=fixture(),sessionId=id(),url='https://example.test/';
 let loseRelease=false,changes=0;
 const connect=(key:string,host:boolean)=>registry.connect(key,{host,name:key,authorized:()=>true,call:async command=>{
  if(command.kind==='export')return {url,entries:[{url,title:'A'}],index:0,revision:1};
  if(command.kind==='prepare')return {id:host?'back':'copy',revision:1};
  if(command.kind==='prepared')return {ready:true};
  if(command.kind==='release'){if(loseRelease)throw Error('offline');return {closed:true};}
  return {};
 }});
 const host=connect('host',true),air=connect('air',false);
 const tab=(id:string)=>({id,title:'A',url,kind:'native',profile:'daily',revision:1});
 registry.register(host,[tab('page-1'),tab('other')]);registry.register(air,[]);
 let count=0;
 const service=new HumanBrowserService({directory:join(f.directory,'returns'),pages:registry,onChange:()=>changes++,
  factory:async()=>++count===1?f.runtime:{...f.runtime,info:()=>({...f.runtime.info(),pageId:'other'})}});
 services.push(service);
 const open=()=>service.open({sessionId,label:'控制台',url,requestId:id()});
 const {taskId,taskToken}=await open();await open();
 const page=registry.homePage('page-1')!.id,other=registry.homePage('other')!.id;
 const ids=()=>service.list().map(item=>item.id);
 const first=id();
 service.requestHuman(taskId,taskToken,first);service.directoryChanged();
 const before=changes;
 await registry.take(air,page);
 expect(service.status(taskId,taskToken).away).toBe(true);
 await registry.send(air,page,air.publicId,'origin');
 service.directoryChanged();
 expect(changes).toBeGreaterThan(before);
 expect(ids()).toEqual([other]);
 registry.register(host,[tab('back'),tab('other')]);
 expect(ids()).toEqual([other]);
 expect(service.status(taskId,taskToken).available).toBe(true);
 expect(await service.agent(taskId,taskToken,{kind:'read'})).toEqual({text:'initial'});
 service.requestHuman(taskId,taskToken,first);
 expect(ids()).toEqual([other]);
 service.requestHuman(taskId,taskToken,id());
 expect(ids()).toEqual([other,page]);
 await registry.take(air,page);
 loseRelease=true;
 expect((await registry.take(host,page)).state).toBe('uncertain');
 expect(ids()).toEqual([other,page]);
 loseRelease=false;
 expect((await registry.take(host,page)).state).toBe('committed');
 expect(ids()).toEqual([other]);
});

it('accepts a website fill only on the active local task, matching session and exact HTTPS origin, then hands off even queued commands',async()=>{
 const {callHumanBrowserTool}=await import('../src/server/browser/human/tools.js');
 const f=fixture(),sessionId=id(),origin='https://login.example.test:8443',pageId=id(),owner='local fixture';
 let active=true,away=false;
 const service=new HumanBrowserService({directory:join(f.directory,'website'),pages:{returnRevision:0,
  homePage:value=>value===pageId?{id:pageId,away,transferring:false,lastReturn:undefined}:undefined},
  activeSession:value=>active&&value===sessionId});
 services.push(service);
 const client={clientId:id(),label:'Fixture'};
 const exchange=(result?:import('../src/shared/human-browser').NativeExchange['result'])=>service.exchange(owner,{...client,result});
 exchange();
 const opening=service.open({requestId:id(),sessionId,label:'Fixture',url:origin+'/login'});
 const open=exchange().job!;
 const info={pageId,epoch:id(),origin,pages:[{id:pageId,origin}]};
 exchange({id:open.id,ok:true,info});
 const scope=await opening,login={kind:'websiteLogin',sessionId,origin};
 const act=(command:unknown)=>callHumanBrowserTool(service,'cloustra_browser_act',{...scope,command});
 for(const command of [{...login,sessionId:id()},{...login,origin:'https://login.example.test'},
     {...login,origin:'http://login.example.test'},{...login,origin:origin+'/page'},{...login,selector:'input'}]){
  await expect(act(command)).rejects.toThrow();
 }
 away=true;await expect(act(login)).rejects.toThrow();away=false;
 expect(exchange().job).toBeNull();
 const submitted=act(login);
 await new Promise(resolve=>setImmediate(resolve));
 const job=exchange().job!;
 expect(job).toMatchObject({kind:'command',command:login});
 const check={jobId:job.id,taskId:scope.taskId,sessionId,pageId,origin};
 const verify=(verifyLogin=check,identity=owner)=>service.exchange(identity,{...client,verifyLogin});
 expect(verify()).toMatchObject({valid:true,job:null});
 for(const key of Object.keys(check))expect(verify({...check,[key]:id()})).toMatchObject({valid:false});
 expect(verify(check,'other')).toMatchObject({valid:false});
 active=false;expect(verify()).toMatchObject({valid:false});active=true;
 const queued=expect(act({kind:'read'})).rejects.toThrow(/本人/);
 exchange({id:job.id,ok:true,info,value:'unexpected renderer content'});
 await expect(submitted).resolves.toEqual({applied:true,humanRequired:true});
 await queued;
 expect(verify()).toMatchObject({valid:false});
 expect(service.list()).toMatchObject([{id:pageId,sessionId,promptId:expect.any(String)}]);
 await expect(act({kind:'navigate',url:origin})).rejects.toThrow(/本人/);
 expect(exchange().job).toBeNull();
});
