import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {randomUUID} from 'node:crypto';
import {expect,it} from 'vitest';
const origin='https://fixture.invalid',base='/computers/11111111-1111-4111-8111-111111111111',prefix=base+'/_client/build-one',scope=origin+prefix+'/tools/direct-download/1/';
function fixture(workerScope=scope){
 const scope=workerScope;
 const urls=new Map<string,string>();const handlers:Record<string,Function>={},clients=new Map<string,any>();let clock=0;const timers:Function[]=[],pendingEvents:Promise<unknown>[]=[];
 const owner={id:'owner',url:origin+base+'/',type:'window',frameType:'top-level'},bridge={id:'bridge',url:scope+'bridge.html',type:'window',frameType:'nested'};clients.set(owner.id,owner);clients.set(bridge.id,bridge);
 const self={registration:{scope},location:new URL(scope+'worker.js'),clients:{get:async(id:string)=>clients.get(id),claim:async()=>{}},skipWaiting:async()=>{},addEventListener:(type:string,fn:Function)=>handlers[type]=fn};
 runInNewContext(readFileSync('public/tools/direct-download/1/worker.js','utf8'),{self,crypto,URL,Response,ReadableStream,Uint8Array,ArrayBuffer,Error,DOMException,Promise,Map,Set,Number,Date:{now:()=>clock},setInterval:(fn:Function)=>{timers.push(fn);return fn;},clearInterval:()=>{},setTimeout,clearTimeout,encodeURIComponent,fetch:()=>{throw Error('worker must not fetch');},caches:{open:()=>{throw Error('worker must not cache');}}});
 const port=()=>({messages:[] as any[],onmessage:null as any,onmessageerror:null as any,postMessage(value:any){this.messages.push(value);},start(){},close(){},send(value:any){this.onmessage?.({data:value});}});
 async function message(source:any,data:any,p=port()){handlers.message({source,data,ports:[p],waitUntil:(promise:Promise<unknown>)=>pendingEvents.push(promise)});await Promise.resolve();await Promise.resolve();await Promise.resolve();return p;}
 const open=async(source=owner,data={})=>{const id=randomUUID(),p=await message(source,{type:'open',id,scope,name:'../中文🙂\r\n".bin',mime:'application/octet-stream',size:65536,...data});return {id,p};};
 const claim=async(id:string,source=bridge)=>{const p=await message(source,{type:'claim',id,ownerId:owner.id});if(p.messages[0]?.url)urls.set(id,p.messages[0].url);return p;};
 async function request(id:string,clientId=bridge.id,path=urls.get(id)??scope+'save/'+id,overrides={}){let response:Promise<Response>|Response|undefined;handlers.fetch({request:{url:path,method:'GET',mode:'navigate',destination:'iframe',referrer:scope+'bridge.html',...overrides},clientId,respondWith:(v:Promise<Response>)=>response=v});return response;}
 return {pendingEvents,self,owner,bridge,clients,port,message,open,claim,request,async advance(){clock+=31000;for(const fn of timers)await fn();await Promise.resolve();}};
}
it('one-time native claimant receives sanitized Unicode headers and only pull-limited bytes',async()=>{
 const f=fixture(),{id,p}=await f.open();expect(p.messages[0]).toMatchObject({type:'ready',ownerId:'owner'});expect(p.messages.some(m=>m.type==='pull')).toBe(false);
 const claimed=await f.claim(id);expect(claimed.messages[0]).toMatchObject({type:'claimed'});
 const res=(await f.request(id))!;expect(res.status).toBe(200);expect(res.headers.get('cache-control')).toBe('no-store');expect(res.headers.get('content-disposition')).toContain("filename*=UTF-8''");expect(decodeURIComponent(res.headers.get('content-disposition')!)).toContain('中文🙂');expect(res.headers.get('content-disposition')).not.toContain('\r');
 const reader=res.body!.getReader(),read=reader.read();await Promise.resolve();expect(p.messages.filter(m=>m.type==='pull')).toHaveLength(1);p.send({type:'chunk',bytes:new Uint8Array(65536)});expect((await read).value).toHaveLength(65536);
 expect((await f.request(id))?.status).toBe(410);const end=reader.read();await Promise.resolve();p.send({type:'end'});expect((await end).done).toBe(true);expect(p.messages.at(-1)).toMatchObject({type:'complete'});
});
it.each(['computer','build','origin','nested','scope'])('rejects wrong %s producer',async kind=>{
 const f=fixture(),source={...f.owner},data:any={};if(kind==='computer')source.url=source.url.replace('11111111','22222222');if(kind==='build')source.url=origin+base+'/_client/build-two/';if(kind==='origin')source.url='https://evil.invalid'+base+'/';if(kind==='nested')source.frameType='nested';if(kind==='scope')data.scope=scope.replace('build-one','build-two');const {p}=await f.open(source,data);expect(p.messages.at(-1)?.type).toBe('error');
});
it('rejects wrong bridge source, duplicate claimant and a different initiating client',async()=>{
 const f=fixture(),{id}=await f.open();expect((await f.claim(id,{...f.bridge,url:scope.replace('build-one','build-two')+'bridge.html'})).messages.at(-1)?.type).toBe('error');await f.claim(id);expect((await f.claim(id)).messages.at(-1)?.type).toBe('error');expect((await f.request(id,'other'))?.status).toBe(403);expect((await f.request(id))?.status).toBe(200);
});
it('does not intercept private network fetches',async()=>{const f=fixture();expect(await f.request('unused','owner',origin+base+'/api/private')).toBeUndefined();});
it.each(['oversize','unsolicited','early-end','cancel','owner-gone','bridge-gone','timeout'])('closes sink on %s and notifies producer',async kind=>{
 const f=fixture(),{id,p}=await f.open();await f.claim(id);const res=(await f.request(id))!,reader=res.body!.getReader();let pending:Promise<any>|undefined;
 if(kind!=='unsolicited'){pending=reader.read();void pending.catch(()=>{});await Promise.resolve();}
 if(kind==='oversize')p.send({type:'chunk',bytes:new Uint8Array(65537)});if(kind==='unsolicited')p.send({type:'chunk',bytes:new Uint8Array(1)});if(kind==='early-end')p.send({type:'end'});if(kind==='cancel')await reader.cancel();if(kind==='owner-gone')f.clients.delete('owner');if(kind==='bridge-gone')f.clients.delete('bridge');if(['owner-gone','bridge-gone','timeout'].includes(kind))await f.advance();
 if(kind!=='cancel')await expect(pending??reader.read()).rejects.toThrow();expect(p.messages.at(-1)?.type).toBe('error');
});

