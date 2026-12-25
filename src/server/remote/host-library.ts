import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {homedir} from 'node:os';
import {z} from 'zod';
import {HOST_LIBRARY_CONTRACTS} from '../../shared/remote/host-library.js';
import {bookmarkReference,fileUse,libraryDraft,draftSizeLimit,draftImage,type DraftResult,centerFields,libraryAction,libraryImport,libraryQuery,libraryUploadQuery,libraryAttach,type LibrarySourceStatus} from '../../shared/host-library.js';
import {FileSyncManager} from '../file-sync-manager.js';
import {SyncHostLibrary} from '../file-sync-library.js';
import {FILE_SYNC_CONTRACTS} from '../../shared/remote/file-sync.js';
import {checkedHostPath} from '../host-file-access.js';
import type {CodexImages} from '../codex-images.js';
import {isOfficeWorkspace,isLibraryWorkspace} from '../../shared/office-workspace.js';
import {describeSourceFile,openSourceFile,sourceFileChunks} from './source-file.js';
import {FileManager,type SessionLabels} from '../uw/file-manager.js';
import type {UwDocuments} from '../uw/documents.js';
import {domainBuilder,json} from './domain.js';
import type {RemoteContext} from './types.js';
import type {RemoteCall} from '../../shared/remote/contracts.js';

export const libraryOwner=(context:RemoteContext)=>{
  const principal=context.principal;if(!context.fileOwner&&!principal&&context.accessMode!=='local')throw Object.assign(Error('文件操作需要有效设备身份。'),{status:403});
  const identity=context.fileOwner??(principal?(principal.origin==='local'?principal.sessionId:'public:'+principal.sessionId)+(principal.preview?':preview':''):'local');
  return createHash('sha256').update(identity).digest('hex');
 };

