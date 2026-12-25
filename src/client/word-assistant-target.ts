import {serverModelSettings,type ServerCatalog,type ServerModel,type ServerSession} from '../shared/agent-workbench';
import type {UwDocument} from '../shared/uw-documents';
import {apiPost} from './api';

export function writingModel(catalog:ServerCatalog,preferred?:string):ServerModel {
 if(!catalog.connected||catalog.account==='unavailable')throw Error(catalog.error||'主机的 AI 服务尚未登录，暂时无法发送。');
 const available=catalog.models.filter(m=>m.efforts.length&&!/(image|embedding|audio|speech|transcri|realtime|moderation|tts|whisper|sora|dall-e)/i.test(m.id+' '+m.name));
 if(preferred){
  const selected=available.find(m=>m.id===preferred);
  if(!selected)throw Error('此 Word 会话的模型当前不可用于文字处理，请在会话设置中重新选择。');
  return selected;
 }
 const general=available.filter(m=>!/(codex|coder|coding|code[- ]only)/i.test(m.id+' '+m.name));
 const pool=general.length?general:available,model=pool.find(m=>m.isDefault)??pool[0];
 if(!model)throw Error('主机目前没有可用的文字处理模型，请稍后重试。');
 return model;
}

// A stable, namespaced creation receipt keeps the same isolated document session
// across devices, renames, retries and reloads without listing personal chats.
async function creationId(owner:string,id:string){
 const bytes=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode('cloustra:word-assistant:v1:'+owner+':'+id))).slice(0,16);
 bytes[6]=(bytes[6]&15)|64;bytes[8]=(bytes[8]&63)|128;
 const hex=Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
 return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');
}
export async function resolveWordTarget(doc:Pick<UwDocument,'id'|'threadId'>){
 let catalog=await apiPost<ServerCatalog>('/api/codex-server/connect',{},60000);
 // Check availability before provisioning a new document session.
 let fallback=writingModel(catalog);
 const session=await apiPost<ServerSession>('/api/codex-server/sessions',{requestId:await creationId(doc.threadId,doc.id),title:'Word 文档助手',projectId:null});
 if(session.inferenceSource&&session.inferenceSource!==catalog.source){
  catalog=await apiPost<ServerCatalog>('/api/codex-server/connect',{sessionId:session.id},60000);
  fallback=writingModel(catalog);
 }
 function settingsFor(saved:Pick<ServerSession,'model'|'effort'>){
  const model=saved.model&&saved.model!==fallback.id?writingModel(catalog,saved.model):fallback;
  const settings=serverModelSettings(saved,[model]);
  if(!model.efforts.includes(settings.effort))throw Error('此 Word 会话的思考强度当前不可用，请在会话设置中重新选择。');
  return settings;
 }
 const settings=settingsFor(session);
 if(!session.model||!session.effort){
  const updated=await apiPost<ServerSession>('/api/codex-server/sessions/'+session.id+'/settings',{
   ...settings,...(catalog.conditionalSettings?{ifCurrent:{model:session.model,effort:session.effort}}:{}),
  });
  settingsFor(updated);
 }
 return session.id;
}