it('allows WebKit empty-client native navigation only through a fresh bridge capability',async()=>{
 const f=fixture(),{id}=await f.open();const claim=await f.claim(id),url=claim.messages[0].url;
 expect(url).toMatch(/\/save\/[a-f0-9]{64}$/);expect(url).not.toContain(id);expect((await f.request(id,'',url))?.status).toBe(200);expect((await f.request(id,'',url))?.status).toBe(410);
});
it.each(['referrer','empty-referrer','other-build','mode','destination','owner-navigation','bridge-navigation'])('rejects native capability with %s',async kind=>{
 const f=fixture(),{id}=await f.open();await f.claim(id);const overrides:any={};
 if(kind==='referrer')overrides.referrer=origin+base+'/';if(kind==='empty-referrer')overrides.referrer='';if(kind==='other-build')overrides.referrer=scope.replace('build-one','build-two')+'bridge.html';if(kind==='mode')overrides.mode='cors';if(kind==='destination')overrides.destination='document';if(kind==='owner-navigation')f.clients.set('owner',{...f.owner,url:origin+prefix+'/'});if(kind==='bridge-navigation')f.clients.set('bridge',{...f.bridge,url:origin+base+'/'});
 expect((await f.request(id,'',undefined,overrides))?.status).toBe(403);
});
it('atomically consumes the native capability across asynchronous client checks',async()=>{
 const f=fixture(),{id}=await f.open();await f.claim(id);const results=await Promise.all([f.request(id,''),f.request(id,'')]);expect(results.map(r=>r?.status).sort()).toEqual([200,410]);
});

