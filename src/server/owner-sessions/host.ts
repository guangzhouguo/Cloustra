import {ownerSessionCall,ownerSessionEnvelope,parseOwnerSessionInput} from '../../shared/owner-sessions.js';
import {createHash} from 'node:crypto';
import type {ServerSession,ServerDirectory,ServerSend,ServerCatalog,ServerSettingsInput} from '../../shared/agent-workbench.js';
type Source=ServerSession['inferenceSource'];
type Port={prepare?:(id:string,requested?:Source)=>Promise<unknown>;sourceForSession?:(id:string)=>Source;catalog?:(id:string)=>Promise<ServerCatalog>;settings?:(id:string,input:ServerSettingsInput,catalog:ServerCatalog)=>ServerSession;directory:()=>Pick<ServerDirectory,'sessions'>;session:(id:string)=>ServerSession;send:(id:string,input:ServerSend,beforeDispatch:()=>Promise<unknown>)=>Promise<unknown>;stop:(id:string)=>Promise<unknown>};
const fail=(message:string)=>Object.assign(Error(message),{status:409});
const settingsOf=(s:ServerSession,source:Source)=>({sessionId:s.id,model:s.model,effort:s.effort,permissionMode:s.permissionMode??null,inferenceSource:source??null});
const revision=(s:ServerSession,source:Source)=>createHash('sha256').update(JSON.stringify(settingsOf(s,source))).digest('hex');
/** Dispatches to the receiver's original Codex Server; never answers approvals. */
export class OwnerSessionHost {
 constructor(private o:{authorize:(envelope:{accountId:string;sourceId:string;targetId:string})=>Promise<unknown>;port:Port}){}
 private source(session:ServerSession){return this.o.port.sourceForSession?this.o.port.sourceForSession(session.id):session.inferenceSource;}
 async dispatch(accountId:string,targetId:string,operation:string,input:unknown){
  if(operation!=='owner-session')throw fail('未知 Session 操作。');const call=ownerSessionCall.parse(input),args=parseOwnerSessionInput(call.operation,call.input) as any;
  const envelope=ownerSessionEnvelope.parse({accountId,targetId,sourceId:call.sourceId});if(envelope.sourceId===targetId)throw fail('请选择另一台连接设备。');await this.o.authorize(envelope);
  if(call.operation==='list')return {engine:'codex-server',sessions:this.o.port.directory().sessions.map(s=>({id:s.id,title:s.title,cwd:s.cwd,state:s.state})),note:'仅列出该设备由云舱原生 Codex Server 管理的 Session；未包含其他引擎或导入的桌面 Session。'};
  if(call.operation==='send'){await this.o.port.prepare?.(args.sessionId,args.inferenceSource);await this.o.authorize(envelope);}
  const session=this.o.port.session(args.sessionId);if(session.id!==args.sessionId)throw fail('目标 Session 不匹配。');
  if(call.operation==='settings'||call.operation==='configure'){
   if(!this.o.port.catalog||!this.o.port.settings)throw fail('目标设备需要更新触角会话设置组件。');
   const source=this.source(session),catalog=await this.o.port.catalog(session.id);
   await this.o.authorize(envelope);
   const current=this.o.port.session(session.id);
   if(current.id!==session.id||this.source(current)!==source)throw fail('会话来源已变化，请重新读取设置。');
   if(!catalog.connected||(source&&catalog.source!==source))throw fail('此会话模型目录尚未就绪，未切换额度来源。');
   const selected=source??catalog.source;
   if(call.operation==='configure'){
    if(args.expectedRevision!==revision(current,selected))throw fail('会话设置已变化，请重新读取后修改。');
    this.o.port.settings(current.id,{model:args.model??current.model,effort:args.effort??current.effort,...args.permissionMode!==undefined?{permissionMode:args.permissionMode}:{}},catalog);
   }
   const saved=this.o.port.session(session.id);
   return {...settingsOf(saved,selected),revision:revision(saved,selected),state:saved.state,models:catalog.models,pendingCount:saved.pending.length,appliesTo:'next-turn'};
  }
  if(call.operation==='send'){
   if(session.pending.length)throw fail('触角 Session 正在等待主人处理审批或问题。');
   if(!session.model||!session.effort)throw fail('请先在触角原 Session 设置模型。');
   // requestId is preserved end to end. The original store owns deduplication.
   await this.o.port.send(session.id,{requestId:args.requestId,text:args.text,model:session.model,effort:session.effort,...args.inferenceSource?{inferenceSource:args.inferenceSource}:{}},()=>this.o.authorize(envelope));
  }else if(call.operation==='stop'){
   if(session.turnId!==args.turnId||!['sending','running'].includes(session.state))throw fail('原轮次已经变化；未停止其他任务。');
   await this.o.port.stop(session.id);
  }
  await this.o.authorize(envelope);
  const current=this.o.port.session(args.sessionId),messages=[];let remaining=call.operation==='read'?args.maxChars:12000,index=call.operation==='read'?0:Math.max(0,current.messages.length-10),textOffset=0;
  if(call.operation==='read'&&args.cursor){index=current.messages.findIndex(m=>m.id===args.cursor.messageId);textOffset=args.cursor.textOffset;if(index<0||textOffset>current.messages[index].text.length)throw fail('原消息已变化或超出近期历史，请重新读取。');}
  while(index<current.messages.length&&remaining>0){
   const m=current.messages[index];let end=Math.min(m.text.length,textOffset+remaining);
   if(end<m.text.length&&end>textOffset&&/[\uD800-\uDBFF]/.test(m.text[end-1])&&/[\uDC00-\uDFFF]/.test(m.text[end]))end--;
   if(end===textOffset&&end<m.text.length)break;
   const text=m.text.slice(textOffset,end);messages.push({id:m.id,role:m.role,text,textOffset,continued:end<m.text.length,...m.delivery?{delivery:m.delivery.status}:{}});remaining-=text.length;
   if(end<m.text.length){textOffset=end;break;}index++;textOffset=0;
  }
  const nextCursor=index<current.messages.length?{messageId:current.messages[index].id,textOffset}:null;
  return {sessionId:current.id,state:current.state,turnId:current.turnId,messages,nextCursor,coverage:'recent',waitingForHuman:current.pending.length>0,pending:current.pending.map(p=>({id:p.id,kind:p.kind,title:p.title})),...call.operation==='send'?{requestId:args.requestId}:{}};
 }
}