export function createHostLibraryHandlers(options:{dataDir:string;codexImages?:CodexImages;officeDocuments?:UwDocuments;projectThreads?:(threadId:string)=>Promise<string[]>;sessionLabels?:SessionLabels;home?:string;documents?:UwDocuments;onChange?:()=>void}){
 const syncManager=new FileSyncManager(options.dataDir),library=new SyncHostLibrary(options.dataDir),manager=options.documents?new FileManager(options.documents,undefined,{activity:()=>library.referenceActivity(),projectThreads:options.projectThreads,officeDocuments:options.officeDocuments,sessionLabels:options.sessionLabels,settingsPath:join(options.dataDir,'file-manager.json'),registeredOnly:true}):undefined;
 const {handlers,register}=domainBuilder([...FILE_SYNC_CONTRACTS,...HOST_LIBRARY_CONTRACTS]);
 const authorize=(context:RemoteContext)=>()=>{context.assertAuthorized();context.signal.throwIfAborted();};
 const owner=libraryOwner;
 const requireLocal=(context:RemoteContext)=>{authorize(context)();if(context.accessMode!=='local')throw Object.assign(Error('请在来源电脑的本机工作台管理同步目录。'),{status:403});};
 register('GET','/api/files/sync/local-tasks',async(_call,context)=>{requireLocal(context);return json(syncManager.list());});
 register('POST','/api/files/sync/local-tasks',async(call,context)=>{requireLocal(context);return json(await syncManager.create(call.body));});
 register('POST','/api/files/sync/local-tasks/:id/reauthorize',async(call,context)=>{requireLocal(context);return json(await syncManager.reauthorize(call.params.id,call.body));});
 register('POST','/api/files/sync/local-tasks/:id',async(call,context)=>{requireLocal(context);return json(await syncManager.update(call.params.id,call.body));});
 register('POST','/api/files/sync/lock-account',async(call,context)=>{requireLocal(context);return json(await syncManager.lockAccount((call.body as {accountId?:string}).accountId));});
 register('GET','/api/files/sync/session',async(_call,context)=>json({protocol:1,csrfToken:context.csrfToken}));
 register('GET','/api/files/sync',async(_call,context)=>json({...await library.syncStatus(owner(context),context.accessMode==='local'),localTasksAllowed:context.accessMode==='local'}));
 register('POST','/api/files/sync/bindings',async(call,context)=>json(await library.syncCreate(owner(context),call.body,authorize(context))));
 register('POST','/api/files/sync/recover',async(call,context)=>json(await library.syncRecover(owner(context),call.body,authorize(context))));
 register('POST','/api/files/sync/bindings/:id/rebind',async(call,context)=>json(await library.syncRebind(owner(context),call.params.id,call.body,authorize(context))));
 register('POST','/api/files/sync/bindings/:id',async(call,context)=>json(await library.syncUpdate(owner(context),call.params.id,call.body,authorize(context),context.accessMode==='local')));
 register('GET','/api/files/sync/bindings/:id/state',async(call,context)=>json(await library.syncBindingState(owner(context),call.params.id)));
 register('GET','/api/files/sync/bindings/:id/snapshot',async(call,context)=>json(await library.syncSnapshot(owner(context),call.params.id)));
 register('GET','/api/files/sync/bindings/:id/changes',async(call,context)=>json(await library.syncChanges(owner(context),call.params.id,Number(call.query.after))));
 register('POST','/api/files/sync/bindings/:id/ack',async(call,context)=>{const value=call.body as {cursor:number;generation:number};return json(await library.syncAck(owner(context),call.params.id,value.cursor,value.generation));});
 register('POST','/api/files/sync/bindings/:id/uploads',async(call,context)=>json(await library.syncPrepare(owner(context),call.params.id,call.body,authorize(context))));
 register('GET','/api/files/sync/bindings/:id/uploads/:uploadId',async(call,context)=>json(await library.syncUploadStatus(owner(context),call.params.id,call.params.uploadId)));
 register('PUT','/api/files/sync/bindings/:id/uploads/:uploadId/blocks/:index',async(call,context,bytes)=>{if(!bytes)throw Object.assign(Error('缺少同步块。'),{status:400});await library.syncWriteBlock(owner(context),call.params.id,call.params.uploadId,Number(call.params.index),bytes,authorize(context));return json(await library.syncBlockReceipt(owner(context),call.params.id,call.params.uploadId,Number(call.params.index)));});
 register('POST','/api/files/sync/bindings/:id/uploads/:uploadId/commit',async(call,context)=>json(await library.syncCommit(owner(context),call.params.id,call.params.uploadId,(call.body as {requestId:string}).requestId,authorize(context))));
 register('POST','/api/files/sync/bindings/:id/delete',async(call,context)=>json(await library.syncRemove(owner(context),call.params.id,call.body,authorize(context))));
 register('GET','/api/files/sync/bindings/:id/files/:fileId/manifest',async(call,context)=>json(await library.syncManifest(owner(context),call.params.id,call.params.fileId,Number(call.query.revision),authorize(context))));
 register('GET','/api/files/sync/bindings/:id/files/:fileId/blocks/:index',async(call,context)=>({kind:'file',status:200,file:await library.syncReadBlock(owner(context),call.params.id,call.params.fileId,Number(call.query.revision),Number(call.params.index),authorize(context))}));
 register('POST','/api/files/sync/conflicts/:id/resolve',async(call,context)=>json(await library.syncResolve(owner(context),call.params.id,(call.body as {requestId:string}).requestId,authorize(context),context.accessMode==='local')));
 const sessionManager=()=>{if(!manager)throw Object.assign(Error('当前主机尚未提供会话文件目录。'),{status:503});return manager;};
 register('GET','/api/files',async(call,context)=>{
  const check=authorize(context);check();
  const query=libraryQuery.parse(call.query);
  const settings=query.collection||query.picker?await sessionManager().settings():undefined;
  const collection=settings?.collections.find(c=>c.id===query.collection);
  const page=await library.list(query,collection);check();
  return json({...page,...(settings?{settings}:{}),...(options.documents?{draftAttachments:true,libraryOfficeEditing:true,libraryTextEditing:true,libraryImageEditing:true}:{})});
 });
 register('GET','/api/files/sources',async()=>json({items:[
  {id:'library',name:'主机文件库',state:'available',description:'上传、整理和保留历史版本，内容保存在当前主机。'},
  {id:'sessions',name:'会话与 M 空间',state:manager?'available':'requires-client',description:manager?'查看已登记文件，沿用来源会话的编辑与权限。':'此主机尚未提供会话文件目录。'},
  {id:'host',name:'主机目录',state:'available',description:'浏览普通用户目录，可明确选择文件收录副本。'},
  {id:'photos',name:'手机相册自动备份',state:'requires-client',description:'照片和视频可以手动上传。自动备份需要在 Android 同步客户端选择来源并授权。'},
  {id:'device-sync',name:'电脑目录自动同步',state:'available',description:'在来源电脑的桌面应用中选择目录，可配置单向备份或双向同步；各平台安装与验证状态分别说明。'},
  {id:'app-backup',name:'微信及应用数据',state:'requires-export',description:'可保存已导出的备份文件，也可备份导出目录；尚未接入应用内部数据。'},
 ] satisfies LibrarySourceStatus[]}));
 register('GET','/api/files/sessions',async call=>{
  // Explicit inspection uses exactly the same source and access checks as a download.
  if(typeof call.query.inspect==='string'){
   const id=call.query.inspect,file=await sessionManager().download(undefined,id);
   return json({id,size:file.size,fileVersion:file.expectedFileVersion});
  }
  return json(await sessionManager().hostCatalog(String(call.query.q??''),Number(call.query.offset??0),{...z.object(centerFields).parse(call.query),mspace:call.query.mspace==='1'?'1':undefined,owner:typeof call.query.owner==='string'?call.query.owner:undefined}));
 });
 register('GET','/api/files/session-download',async call=>{
  const file=await sessionManager().download(undefined,String(call.query.id));
  if(call.query.version&&call.query.version!==file.expectedFileVersion)throw Object.assign(Error('来源文件已更新，请重新选择。'),{status:409});
  return {kind:'file',status:200,file};
 });
 register('POST','/api/files/bookmark',async(call,context)=>{
  const input=bookmarkReference.parse(call.body);authorize(context)();
  await sessionManager().download(undefined,input.id);
  const result=await library.bookmark(owner(context),input,authorize(context));options.onChange?.();return json(result);
 });
 // Only explicit UI actions call this route. Background reads, downloads and
 // file watcher activity must never advance the user's recent-file list.
 register('POST','/api/files/used',async(call,context)=>{
  const input=fileUse.parse(call.body),check=authorize(context);check();
  if(input.id.includes(':'))await sessionManager().download(undefined,input.id);
  else await library.entry(input.id);
  check();return json(await library.recordUse(owner(context),input,check));
 });
 // The two destinations share the same exact-version and permission checks.
 const attach=async(call:RemoteCall,context:RemoteContext,operation:'draft'|'space')=>{
  const space=operation==='space';
  const input=libraryDraft.parse(call.body),{threadId,source,requestId}=input,documents=options.documents;
  if(!documents)throw Object.assign(Error('当前主机尚未提供会话附件。'),{status:503});
  if(isOfficeWorkspace(threadId)||isLibraryWorkspace(threadId))throw Object.assign(Error('请选择目标会话。'),{status:400});
  const check=authorize(context);check();await documents.assertThreadAccess(threadId);
  // Revalidate access to the source even on a receipt replay.
  const resolve=async(verifyVersion=true)=>{
   if(source.kind==='library'){
    if((await library.entry(source.id)).category==='backup')throw Object.assign(Error('备份文件不能添加到会话。'),{status:400});
    return library.source(source.id,source.revision);
   }
   const file=await sessionManager().download(undefined,source.id);
   if(verifyVersion&&file.expectedFileVersion!==source.version)throw Object.assign(Error('来源文件已更新，请重新选择。'),{status:409});
   return file;
  };
  // Enrolling a chat attachment can itself advance its local file version.
  // Check access on retries, and require the exact version on every new write.
  const verified=await resolve(!space);
  const result=await library.prepareAttachment<DraftResult>(owner(context),operation,input,async()=>{
   const file=space?await resolve():verified;
   if(space&&source.kind==='session'){
    await documents.assertThreadAccess(threadId);check();
    const current=await sessionManager().enrollLocal(threadId,source.id,requestId);
    if(current)return {threadId,document:current};
   }
   if(!file.size||file.size>(space?50*1024*1024:draftSizeLimit(file.name)))throw Object.assign(Error('附件为空或超过大小限制。'),{status:413});
   const handle=await openSourceFile(file),bytes=Buffer.alloc(file.size);
   try{
    let offset=0;for await(const chunk of sourceFileChunks(handle,file)){check();offset+=chunk.copy(bytes,offset);}
    if(offset!==file.size||file.expectedSha256&&createHash('sha256').update(bytes).digest('hex')!==file.expectedSha256)throw Object.assign(Error('文件内容已变化，请重新打开。'),{status:409});
   }finally{await handle.close();}
   await resolve();await documents.assertThreadAccess(threadId);check();
   if(space)return {threadId,document:await documents.openBytes(threadId,bytes,file.name,{requestId,convertToPages:false})};
   if(draftImage(file.name)){
    if(!options.codexImages)throw Object.assign(Error('当前主机尚未提供图片附件。'),{status:503});
    return {threadId,attachment:await options.codexImages.save(bytes,file.name,{threadId,requestId})};
   }
   // Match local composer uploads. Joining M and sending are separate, explicit actions.
   return {threadId,document:await documents.attachBytes(threadId,bytes,file.name,{requestId,convertToPages:false})};
  },check);
  check();if(space)options.onChange?.();return json(result);
 };
 register('POST','/api/files/draft',(call,context)=>attach(call,context,'draft'));
 register('POST','/api/files/space',(call,context)=>attach(call,context,'space'));
 register('POST','/api/files/actions',async(call,context)=>{const result=await library.action(owner(context),libraryAction.parse(call.body),authorize(context));options.onChange?.();return json(result);});
 register('POST','/api/files/import',async(call,context)=>{
  const value=libraryImport.parse(call.body);authorize(context)();
  const result=await library.importSource(owner(context),value.requestId,value,async()=>value.path?await describeSourceFile((await checkedHostPath(options.home??homedir(),value.path)).target):await sessionManager().download(undefined,value.referenceId!),authorize(context));options.onChange?.();return json(result);
 });
 register('POST','/api/files/upload',async(call,context,bytes)=>{
  if(!bytes)throw Object.assign(Error('未收到文件内容。'),{status:400});const value=libraryUploadQuery.parse(call.query),name=value.name??'文件';
  const result=await library.ingest(owner(context),value.requestId,{parentId:value.parentId,name,replaceId:value.replaceId,revision:value.revision,category:value.category},{name,mime:'application/octet-stream',size:bytes.length,bytes:Uint8Array.from(bytes)},authorize(context));options.onChange?.();return json(result,201);
 });
 register('GET','/api/files/:id/preview',async call=>json(await library.preview(z.string().uuid().parse(call.params.id),Number(call.query.revision))));
 register('POST','/api/files/:id/session',async(call,context)=>{
  const value=libraryAttach.parse(call.body),documents=options.documents;if(!documents)throw Object.assign(Error('当前主机尚未提供 M 空间。'),{status:503});
  authorize(context)();await documents.assertThreadAccess(value.threadId);
  const document=await library.copyToSession(owner(context),value.requestId,{id:call.params.id,revision:value.revision,threadId:value.threadId},async source=>{
   if(source.size>50*1024*1024)throw Object.assign(Error('加入 M 空间的单个文件目前最大 50 MiB，原文件仍可下载。'),{status:413});
   const handle=await openSourceFile(source);let bytes:Buffer;
   try{bytes=await handle.readFile();if(bytes.length!==source.size||source.expectedSha256&&createHash('sha256').update(bytes).digest('hex')!==source.expectedSha256)throw Object.assign(Error('文件内容已变化，请重新打开。'),{status:409});}finally{await handle.close();}
   // An independent Session copy must not follow an immutable library blob
   // that may eventually be reclaimed after history rotation.
   return documents.openBytes(value.threadId,bytes,source.name,{requestId:value.requestId,convertToPages:false});
  },authorize(context));options.onChange?.();return json(document);
 });
 register('GET','/api/files/:id/download',async call=>({kind:'file',status:200,file:await library.source(z.string().uuid().parse(call.params.id),Number(call.query.revision))}));
 register('GET','/api/files/:id/history',async call=>json(await library.history(z.string().uuid().parse(call.params.id))));
 register('GET','/api/files/:id',async call=>json(await library.entry(z.string().uuid().parse(call.params.id))));
 const prune=setInterval(()=>{void library.syncPrune().catch(()=>{});},60000);prune.unref();
 return {handlers,library,close:async()=>{clearInterval(prune);await syncManager.close();await library.close();},lookupUpload:async(call:RemoteCall,context:RemoteContext,content:{sha256:string;size:number})=>{
  authorize(context)();if(call.operation==='fileSync.block'){const saved=await library.syncBlockReceipt(owner(context),call.params.id,call.params.uploadId,Number(call.params.index),content);return saved?{status:200,body:saved}:undefined;}const value=libraryUploadQuery.parse(call.query),saved=await library.lookupIngest(owner(context),value.requestId,{parentId:value.parentId,name:value.name??'文件',replaceId:value.replaceId,revision:value.revision,category:value.category},content);
  return saved?{status:201,body:saved}:undefined;
 }};
}