it('does not revive a cancelled capability after asynchronous client lookup',async()=>{
 const f=fixture(),{id,p}=await f.open();await f.claim(id);const get=f.self.clients.get;let resume!:()=>void;
 f.self.clients.get=async value=>{await new Promise<void>(r=>resume=r);return get(value);};const request=f.request(id);await Promise.resolve();p.send({type:'cancel'});f.self.clients.get=get;resume();expect((await request)?.status).toBe(403);expect(p.messages.at(-1).type).toBe('error');
});
it('expires an unconsumed native capability without a browser stream cancellation callback',async()=>{const f=fixture(),{id,p}=await f.open();await f.claim(id);await f.advance();expect((await f.request(id,''))?.status).toBe(410);expect(p.messages.at(-1).type).toBe('error');});
it('allows more than two active transfers while rejecting reuse of a cancelled transfer ID',async()=>{const f=fixture(),first=await f.open();await f.open();expect((await f.open()).p.messages.at(-1).type).toBe('ready');first.p.send({type:'cancel'});expect((await f.open(f.owner,{id:first.id})).p.messages.at(-1).type).toBe('error');expect((await f.open()).p.messages.at(-1).type).toBe('ready');});
it('rejects an oversized MIME and a top-level window claiming to be the bridge',async()=>{const f=fixture();expect((await f.open(f.owner,{mime:'application/'+ 'x'.repeat(201)})).p.messages.at(-1).type).toBe('error');const {id}=await f.open();expect((await f.claim(id,{...f.bridge,frameType:'top-level'})).messages.at(-1).type).toBe('error');});

it('does not hold a message event for the whole slow download and pulses do not suppress data timeout',async()=>{
 const f=fixture(),{id,p}=await f.open();await f.claim(id);
 expect(f.pendingEvents).toHaveLength(0);
 await f.message(f.owner,{type:'pulse',id});await f.advance();
 expect(p.messages.at(-1).type).toBe('error');expect((await f.request(id))?.status).toBe(410);
});

it.each(['/','/index.html','/_developer-preview/','/_developer-preview/index.html','/_developer-preview/r/build-one/','/_developer-preview/r/build-one/index.html'])('allows preview page %s in its pinned download worker',async path=>{
 const localScope=origin+'/_developer-preview/r/build-one/tools/direct-download/1/',f=fixture(localScope);
 const owner={...f.owner,url:origin+path};f.clients.set(owner.id,owner);
 expect((await f.open(owner)).p.messages[0]).toMatchObject({type:'ready'});
});
it.each(['/_developer-preview/r/build-two/','/tools/other/','/untrusted/'])('rejects non-owner preview entry %s',async path=>{
 const f=fixture(origin+'/_developer-preview/r/build-one/tools/direct-download/1/');
 expect((await f.open({...f.owner,url:origin+path})).p.messages[0].type).toBe('error');
});
it('accepts a legitimate auxiliary app window',async()=>{
 const f=fixture();expect((await f.open({...f.owner,frameType:'auxiliary'})).p.messages[0].type).toBe('ready');
});
it('accepts files above 4 GiB without a product size ceiling',async()=>{
 const f=fixture();expect((await f.open(f.owner,{size:5*1024**3})).p.messages[0].type).toBe('ready');
});
it('does not exhaust a lifetime download count',async()=>{
 const f=fixture();for(let n=0;n<4100;n++){const {p}=await f.open();expect(p.messages[0].type).toBe('ready');p.send({type:'cancel'});}
});
