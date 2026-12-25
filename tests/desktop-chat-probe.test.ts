import {afterEach,expect,it,vi} from 'vitest';
import {runInNewContext} from 'node:vm';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import express from 'express';
import {DesktopChatProbe,desktopChatProbe,desktopProbeHtml} from '../src/server/orchestration/desktop-chat-probe.js';
import {GptPlanService,type PlanBackend} from '../src/server/orchestration/gpt-plan.js';
import {planMcpRoute} from '../src/server/orchestration/gpt-plan-mcp.js';
import {isAllowedPublicRequest} from '../src/server/public-policy.js';
const plugin='https://chatgpt.com/plugins/plugin_test';
const clean:(()=>Promise<void>)[]=[];
afterEach(async()=>{vi.restoreAllMocks();for(const f of clean.splice(0).reverse())await f();});

it('keeps probes owner-bound, one-use and separate from execution; never claims Chat or reasoning verification',()=>{
 const manager=new DesktopChatProbe(),p=manager.create('owner',plugin);
 expect(p.url).toBe(`codex://plugins/plugin_test/app/desktop_chat_probe?path=${encodeURIComponent('/probe/'+p.id)}`);
 expect(()=>manager.status(p.id,'other')).toThrow();
 expect(()=>manager.call('desktop_chat_probe_receipt',{probeId:p.id},'owner')).toThrow();
 const input={probeId:p.id,supported:true,client:{name:'test',version:'1'}};
 expect(manager.call('desktop_chat_probe_dispatch',input,'owner')).toMatchObject({send:true});
 expect(manager.call('desktop_chat_probe_dispatch',input,'owner')).toMatchObject({send:false});
 expect(manager.call('desktop_chat_probe_receipt',{probeId:p.id},'owner')).toMatchObject({received:true,taskCreated:false,ordinaryChatVerified:false,reasoningVerified:false});
 const first=manager.status(p.id,'owner');manager.call('desktop_chat_probe_receipt',{probeId:p.id},'owner');expect(manager.status(p.id,'owner')).toEqual(first);
 expect(()=>new DesktopChatProbe().call('desktop_chat_probe_dispatch',input,'owner')).toThrow();
 vi.spyOn(Date,'now').mockReturnValue(p.expiresAt+1);expect(()=>manager.status(p.id,'owner')).toThrow();
});

it('stops on missing host support and rejects unregistered plugin URLs',()=>{
 const manager=new DesktopChatProbe();expect(()=>manager.create('owner','https://evil.test/plugins/plugin_test')).toThrow();
 const p=manager.create('owner',plugin);expect(manager.call('desktop_chat_probe_dispatch',{probeId:p.id,supported:false,client:{name:'web',version:'1'}},'owner')).toMatchObject({send:false,phase:'unsupported'});
 expect(()=>manager.call('desktop_chat_probe_receipt',{probeId:p.id},'owner')).toThrow();
 expect(isAllowedPublicRequest('POST','/api/orchestration/plans/intake/desktop-probes')).toBe(false);
 expect(isAllowedPublicRequest('GET','/api/orchestration/plans/intake/desktop-probes/id')).toBe(false);
});

