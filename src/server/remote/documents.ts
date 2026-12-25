import {isSessionAgent} from '../../shared/agent-workspace.js';
import type {LibraryOfficeDocuments} from '../library-office.js';
import {libraryOwner} from './host-library.js';
import type {CodexServerService} from '../agent-workbench/service.js';
import {wordReplyPrompt} from '../uw/word-assistance.js';
import {wordAssistanceRequestSchema} from '../../shared/word-assistance.js';
import {sessionInputRequestSchema} from '../../shared/session-files.js';
import type {SessionFileInputs} from '../uw/session-file-inputs.js';
import {collectionQuery,pagesQuery} from '../../shared/remote/collection.js';
import {collectionResponse} from './collection.js';
import {domainBuilder,remoteBytes,json} from './domain.js';
import {DOCUMENTS_CONTRACTS} from '../../shared/remote/documents.js';
import { z } from 'zod';
import type { CodexSendRequest } from '../../shared/codex-sync.js';
import {documentSnapshotLink,type UwDocument} from '../../shared/uw-documents.js';
import type { SessionDetail } from '../../shared/types.js';
import {FileLibrary} from '../uw/file-library.js';
import {FileManager} from '../uw/file-manager.js';
import {managerQuery} from '../../shared/file-manager.js';
import { UwDocuments,documentSaveSchema,documentSendSchema } from '../uw/documents.js';
import { officeSaveSchema } from '../uw/office-content.js';
import {remoteFileUrl} from '../../shared/remote-file-links.js';
import {downloadRemoteFile} from '../uw/remote-files.js';
import {textSavePartSchema,markdownImageQuery,sourceDownloadQuery} from '../../shared/remote/documents.js';
import type {BrowserNetworkPolicy} from '../browser/network.js';
import {isLibraryWorkspace,isOfficeWorkspace} from '../../shared/office-workspace.js';
const uuid=z.string().uuid();
import {documentApplyResultSchema,documentDiscardSchema,documentRestoreSchema,noQuery,revisionQuery,textQuery,previewTextQuery,imageQuery,previewQuery,previewImageQuery,uploadQuery,openSchema,documentOpenSchema,textSaveSchema,textCreateSchema,nativeSaveQuery,libraryQuery,libraryAddSchema} from '../../shared/remote/documents.js';
export interface UwDocumentRouteOptions {
  documents:UwDocuments;libraryDocuments?:LibraryOfficeDocuments;officeDocuments?:UwDocuments;sessionInputs?:SessionFileInputs;
  readSession?:(threadId:string)=>Promise<SessionDetail>;
  onPreferencesChange?:()=>void;
  fileManager?:{sessionLabels?:import('../uw/file-manager.js').SessionLabels;settingsPath:string;registeredOnly?:boolean;projectThreads?:(threadId:string)=>Promise<string[]>};
  wordAssistant?:Pick<CodexServerService,'hasSession'|'sendDocument'|'wordReceipt'>;
  send?:(threadId:string,request:CodexSendRequest,assertAuthorized?:()=>void)=>Promise<unknown>;
  applicationCwd?:(app:'zcode'|'chatgpt'|'butler'|'paint',id:string)=>Promise<string>;
  locateImage?:(app:string,id:string,token:string)=>string|null|undefined;
  locateSource?:(threadId:string,url:string)=>Promise<string|null|undefined>;
  resolveSource?:(threadId:string,url:string)=>Promise<{bytes:Buffer;name:string;sourcePath?:string}>;
  remoteNetwork?:BrowserNetworkPolicy;
}
/** Mounted under /api/uw after the common paired-device auth and CSRF gates. */
export function createDocumentHandlers(options:UwDocumentRouteOptions){
  const {handlers,register}=domainBuilder(DOCUMENTS_CONTRACTS);
  const documents=(id:string)=>{if(!isOfficeWorkspace(id))return options.documents;if(!options.officeDocuments)throw Object.assign(Error('请更新主机后使用独立文档。'),{status:409});return options.officeDocuments;};
  register('POST','/api/uw/codex/sessions/:threadId/documents/text/create',async call=>{noQuery.parse(call.query);return json(await documents(call.params.threadId).createText(uuid.parse(call.params.threadId),textCreateSchema.parse(call.body)));});
  register('GET','/api/uw/codex/sessions/:threadId/documents/inputs/capabilities',async call=>{noQuery.parse(call.query);await documents(call.params.threadId).assertThreadAccess(uuid.parse(call.params.threadId));return json({sessionFiles:!isOfficeWorkspace(call.params.threadId)&&!!options.sessionInputs,preparedInputs:!isOfficeWorkspace(call.params.threadId)&&!!options.sessionInputs});});
  register('POST','/api/uw/codex/sessions/:threadId/documents/inputs',async call=>{noQuery.parse(call.query);if(!options.sessionInputs)throw Object.assign(Error('此主机尚未启用 Session 文件。'),{status:409});return json(await options.sessionInputs.prepare(uuid.parse(call.params.threadId),sessionInputRequestSchema.parse(call.body)));});
  register('GET','/api/uw/codex/sessions/:threadId/documents/inputs/:requestId',async call=>{noQuery.parse(call.query);if(!options.sessionInputs)throw Object.assign(Error('此主机尚未启用 Session 文件。'),{status:404});return json(await options.sessionInputs.receipt(uuid.parse(call.params.threadId),uuid.parse(call.params.requestId)));});
  const previewStores=new Map<UwDocuments,ReturnType<UwDocuments['createPreviewStore']>>();
  const previews=(id:string)=>{const store=documents(id);let preview=previewStores.get(store);if(!preview){preview=store.createPreviewStore();previewStores.set(store,preview);}return preview;};
  for(const prefix of ['previews/',''])register('GET',`/api/uw/codex/sessions/:threadId/documents/${prefix}:docId/markdown-image`,async(call,context)=>{
    const {revision,ref}=markdownImageQuery.parse(call.query);
    const store=prefix?previews(call.params.threadId):documents(call.params.threadId);
    const room=context.principal?.sessionId.startsWith('paired-room:')===true;
    const file=await store.markdownImage(uuid.parse(call.params.threadId),uuid.parse(call.params.docId),revision,ref,room);
    return {kind:'file',status:200,file};
  });
  const previewBase=(threadId:string,id:string)=>`/api/uw/codex/sessions/${threadId}/documents/previews/${id}`;
  const source=async(threadId:string,url:string):Promise<{bytes:Buffer;name:string;sourcePath?:string}>=>{
    if(remoteFileUrl(url)){
      await documents(threadId).assertThreadAccess(threadId);
      return downloadRemoteFile(url,options.remoteNetwork);
    }
    const cached=/^\/api\/uw\/codex\/sessions\/([^/]+)\/documents\/previews\/([^/]+)\/original\/download$/.exec(url);
    if(cached){
      if(cached[1]!==threadId)throw Object.assign(new Error('此文件不在当前会话中。'),{status:404});
      return previews(threadId).downloadOriginal(threadId,uuid.parse(cached[2]));
    }
    if(!options.resolveSource)throw Object.assign(new Error('此文件暂不可用，请输入本机文件地址。'),{status:409});
    return options.resolveSource(threadId,url);
  };
  const previewDocument=(doc:UwDocument):UwDocument=>{
    const path=previewBase(doc.threadId,doc.id);
    return {...doc,sourcePath:'',downloadUrl:`${path}/download?revision=0`,originalDownloadUrl:`${path}/original/download`,...(doc.originalKind?{nativeDownloadUrl:`${path}/original/download`}:{})};
  };
  const library=new FileLibrary(options.documents,options.readSession,options.fileManager?.settingsPath?options.fileManager.settingsPath+'.sources':undefined,options.fileManager?.registeredOnly);
  const manager=new FileManager(options.documents,options.readSession,options.fileManager);
  register('GET','/api/uw/codex/sessions/:threadId/documents/source/download',async call=>({kind:'file',status:200,file:await documents(call.params.threadId).downloadSource(uuid.parse(call.params.threadId),sourceDownloadQuery.parse(call.query).path)}));
  register('GET','/api/uw/codex/sessions/:threadId/documents/manager/download',async call=>({kind:'file',status:200,file:await manager.download(uuid.parse(call.params.threadId),libraryAddSchema.parse(call.query).id)}));
  register('GET','/api/uw/codex/sessions/:threadId/documents/manager/preferences',async call=>{noQuery.parse(call.query);await documents(call.params.threadId).assertThreadAccess(uuid.parse(call.params.threadId));return json(await manager.preferences());});
  register('POST','/api/uw/codex/sessions/:threadId/documents/manager/preferences',async call=>{noQuery.parse(call.query);await documents(call.params.threadId).assertThreadAccess(uuid.parse(call.params.threadId));const result=await manager.updatePreferences(call.body);options.onPreferencesChange?.();return json(result);});
  register('GET','/api/uw/codex/sessions/:threadId/documents/manager',async call=>json(await manager.catalog(uuid.parse(call.params.threadId),managerQuery.parse(call.query))));
  register('POST','/api/uw/codex/sessions/:threadId/documents/manager/settings',async call=>{
    noQuery.parse(call.query);await documents(call.params.threadId).assertThreadAccess(uuid.parse(call.params.threadId));return json(await manager.updateSettings(call.body));
  });
  register('POST','/api/uw/codex/sessions/:threadId/documents/manager/open',async call=>{
    noQuery.parse(call.query);return json(await manager.open(uuid.parse(call.params.threadId),libraryAddSchema.parse(call.body).id));
  });
  register('GET','/api/uw/codex/sessions/:threadId/documents/library',async call=>{
    const query=libraryQuery.parse(call.query);
    return json(await library.list(uuid.parse(call.params.threadId),query.q,query.offset));
  });
  register('POST','/api/uw/codex/sessions/:threadId/documents/library/add',async call=>{
    noQuery.parse(call.query);const body=libraryAddSchema.parse(call.body);
    return json(await library.add(uuid.parse(call.params.threadId),body.id,call.requestId));
  });
  register('GET', '/api/uw/codex/sessions/:threadId/documents', async (call) => {
    const wireQuery = call.query;
    const query=collectionQuery.parse(wireQuery),threadId=uuid.parse(call.params.threadId);
    return json(collectionResponse('documents:'+threadId,(await documents(call.params.threadId).list(threadId,true)).items,query,{preserveOrder:true}), 200);
});
  register('POST', '/api/uw/codex/sessions/:threadId/documents/refresh', async (call) => {
    const wireQuery = call.query;
    const query=pagesQuery.parse(wireQuery);
    // Existing clients and background subscriptions both send an empty body.
    const manual=z.object({syncOriginals:z.literal(true)}).strict().safeParse(call.body).success;
    return json(collectionResponse('documents:'+call.params.threadId,(await documents(call.params.threadId).refresh(uuid.parse(call.params.threadId),!manual)).items,query,{preserveOrder:true}), 200);
});
  register('POST', '/api/uw/codex/sessions/:threadId/documents/:docId/membership', async (call) => {
    const wireQuery = call.query;
    const query=pagesQuery.parse(wireQuery);
    const body = z.object({ member: z.boolean() }).strict().parse(call.body);
    return json(collectionResponse('documents:'+call.params.threadId,(await documents(call.params.threadId).setMembership(uuid.parse(call.params.threadId), uuid.parse(call.params.docId), body.member)).items,query,{preserveOrder:true}), 200);
});
  register('POST','/api/uw/apps/:app/sessions/:sessionId/file-location',async(call,context)=>{
    if(context.principal?.sessionId.startsWith('paired-room:'))throw Object.assign(Error('共享房间不提供主机路径。'),{status:403});
    const app=z.enum(['zcode','chatgpt','butler','paint']).parse(call.params.app),id=call.params.sessionId,body=openSchema.parse(call.body);
    if(!options.applicationCwd)throw Object.assign(Error('会话暂不可用。'),{status:404});
    const cwd=await options.applicationCwd(app,id);
    const token='url' in body?/^\/api\/session-images\/([\w-]+)$/.exec(body.url)?.[1]:null;
    const path='path' in body?body.path:token?options.locateImage?.(app,id,token):undefined;
    if(path===undefined)throw Object.assign(Error('当前会话找不到该文件的位置。'),{status:404});
    const canonical=path===null?null:await UwDocuments.locateFile(path,cwd);
    context.assertAuthorized();return json({path:canonical});
  });
  register('POST','/api/uw/codex/sessions/:threadId/documents/location',async(call,context)=>{
    if(context.principal?.sessionId.startsWith('paired-room:'))throw Object.assign(Error('共享房间不提供主机路径。'),{status:403});
    const id=uuid.parse(call.params.threadId),body=openSchema.parse(call.body);
    await options.documents.assertThreadAccess(id);
    let path:string|null|undefined;
    if('path' in body)path=body.path;
    else{
      const snapshot=documentSnapshotLink(body.url);
      if(snapshot?.threadId===id)path=await options.documents.savedFileLocation(id,snapshot.documentId);
      else if(!snapshot)path=await options.locateSource?.(id,body.url);
    }
    if(path===undefined)throw Object.assign(Error('当前会话找不到该文件的位置，链接可能已过期。'),{status:404});
    if(path===null)return json({path:null});
    const canonical=await options.documents.fileLocation(id,path);
    context.assertAuthorized();
    return json({path:canonical});
  });
  register('POST', '/api/uw/codex/sessions/:threadId/documents/resolve', async (call) => {
    const wireQuery = call.query;
    noQuery.parse(wireQuery);
    const id = uuid.parse(call.params.threadId), body = openSchema.parse(call.body);
    if ('path' in body) {
        const document=await documents(call.params.threadId).resolve(id,body.path);
        // A cached catalogue may still name the original path. Retained files
        // remain readable, but resolving one must not restore M membership.
        const retainedDocument=document?null:await documents(call.params.threadId).resolve(id,body.path,{includeRemoved:true});
        return json({document,...(retainedDocument?{retainedDocument}:{})},200);
    }
    const snapshot=documentSnapshotLink(body.url);
    if(snapshot){
      if(snapshot.threadId!==id)throw Object.assign(new Error('此文件不在当前会话中。'),{status:404});
      const doc=await documents(call.params.threadId).get(id,uuid.parse(snapshot.documentId),snapshot.revision);
      return json({document:await documents(call.params.threadId).resolve(id,doc.sourcePath)},200);
    }
    if (remoteFileUrl(body.url)) {
        await documents(call.params.threadId).assertThreadAccess(id);
        return json({ document: null }, 200);
    }
    const file = await source(id, body.url);
    return json({ document: file.sourcePath ? await documents(call.params.threadId).resolve(id, file.sourcePath) : await documents(call.params.threadId).resolveBytes(id, file.bytes, file.name) }, 200);
});
  register('POST', '/api/uw/codex/sessions/:threadId/documents/preview', async (call) => {
    const wireQuery = call.query;
    noQuery.parse(wireQuery);
    const id = uuid.parse(call.params.threadId), body = openSchema.parse(call.body);
    if ('path' in body)
        return json(previewDocument(await previews(call.params.threadId).open(id, body.path)), 200);
    const snapshot=documentSnapshotLink(body.url);
    if(snapshot){
      if(snapshot.threadId!==id)throw Object.assign(new Error('此文件不在当前会话中。'),{status:404});
      await documents(call.params.threadId).assertThreadAccess(id);
      const file=await(snapshot.native?documents(call.params.threadId).downloadNative(id,uuid.parse(snapshot.documentId),snapshot.revision):documents(call.params.threadId).download(id,uuid.parse(snapshot.documentId),snapshot.revision));
      const original=await documents(call.params.threadId).get(id,snapshot.documentId,snapshot.revision);
      const name=original.notabilityFormat||original.originalKind&&!snapshot.native?file.name:original.name;
      const preview=previewDocument(await previews(call.params.threadId).openBytes(id,file.bytes,name));
      // The display snapshot can be a composed PDF; downloading the original
      // must still deliver the saved native file, including Notability inputs.
      return json({...preview,name:original.name,originalDownloadUrl:original.nativeDownloadUrl??(original.notabilityFormat?original.originalDownloadUrl:original.downloadUrl),...(original.originalKind?{originalKind:original.originalKind,nativeDownloadUrl:original.nativeDownloadUrl}:{} )},200);
    }
    const file = await source(id, body.url);
    return json(previewDocument(file.sourcePath ? await previews(call.params.threadId).open(id, file.sourcePath, file.name) : await previews(call.params.threadId).openBytes(id, file.bytes, file.name)), 200);
});
  register('GET', '/api/uw/codex/sessions/:threadId/documents/previews/:docId', async (call) => {
    const wireQuery = call.query;
    previewQuery.parse(wireQuery);
    return json(previewDocument(await previews(call.params.threadId).get(uuid.parse(call.params.threadId), uuid.parse(call.params.docId))), 200);
});
  register('GET', '/api/uw/codex/sessions/:threadId/documents/previews/:docId/page-sizes', async (call) => {
    const wireQuery = call.query;
    previewQuery.parse(wireQuery);
    return json(await previews(call.params.threadId).pageSizes(uuid.parse(call.params.threadId), uuid.parse(call.params.docId)), 200);
});
  register('GET', '/api/uw/codex/sessions/:threadId/documents/previews/:docId/text', async (call) => {
    const query=previewTextQuery.parse(call.query);
    return json(await previews(call.params.threadId).textContent(uuid.parse(call.params.threadId),uuid.parse(call.params.docId),query.offset),200);
});
  register('GET', '/api/uw/codex/sessions/:threadId/documents/previews/:docId/pages/:page', async (call) => {
    const wireQuery = call.query;
    previewQuery.parse(wireQuery);
    const threadId = uuid.parse(call.params.threadId), id = uuid.parse(call.params.docId), page = z.coerce.number().int().min(1).max(200).parse(call.params.page);
    return json({ ...await previews(call.params.threadId).page(threadId, id, page), imageUrl: `${previewBase(threadId, id)}/pages/${page}/image?revision=0` }, 200);
});
  register('GET', '/api/uw/codex/sessions/:threadId/documents/previews/:docId/pages/:page/image', async (call) => {
    const wireQuery = call.query;
    const query=previewImageQuery.parse(wireQuery);
    return binary( await previews(call.params.threadId).png(uuid.parse(call.params.threadId), uuid.parse(call.params.docId), z.coerce.number().int().min(1).max(200).parse(call.params.page),query.quality), false);
});
  register('GET', '/api/uw/codex/sessions/:threadId/documents/previews/:docId/download', async (call) => {
    const wireQuery = call.query;
    previewQuery.parse(wireQuery);
    return binary( await previews(call.params.threadId).download(uuid.parse(call.params.threadId), uuid.parse(call.params.docId)), true);
});
  register('GET', '/api/uw/codex/sessions/:threadId/documents/previews/:docId/original/download', async (call) => {
    const wireQuery = call.query;
    noQuery.parse(wireQuery);
    return binary( await previews(call.params.threadId).downloadOriginal(uuid.parse(call.params.threadId), uuid.parse(call.params.docId)), true);
});
  register('POST', '/api/uw/codex/sessions/:threadId/documents/open', async (call) => {
    const wireQuery = call.query;
    noQuery.parse(wireQuery);
    const id = uuid.parse(call.params.threadId), body = documentOpenSchema.parse(call.body);
    if ('resultPath' in body) {
      const store=documents(id);
      await store.assertThreadAccess(id);
      return json({received:await store.receiveResultFile(id,body.resultPath,'lookup')??null},200);
    }
    if ('path' in body)
        return json(await documents(call.params.threadId).open(id, body.path,undefined,{convertToPages:isOfficeWorkspace(id),requestId:call.requestId}), 200);
    if (remoteFileUrl(body.url))
        return json({ error: "请先打开文件预览，再选择加入 M 空间。" }, 409);
    const file = await source(id, body.url);
    return json(file.sourcePath ? await documents(call.params.threadId).open(id, file.sourcePath, file.name,{convertToPages:isOfficeWorkspace(id),requestId:call.requestId}) : await documents(call.params.threadId).openBytes(id, file.bytes, file.name,{convertToPages:isOfficeWorkspace(id),requestId:call.requestId}), 200);
});
  register('POST', '/api/uw/codex/sessions/:threadId/documents/upload', async (call, _context, upload) => {
    const { name: uploadName, mime: _uploadMime, ...wireQuery } = call.query;
    const query = uploadQuery.parse(wireQuery), id = uuid.parse(call.params.threadId);
    if (!Buffer.isBuffer(upload))
        return json({ error: "文件上传格式无效，请重新选择文件。" }, 415);
    let name: string;
    try {
        name = decodeURIComponent(z.string().max(3000).parse((uploadName === undefined ? undefined : encodeURIComponent(uploadName)) ?? 'document'));
    }
    catch {
        return json({ error: "文件名无效。" }, 400);
    }
    return json(await(query.membership === "deferred" ? documents(call.params.threadId).attachBytes(id, upload, name,{convertToPages:isOfficeWorkspace(id),requestId:call.requestId}) : documents(call.params.threadId).openBytes(id, upload, name,{convertToPages:isOfficeWorkspace(id),requestId:call.requestId})), 200);
});
  register('GET','/api/uw/codex/sessions/:threadId/documents/:docId/history',async call=>{noQuery.parse(call.query);return json(await documents(call.params.threadId).history(uuid.parse(call.params.threadId),uuid.parse(call.params.docId)));});
  register('GET','/api/uw/codex/sessions/:threadId/documents/:docId/history/:versionId',async call=>{noQuery.parse(call.query);return json(await documents(call.params.threadId).historyDocument(uuid.parse(call.params.threadId),uuid.parse(call.params.docId),uuid.parse(call.params.versionId)));});
  register('POST','/api/uw/codex/sessions/:threadId/documents/:docId/history/restore',async call=>{noQuery.parse(call.query);return json(await documents(call.params.threadId).restore(uuid.parse(call.params.threadId),uuid.parse(call.params.docId),documentRestoreSchema.parse(call.body)));});
  register('POST','/api/uw/codex/sessions/:threadId/documents/:docId/history/discard',async call=>{noQuery.parse(call.query);await documents(call.params.threadId).discardPending(uuid.parse(call.params.threadId),uuid.parse(call.params.docId),documentDiscardSchema.parse(call.body).transactionId);return json({discarded:true});});
  register('POST','/api/uw/codex/sessions/:threadId/documents/:docId/history/apply-result',async call=>{noQuery.parse(call.query);return json(await documents(call.params.threadId).applyResult(uuid.parse(call.params.threadId),uuid.parse(call.params.docId),documentApplyResultSchema.parse(call.body)));});
  register('GET', '/api/uw/codex/sessions/:threadId/documents/:docId', async (call) => {
    const wireQuery = call.query;
    const query = revisionQuery.parse(wireQuery);
    const threadId=uuid.parse(call.params.threadId),docId=uuid.parse(call.params.docId);
    await documents(threadId).assertThreadAccess(threadId);
    return json(query.revision===undefined?await documents(threadId).openCurrent(threadId,docId):await documents(threadId).get(threadId,docId,query.revision),200);
});
  register('GET','/api/uw/codex/sessions/:threadId/documents/:docId/background/page-sizes',async call=>{
    const query=revisionQuery.parse(call.query);
    return json(await documents(call.params.threadId).pageSizes(uuid.parse(call.params.threadId),uuid.parse(call.params.docId),query.revision,true));
  });
  register('GET','/api/uw/codex/sessions/:threadId/documents/:docId/background/pages/:page',async call=>{
    const query=revisionQuery.parse(call.query);
    return json(await documents(call.params.threadId).page(uuid.parse(call.params.threadId),uuid.parse(call.params.docId),z.coerce.number().int().min(1).max(200).parse(call.params.page),query.revision,true));
  });
  register('GET','/api/uw/codex/sessions/:threadId/documents/:docId/background/pages/:page/image',async call=>{
    const query=imageQuery.parse(call.query);
    return binary(await documents(call.params.threadId).png(uuid.parse(call.params.threadId),uuid.parse(call.params.docId),z.coerce.number().int().min(1).max(200).parse(call.params.page),query.revision,true,query.quality),false);
  });
  register('GET', '/api/uw/codex/sessions/:threadId/documents/:docId/page-sizes', async (call) => {
    const wireQuery = call.query;
    const query = revisionQuery.parse(wireQuery);
    return json(await documents(call.params.threadId).pageSizes(uuid.parse(call.params.threadId), uuid.parse(call.params.docId), query.revision), 200);
});
  register('GET', '/api/uw/codex/sessions/:threadId/documents/:docId/pages/:page', async (call) => {
    const wireQuery = call.query;
    const query = revisionQuery.parse(wireQuery);
    return json(await documents(call.params.threadId).page(uuid.parse(call.params.threadId), uuid.parse(call.params.docId), z.coerce.number().int().min(1).max(200).parse(call.params.page), query.revision), 200);
});
  const binary=(file:{bytes:Buffer;mime:string;name:string},attachment:boolean)=>remoteBytes(file.bytes,file.mime,{
    'Content-Type':file.mime,'X-Content-Type-Options':'nosniff','Cache-Control':'no-store',
    'Content-Security-Policy':"sandbox; default-src 'none'",'Content-Disposition':`${attachment?'attachment':'inline'}; filename*=UTF-8''${encodeURIComponent(file.name)}`
  },file.name);
  register('POST','/api/uw/codex/sessions/:threadId/documents/:docId/native-copy',async call=>{const file=await documents(call.params.threadId).exportOfficeCopy(uuid.parse(call.params.threadId),uuid.parse(call.params.docId),officeSaveSchema.parse(call.body));return binary({...file,mime:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'},true);});
  register('GET', '/api/uw/codex/sessions/:threadId/documents/:docId/pages/:page/image', async (call) => {
    const wireQuery = call.query;
    const query = imageQuery.parse(wireQuery);
    return binary( await documents(call.params.threadId).png(uuid.parse(call.params.threadId), uuid.parse(call.params.docId), z.coerce.number().int().min(1).max(200).parse(call.params.page), query.revision,false,query.quality), false);
});
  register('GET', '/api/uw/codex/sessions/:threadId/documents/:docId/download', async (call) => {
    const wireQuery = call.query;
    const query = revisionQuery.parse(wireQuery);
    return binary( await documents(call.params.threadId).download(uuid.parse(call.params.threadId), uuid.parse(call.params.docId), query.revision), true);
});
  register('GET', '/api/uw/codex/sessions/:threadId/documents/:docId/original/download', async (call) => {
    const wireQuery = call.query;
    noQuery.parse(wireQuery);
    return binary( await documents(call.params.threadId).downloadOriginal(uuid.parse(call.params.threadId), uuid.parse(call.params.docId)), true);
});
  register('GET', '/api/uw/codex/sessions/:threadId/documents/:docId/native/download', async (call) => {
    const wireQuery = call.query;
    const query = revisionQuery.parse(wireQuery);
    return binary( await documents(call.params.threadId).downloadNative(uuid.parse(call.params.threadId), uuid.parse(call.params.docId), query.revision), true);
});
  register('GET', '/api/uw/codex/sessions/:threadId/documents/:docId/content', async (call) => {
    const wireQuery = call.query;
    const query = revisionQuery.parse(wireQuery);
    return json(await documents(call.params.threadId).content(uuid.parse(call.params.threadId), uuid.parse(call.params.docId), query.revision), 200);
});
  register('GET','/api/uw/codex/sessions/:threadId/documents/:docId/text',async call=>{
    const query=textQuery.parse(call.query);
    return json(await documents(call.params.threadId).textContent(uuid.parse(call.params.threadId),uuid.parse(call.params.docId),query.revision,query.offset));
  });
  register('POST','/api/uw/codex/sessions/:threadId/documents/:docId/text',async call=>{
    noQuery.parse(call.query);
    return json(await documents(call.params.threadId).saveText(uuid.parse(call.params.threadId),uuid.parse(call.params.docId),textSaveSchema.parse(call.body)));
  });
  register('POST','/api/uw/codex/sessions/:threadId/documents/:docId/text/parts',async call=>json(await documents(call.params.threadId).saveTextPart(uuid.parse(call.params.threadId),uuid.parse(call.params.docId),textSavePartSchema.parse(call.body))));
  register('POST','/api/uw/codex/sessions/:threadId/documents/:docId/native',async(call,_context,upload)=>{
    const {requestId,revision}=nativeSaveQuery.parse(call.query);
    if(!Buffer.isBuffer(upload))return json({error:'请上传 DOCX 文件内容。'},415);
    return json(await documents(call.params.threadId).saveNative(uuid.parse(call.params.threadId),uuid.parse(call.params.docId),{requestId,revision},upload));
  });
  register('POST', '/api/uw/codex/sessions/:threadId/documents/:docId/content', async (call) => {
    const wireQuery = call.query;
    noQuery.parse(wireQuery);
    return json(await documents(call.params.threadId).saveContent(uuid.parse(call.params.threadId), uuid.parse(call.params.docId), officeSaveSchema.parse(call.body)), 200);
});
  register('POST', '/api/uw/codex/sessions/:threadId/documents/:docId/save', async (call) => {
    const wireQuery = call.query;
    noQuery.parse(wireQuery);
    return json(await documents(call.params.threadId).save(uuid.parse(call.params.threadId), uuid.parse(call.params.docId), documentSaveSchema.parse(call.body)), 200);
});
  register('GET','/api/uw/codex/sessions/:threadId/documents/:docId/word-assistance',async call=>json(await documents(call.params.threadId).wordAssistance(uuid.parse(call.params.threadId),uuid.parse(call.params.docId),call.query.requestId as string|undefined,options.wordAssistant?.wordReceipt.bind(options.wordAssistant))));
  register('POST','/api/uw/codex/sessions/:threadId/documents/:docId/word-assistance',async (call,context)=>{
    if(!options.send||!options.readSession)throw Object.assign(Error('此主机尚未启用会话辅助。'),{status:409});
    const body=wordAssistanceRequestSchema.parse(call.body);if(isOfficeWorkspace(body.targetThreadId)||isLibraryWorkspace(body.targetThreadId))throw Object.assign(Error('请选择辅助会话。'),{status:400});
    const detail=await options.readSession(body.targetThreadId);
    if(detail.session.id!==body.targetThreadId||detail.session.archived||detail.session.provider!=='codex')throw Object.assign(Error('所选会话暂不可用。'),{status:409});
    const assistant=!body.sheet&&options.wordAssistant?.hasSession(body.targetThreadId)?options.wordAssistant:undefined;
    const request=await documents(call.params.threadId).buildWordAssistance(uuid.parse(call.params.threadId),uuid.parse(call.params.docId),body,!!assistant);
    const guard=()=>{context.assertAuthorized();context.signal.throwIfAborted();};guard();
    return json(assistant?await assistant.sendDocument(body.targetThreadId,request,{note:body.note,prompt:wordReplyPrompt(body),beforeDispatch:async()=>guard()}):await options.send(body.targetThreadId,request,guard),202);
  });
  register('POST', '/api/uw/codex/sessions/:threadId/documents/:docId/send', async (call,context) => {
    const wireQuery = call.query;
    noQuery.parse(wireQuery);
    if (!options.send)
        return json({ error: "Codex 发送连接尚未启用。" }, 409);
    const id = uuid.parse(call.params.threadId), body = documentSendSchema.parse(call.body),target=body.targetThreadId??id;
    if(isOfficeWorkspace(target)||isLibraryWorkspace(target))throw Object.assign(Error('请选择辅助会话后再发送。'),{status:400});
    if(body.targetThreadId){
      if(!options.readSession)throw Object.assign(Error('此主机尚不支持选择辅助会话。'),{status:409});
      const detail=await options.readSession(target);
      if(detail.session.id!==target||detail.session.archived||!isSessionAgent(detail.session.provider))throw Object.assign(Error('所选会话暂不可用，请重新选择。'),{status:409});
    }
    const request = await documents(id).buildDispatch(id, uuid.parse(call.params.docId), body.revision, {requestId:body.requestId,note:body.note,draft:body.draft,...(body.focusPage?{focusPage:body.focusPage}:{}),...(body.targetThreadId?{targetThreadId:body.targetThreadId}:{})});
    const guard=()=>{context.assertAuthorized();context.signal.throwIfAborted();};guard();
    return json(await options.send(target, request,guard), 202);
});
  // The reserved library namespace accepts only editor operations. In
  // particular it never falls through to thread import, M membership, source
  // path download, or task/assistant operations in the normal UW store.
  for(const [operation,original] of Object.entries(handlers)){
    handlers[operation]=async(call,context,upload)=>{
      if(!isLibraryWorkspace(call.params.threadId))return original(call,context,upload);
      const library=options.libraryDocuments,id=call.params.docId;
      if(!library)throw Object.assign(Error('请更新主机后再编辑文件库原件。'),{status:409});
      const guard=()=>{context.assertAuthorized();context.signal.throwIfAborted();};guard();
      const scope='documents.getCodexSessionsByThreadIdDocumentsByDocId';
      switch(operation){
        case scope:{const document=await library.get(id,revisionQuery.parse(call.query).revision);guard();return json(document);}
        case scope+'NativeDownload':{const result=await library.download(id,revisionQuery.parse(call.query).revision);guard();return binary(result,true);}
        case scope+'Text':{const query=textQuery.parse(call.query),result=await library.text(id,query.revision,query.offset);guard();return json(result);}
        case 'documents.postCodexSessionsByThreadIdDocumentsByDocIdText':return json(await library.saveText(libraryOwner(context),guard,id,textSaveSchema.parse(call.body)));
        case scope+'Content':{const result=await library.content(id,revisionQuery.parse(call.query).revision);guard();return json(result);}
        case 'documents.postCodexSessionsByThreadIdDocumentsByDocIdContent':
          return json(await library.saveContent(libraryOwner(context),guard,id,officeSaveSchema.parse(call.body)));
        case 'documents.postCodexSessionsByThreadIdDocumentsByDocIdNative':{
          if(!Buffer.isBuffer(upload))return json({error:'请上传编辑后的原件内容。'},415);
          return json(await library.saveBytes(libraryOwner(context),guard,id,nativeSaveQuery.parse(call.query),upload,'native'));
        }
        default:throw Object.assign(Error('文件库原件不支持此会话操作。'),{status:405});
      }
    };
  }
  return handlers;
}

export {createUwHandlers} from '../uw/routes.js';
