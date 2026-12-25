import {randomUUID} from 'node:crypto';
import {z} from 'zod';

// A temporary protocol probe, not a task transport. Never writes task/grant stores.
const resourceUri='ui://mac-butler/desktop-chat-probe.html';
const identity=z.object({probeId:z.string().uuid()}).strict();
const claim=identity.extend({supported:z.boolean(),client:z.object({name:z.string().max(100),version:z.string().max(100)}).strict()});
const specs=[
 ['desktop_chat_probe','Open the temporary desktop message API check prepared locally in Mac Butler. Does not execute a task.',z.object({}).strict(),['app']],
 ['desktop_chat_probe_dispatch','Claim a locally prepared, one-use message API check. Never starts a DSH task.',claim,['app']],
 ['desktop_chat_probe_receipt','Acknowledge only the exact probeId supplied in a desktop message API test. Does not create, run, revise or accept tasks.',identity,['model']],
] as const;
export const desktopProbeTools=specs.map(([name,description,schema,visibility])=>({name,description,inputSchema:z.toJSONSchema(schema),annotations:{readOnlyHint:name==='desktop_chat_probe',destructiveHint:false,idempotentHint:true,openWorldHint:false},_meta:{ui:{visibility,...(name==='desktop_chat_probe'?{resourceUri}:{})},...(name==='desktop_chat_probe'?{'openai/ui':{entrypoints:[{type:'global'}]}}:{})}}));
interface Probe {id:string;owner:string;pluginId:string;createdAt:number;expiresAt:number;phase:'prepared'|'claimed'|'unsupported'|'received';client:{name:string;version:string}|null;receivedAt:number|null}
const managers=new WeakMap<object,DesktopChatProbe>();
export function desktopChatProbe(service:object){let manager=managers.get(service);if(!manager){manager=new DesktopChatProbe();managers.set(service,manager);}return manager;}
export class DesktopChatProbe {
 private probes=new Map<string,Probe>();
 enabled=false;
 create(owner:string,pluginUrl:string){
  const match=/^https:\/\/chatgpt\.com\/plugins\/(plugin_[A-Za-z0-9_-]+)$/.exec(pluginUrl);
  if(!match)throw Error('DESKTOP_PROBE_PLUGIN_MISSING');
  for(const [id,p] of this.probes)if(p.expiresAt<Date.now())this.probes.delete(id);
  if(this.probes.size>=5)throw Error('DESKTOP_PROBE_LIMIT');
  const p:Probe={id:randomUUID(),owner,pluginId:match[1],createdAt:Date.now(),expiresAt:Date.now()+3600000,phase:'prepared',client:null,receivedAt:null};
  this.probes.set(p.id,p);this.enabled=true;
  return {...this.status(p.id,owner),url:`codex://plugins/${encodeURIComponent(p.pluginId)}/app/desktop_chat_probe?path=${encodeURIComponent('/probe/'+p.id)}`};
 }
 private read(id:string,owner:string){const p=this.probes.get(id);if(!p||p.owner!==owner||p.expiresAt<Date.now())throw Error('DESKTOP_PROBE_NOT_FOUND');return p;}
 status(id:string,owner:string){const p=this.read(id,owner);return {id:p.id,createdAt:p.createdAt,expiresAt:p.expiresAt,phase:p.phase,client:p.client,receivedAt:p.receivedAt,ordinaryChatVerified:false,reasoningVerified:false};}
 call(name:string,args:unknown,owner:string){
  if(name==='desktop_chat_probe'){z.object({}).strict().parse(args);return {content:[{type:'text',text:'桌面消息接口验证：仅检测自动新建和发送，不执行任务，也不确认会话模式或思考强度。'}],structuredContent:{probe:true},_meta:{ui:{resourceUri}}};}
  if(name==='desktop_chat_probe_dispatch'){
   const input=claim.parse(args),p=this.read(input.probeId,owner);
   if(p.phase!=='prepared')return {send:false,phase:p.phase};
   p.client=input.client;p.phase=input.supported?'claimed':'unsupported';
   return {send:input.supported,phase:p.phase,...(input.supported?{prompt:`[@Mac 管家 · DSH](plugin://${p.pluginId}) 这是用户请求的桌面自动发起接口验证。请仅调用现有 云舱插件的 desktop_chat_probe_receipt，参数 probeId 为 ${p.id}。成功后回复“桌面自动发送验证已回传”。不要创建或运行任务，不要调用 submit_plan，不要读写文件，也不要推测自己的 Chat/Work 模式或思考强度。`}:{})};
  }
  if(name==='desktop_chat_probe_receipt'){
   const {probeId}=identity.parse(args),p=this.read(probeId,owner);
   if(p.phase!=='claimed'&&p.phase!=='received')throw Error('DESKTOP_PROBE_NOT_DISPATCHED');
   p.phase='received';p.receivedAt??=Date.now();return {received:true,probeId,taskCreated:false,ordinaryChatVerified:false,reasoningVerified:false};
  }
  throw Error('DESKTOP_PROBE_UNKNOWN_TOOL');
 }
 resource(uri:string){if(uri!==resourceUri)throw Error('DESKTOP_PROBE_RESOURCE_NOT_FOUND');return {contents:[{uri,mimeType:'text/html;profile=mcp-app',text:desktopProbeHtml,_meta:{ui:{csp:{connectDomains:[],resourceDomains:[]}}}}]};}
}