async function widget(manager:DesktopChatProbe,probeId:string,{supported=true,sendFails=false}={}){
 const messages:any[]=[],status={textContent:''};let listener:(event:any)=>void=()=>{};
 const parent={postMessage:(m:any)=>{messages.push(m);if(m.id===undefined)return;queueMicrotask(()=>{
  let result:any,error:any;
  if(m.method==='ui/initialize')result={hostInfo:{name:'test-host',version:'1'},hostCapabilities:supported?{experimental:{'openai/message':{}},message:{text:{}}}:{},hostContext:{'openai/deepLink':{url:'/probe/'+probeId}}};
  else if(m.method==='tools/call'){try{result={structuredContent:manager.call(m.params.name,m.params.arguments,'owner')};}catch{result={isError:true};}}
  else if(m.method==='ui/message'){if(sendFails)error={code:-1,message:'lost acknowledgement'};else result={};}
  listener({source:parent,origin:'https://host.test',data:{jsonrpc:'2.0',id:m.id,...(error?{error}:{result})}});
 });}};
 const script=desktopProbeHtml.match(/<script>([\s\S]*)<\/script>/)![1];
 runInNewContext(script,{parent,document:{getElementById:()=>status},addEventListener:(_name:string,fn:any)=>{listener=fn;},setTimeout,clearTimeout,console});
 for(let i=0;i<8;i++)await new Promise<void>(r=>setImmediate(r));
 return {messages,status,notify:(source:any=parent)=>listener({source,origin:'https://host.test',data:{jsonrpc:'2.0',method:'ui/notifications/host-context-changed',params:{'openai/deepLink':{url:'/probe/'+probeId}}}})};
}
it('uses documented auto-send to a new conversation only after a one-use claim, and ignores duplicate/foreign events',async()=>{
 const manager=new DesktopChatProbe(),p=manager.create('owner',plugin),w=await widget(manager,p.id);
 const sends=w.messages.filter(m=>m.method==='ui/message');expect(sends).toHaveLength(1);
 expect(sends[0].params).toMatchObject({role:'user',_meta:{'openai/message':{target:'new',send:true}}});
 expect(sends[0].params.content[0].text).toContain(`plugin://plugin_test`);expect(sends[0].params.content[0].text).toContain(p.id);
 w.notify({});w.notify();await new Promise<void>(r=>setImmediate(r));expect(w.messages.filter(m=>m.method==='ui/message')).toHaveLength(1);
 const reloaded=await widget(manager,p.id);expect(reloaded.messages.some(m=>m.method==='ui/message')).toBe(false);
 expect(manager.status(p.id,'owner')).toMatchObject({phase:'claimed',receivedAt:null,ordinaryChatVerified:false});
});
it('never sends on unsupported hosts or retries an unknown outcome after reload',async()=>{
 const manager=new DesktopChatProbe(),a=manager.create('owner',plugin),unsupported=await widget(manager,a.id,{supported:false});
 expect(unsupported.messages.some(m=>m.method==='ui/message')).toBe(false);expect(manager.status(a.id,'owner').phase).toBe('unsupported');
 const b=manager.create('owner',plugin),failed=await widget(manager,b.id,{sendFails:true});expect(failed.status.textContent).toContain('不会自动重发');
 const reloaded=await widget(manager,b.id);expect(reloaded.messages.some(m=>m.method==='ui/message')).toBe(false);
});

it('keeps desktop probes unavailable on the formal MCP surface even after local preparation',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'butler-desktop-probe-'));
 const backend={profiles:()=>[],prepare:vi.fn(),findPrepared:()=>null,result:vi.fn(),action:vi.fn(),accept:vi.fn()} as unknown as PlanBackend;
 const service=new GptPlanService(dir,backend);service.configure({text:true,profileIds:[],maxTasksPerDay:5});
 clean.push(async()=>{await service.close();rmSync(dir,{recursive:true,force:true});});
 const token=JSON.parse(readFileSync(service.credentialPath,'utf8')).token;
 const app=express();app.use((_q,res,next)=>{res.locals.accessMode='local';next();});app.use('/mcp',planMcpRoute(service));
 const server=app.listen(0,'127.0.0.1');await new Promise<void>(r=>server.once('listening',r));clean.push(()=>new Promise<void>(r=>server.close(()=>r())));
 const call=(method:string,params:any={},auth=token)=>fetch('http://127.0.0.1:'+(server.address() as any).port+'/mcp',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+auth},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
 expect((await(await call('tools/list')).json()).result.tools).toHaveLength(7);
 const p=desktopChatProbe(service).create(service.owner(),plugin);
 const list=(await(await call('tools/list')).json()).result.tools;expect(list).toHaveLength(7);expect(list.some((t:any)=>t.name.startsWith('desktop_chat_probe'))).toBe(false);
 const resource={uri:'ui://mac-butler/desktop-chat-probe.html'};
 expect((await call('resources/read',resource,'wrong')).status).toBe(401);
 expect((await(await call('resources/read',resource)).json()).error).toBeDefined();
 expect((await(await call('resources/read',{uri:'file:///etc/passwd'})).json()).error).toBeDefined();
 const claim=await(await call('tools/call',{name:'desktop_chat_probe_dispatch',arguments:{probeId:p.id,supported:true,client:{name:'test',version:'1'}}})).json();expect(claim.result.isError).toBe(true);
 const receipt=await(await call('tools/call',{name:'desktop_chat_probe_receipt',arguments:{probeId:p.id}})).json();expect(receipt.result.isError).toBe(true);
 expect(service.list()).toEqual([]);expect(backend.prepare).not.toHaveBeenCalled();expect(backend.action).not.toHaveBeenCalled();
});
