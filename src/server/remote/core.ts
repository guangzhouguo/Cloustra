import {boundedLegacy} from './collection.js';
import type {RemoteReceipts} from './receipts.js';
import {stat,mkdir,writeFile} from 'node:fs/promises';
import {basename,resolve,join} from 'node:path';
import type {AppOptions} from '../app.js';
import type {Applications} from '../applications.js';
import {getSystemSnapshot} from '../system.js';
import {buildContextPacket} from '../tools.js';
import {redactError} from '../security.js';
import {harnessRuntimeLabel} from '../adapters/full-harness-profile.js';
import type {createDeveloperStatusReader} from '../developer-routes.js';
import sharp from '../image-codec.js';
import {openSourceFile} from './source-file.js';
import {imageMime,type SessionImages} from '../session-images.js';
import type {Bootstrap,SessionDetail,ApplicationId} from '../../shared/types.js';
import {sessionsQuery,sessionQuery,legacySessionsQuery,contextBody,settingsBody,chatBody,readableApplication,uploadQuery} from '../../shared/remote/core.js';
import {json,type RemoteHandlers,type FinalizeRemoteUpload} from './types.js';
import {createTranscriptionHandler} from '../copilot/transcription.js';
import {randomUUID} from 'node:crypto';
import type {CodexImages} from '../codex-images.js';
import type {UploadTransfers} from '../upload-transfers.js';
import {remoteContract,validateRemoteCall} from '../../shared/remote/registry.js';
import {sessionOperationError} from '../session-operations.js';
export interface CoreServices {hostDisplayName?:()=>string|null;receipts?:RemoteReceipts;developerStatus:ReturnType<typeof createDeveloperStatusReader>;options:AppOptions;applications:Applications;sessionImages:SessionImages;readSession:(app:ApplicationId,id:string,limit?:number)=>Promise<SessionDetail>}
async function imageThumbnail(input:Buffer) {
 if(!imageMime(input))return json({error:'此附件没有图片预览。'},415);
 let bytes:Buffer;
 try{bytes=await sharp(input).autoOrient().resize({width:400,height:400,fit:'inside',withoutEnlargement:true}).webp({quality:78}).toBuffer();}
 catch{return json({error:'无法生成此图片的缩略图。'},422);}
 return {kind:'file' as const,status:200,file:{name:'thumbnail.webp',mime:'image/webp',size:bytes.length,bytes,disposition:'inline' as const,sandbox:true}};
}
export function createCoreHandlers({options,applications,sessionImages,readSession,developerStatus,receipts,hostDisplayName}:CoreServices):RemoteHandlers {
 const {store,adapter,runtime,projectRoot}=options;
 return {
 'core.copilotTranscribe':createTranscriptionHandler(),
 'core.messages':async({query})=>json(store.messagePage(query.before)),
 'core.messageText':async({params})=>{const text=store.messageText(params.id);if(text===null)return json({error:'消息不存在。'},404);const bytes=Buffer.from(text,'utf8');return {kind:'file',status:200,file:{name:'message.txt',mime:'text/plain',size:bytes.length,bytes,disposition:'attachment'}};},
 'core.mutationReceipt':async({params},context)=>{if(!context.principal)return json({error:'此连接未获授权。'},403);if(!receipts)return json({error:'写操作回执暂不可用。'},503);return receipts.lookup(context.principal,params.id);},
    'core.bootstrap':async(call,context)=>{
    const paged=call.query.pages==='true',page=paged?store.messagePage():undefined;
    const messages=page?.items??store.listMessages();
    const messagePage=page?{before:page.before,hasMore:page.hasMore}:undefined;
    // Discovery is cached, asynchronous and independent of the rest of bootstrap.
    void options.modelService?.refreshAccountModel?.().catch(()=>{});
    const configured=options.modelService?.configured()??options.credentialConfigured;
    const value: Bootstrap = { csrfToken: context.csrfToken, settings: options.modelService?.publicSettings(context.accessMode==='local')??{ model: store.getModel(), baseUrl: 'https://api.deepseek.com/anthropic', credentialConfigured: configured, runtime: harnessRuntimeLabel },
      system: {...await getSystemSnapshot(projectRoot),displayName:hostDisplayName?.()},
      adapters: [
        { id: 'harness', name: '云舱 Cloustra', status: configured ? 'ready' : 'unavailable', description: configured ? '使用云舱模型和本机工具。' : '解锁个人密码串即可配置模型。大多数应用无需配置模型。' },
        { id: 'codex', name: 'Codex 原会话', status: adapter.available() ? 'partial' : 'unavailable', description: adapter.available() ? '同步本机原会话记录；共享运行服务连接后，可在这里发送并接收原 Codex 回复。' : '未发现本机 Codex 会话索引。' },
        { id:'zcode',name:'ZCode 会话',status:applications.list().find(app=>app.id==='zcode')?.localHistory?'partial':'unavailable',description:'本地历史已支持；原会话交流通过 ZCode 官方远程控制页面连接。' },
      ], messages,messagePage, tasks: store.listTasks(), applications:applications.list() };
      if(options.agents&&context.accessMode!=='public')value.agentControl={enabled:options.agents.store.enabled(),experimental:true};
      return json(paged?value:boundedLegacy(value));
    },
 'core.developerStatus':async(_call,context)=>json(await developerStatus(context.accessMode)),
 'core.health':async(_call,context)=>json({app:'mac-butler',version:'0.1.0',mode:context.accessMode}),
 'core.system':async()=>json({...await getSystemSnapshot(projectRoot),displayName:hostDisplayName?.()}),
 'core.apps':async()=>json(applications.list()),
 'core.sessions':async({params,query:raw})=>{const query=sessionsQuery.parse(raw);return json(await applications.sessions(readableApplication.parse(params.app),{...query,archived:query.archived==='all'?undefined:query.archived==='true'}));},
 'core.session':async({params,query})=>json(await readSession(readableApplication.parse(params.app),params.id,sessionQuery.parse(query).limit)),
 'core.legacySessions':async({query:raw})=>{const query=legacySessionsQuery.parse(raw);return json(await adapter.list({...query,archived:query.archived==='true'}));},
 'core.legacySession':async({params})=>{try{return json(await readSession('codex',params.id));}catch(error){return json({error:redactError(error)},404);}},
 'core.appContext':async({params,body})=>json({text:buildContextPacket(await applications.session(readableApplication.parse(params.app),contextBody.parse(body).sessionId,50))}),
 'core.context':async({body})=>json({text:buildContextPacket(await adapter.read(contextBody.parse(body).sessionId,50))}),
 'core.chat':async({body})=>json(await runtime.send(chatBody.parse(body)),202),
 'core.stopTask':async({params})=>{await runtime.stop(params.id);return json({accepted:true});},
 'core.settings':async({body})=>{const {model}=settingsBody.parse(body);await options.modelService?.setDefaultModel(model);store.setModel(model);options.onChange?.();return json({model});},
 'core.attachment':async({params,query})=>{
  const file=store.getAttachment(params.id);if(!file)return json({error:'附件不存在。'},404);
  const info=await stat(file.path).catch(error=>{const code=(error as NodeJS.ErrnoException).code;if(code==='ENOENT'||code==='ENOTDIR')throw Object.assign(Error('附件不存在。'),{status:404});if(code==='EACCES')throw Object.assign(Error('附件暂不可用。'),{status:403});throw error;});
  if(!info.isFile())return json({error:'附件不存在。'},404);
  if(query.quality==='thumbnail'){
   if(!/^image\/(png|jpeg|webp|gif)$/i.test(file.mimeType))return json({error:'此附件没有图片预览。'},415);
   const handle=await openSourceFile({path:resolve(file.path),size:info.size,name:file.name,mime:file.mimeType});
   try{return await imageThumbnail(await handle.readFile());}finally{await handle.close();}
  }
  return {kind:'file',status:200,file:{name:basename(file.name).replace(/[\\\x00-\x1f\x7f]/g,'').slice(0,240)||'attachment',mime:/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i.test(file.mimeType)?file.mimeType:'application/octet-stream',size:info.size,path:resolve(file.path),...(!/^image\/(png|jpeg|webp|gif)$/.test(file.mimeType)?{disposition:'attachment' as const}:{})}};
 },
 'core.sessionImage':async({params,query})=>{
  const file=await sessionImages.read(params.id);if(!file)return json({error:'原图暂不可用。'},404);
  if(query.quality==='thumbnail')return imageThumbnail(file.bytes);
  return {kind:'file',status:200,file:{name:'image',mime:file.mime,size:file.bytes.length,bytes:Uint8Array.from(file.bytes),disposition:'inline',sandbox:true}};
 },
 };
}