// Only documented MCP Apps JSON-RPC and OpenAI message/deep-link extensions.
// No DOM access to ChatGPT, keyboard automation, private APIs or browser extension.
export const desktopProbeHtml=String.raw`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>桌面入口验证</title><style>body{font:16px system-ui;max-width:600px;margin:40px auto;padding:20px;line-height:1.7;color:CanvasText;background:Canvas}p{white-space:pre-wrap}</style><h2>桌面入口验证</h2><p id="status" role="status">正在检查客户端支持…</p><p>本次只验证自动新建和发送。不会创建 云舱任务；普通 Chat 和极高思考仍需核实。</p><script>
(() => {
 const output=document.getElementById('status'),pending=new Map(),seen=new Set();let nextId=0,host=null,origin='*';
 const say=text=>{output.textContent=text;};
 function request(method,params){return new Promise((resolve,reject)=>{const id=++nextId;const timer=setTimeout(()=>{pending.delete(id);reject(Error('接口回执超时，不会自动重发。'));},15000);pending.set(id,{resolve,reject,timer});parent.postMessage({jsonrpc:'2.0',id,method,params},origin);});}
 function resultValue(result){if(result.isError)throw Error('验证接口拒绝请求。');if(result.structuredContent)return result.structuredContent;return JSON.parse(result.content.find(c=>c.type==='text').text);}
 async function launch(context){
  const url=context&&context['openai/deepLink']&&context['openai/deepLink'].url;
  const match=typeof url==='string'&&/^\/probe\/([0-9a-f-]{36})$/.exec(url);
  if(!match){say('请使用云舱准备的验证链接打开此入口。');return;}
  const probeId=match[1];if(seen.has(probeId))return;seen.add(probeId);
  const caps=host.hostCapabilities||{},supported=!!(caps.experimental&&Object.prototype.hasOwnProperty.call(caps.experimental,'openai/message')&&caps.message&&caps.message.text);
  try {
   const info=host.hostInfo||{};
   const claim=resultValue(await request('tools/call',{name:'desktop_chat_probe_dispatch',arguments:{probeId,supported,client:{name:String(info.name||'unknown').slice(0,100),version:String(info.version||'unknown').slice(0,100)}}}));
   if(!claim.send){say(supported?'此验证已领取，不会重复发送。请检查已打开的会话。':'当前客户端未声明所需的消息扩展，已停止验证。');return;}
   say('正在通过官方消息接口新建验证会话…');
   const sent=await request('ui/message',{role:'user',content:[{type:'text',text:claim.prompt}],_meta:{'openai/message':{target:'new',send:true}}});
   if(sent.isError)throw Error('客户端未接受发送请求，不会自动重发。');
   say('客户端已接受发送请求。请核对新会话是否为普通 Chat；工具回传会记录在云舱。');
  }catch(e){say(e.message||'验证未完成，不会自动重发。');}
 }
 addEventListener('message',event=>{
  if(event.source!==parent)return;const m=event.data;if(!m||m.jsonrpc!=='2.0')return;
  if(m.id!==undefined&&pending.has(m.id)){
   const p=pending.get(m.id);pending.delete(m.id);clearTimeout(p.timer);if(origin==='*'&&event.origin&&event.origin!=='null')origin=event.origin;
   if(m.error)p.reject(Error('客户端接口返回错误，不会自动重发。'));else p.resolve(m.result||{});
  }else if(host&&m.method==='ui/notifications/host-context-changed'){
   host.hostContext={...(host.hostContext||{}),...(m.params||{})};void launch(host.hostContext);
  }
 });
 request('ui/initialize',{appInfo:{name:'Mac Butler desktop probe',version:'1.0.0'},appCapabilities:{},protocolVersion:'2026-01-26'}).then(result=>{
  host=result;parent.postMessage({jsonrpc:'2.0',method:'ui/notifications/initialized'},origin);void launch(host.hostContext);
 }).catch(()=>say('客户端初始化未完成；未发送消息。'));
})();
</script></html>`;