/** Existing raw upload semantics, shared with future staged transfer completion.
 * reserveLegacy coordinates IDs with the deployed HTTP chunk protocol. */
export function createCoreUploadFinalizer(options:AppOptions,codexImages:CodexImages,transfers:UploadTransfers):FinalizeRemoteUpload {
 return async(call,bytes,context)=>{
  try {
   context.assertAuthorized();context.signal.throwIfAborted();validateRemoteCall(call);
   const contract=remoteContract(call.operation)!;
   if(!['core.uploadAttachment','core.uploadCodexImage'].includes(call.operation)||contract.bodyKind!=='binary')throw Object.assign(Error('请求参数不正确。'),{status:400});
   const image=call.operation==='core.uploadCodexImage',query=uploadQuery.parse(call.query),uploadId=query.uploadId?.toLowerCase();
   if(context.principal&&!uploadId)throw Object.assign(Error('上传需要原业务上传编号。'),{status:400});
   if(bytes.byteLength>contract.bodyLimit)throw Object.assign(Error('请求内容过大。'),{status:413});
   if(uploadId&&options.store.hasUploadReceipt(uploadId))return {status:409,body:{error:'此上传编号已使用，请查询原上传结果。'}};
   if(!bytes.byteLength)return {status:400,body:{error:image?'请选择要发送的图片。':'附件为空。'}};
   const mimeType=(query.mime??'application/octet-stream').split(';')[0].slice(0,100);
   if(!image&&mimeType.startsWith('image/')&&bytes.byteLength>20*1024*1024)return {status:413,body:{error:'单张图片不能超过 20 MiB。'}};
   const release=uploadId?transfers.reserveLegacy(uploadId):()=>{};
   try {
    context.assertAuthorized();context.signal.throwIfAborted();
    if(image){
     const attachment=await codexImages.save(Buffer.from(bytes.buffer,bytes.byteOffset,bytes.byteLength),query.name??'图片',{threadId:query.threadId,requestId:uploadId??call.requestId});
     if(uploadId)options.store.recordUploadReceipt(uploadId,'codex-images',attachment.id);
     return {status:201,body:attachment};
    }
    const name=basename(query.name??'attachment').replace(/[\x00-\x1f]/g,'').slice(0,240),id=randomUUID(),directory=join(options.dataDir,'attachments');
    await mkdir(directory,{recursive:true,mode:0o700});
    context.assertAuthorized();context.signal.throwIfAborted();
    const path=join(directory,id);await writeFile(path,bytes,{mode:0o600,flag:'wx'});
    const attachment=options.store.addAttachment({id,name:name||'attachment',mimeType,size:bytes.byteLength,path});
    if(uploadId)options.store.recordUploadReceipt(uploadId,'attachments',attachment.id);
    return {status:201,body:attachment};
   }finally{release();}
  }catch(error){return sessionOperationError(error);}
 };
}
