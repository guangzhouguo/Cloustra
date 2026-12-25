import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {z} from 'zod';
import type {RemoteCall} from '../../shared/remote/contracts.js';
import type {RemoteOutcome} from './types.js';
import type {DirectPrincipal} from '../direct-manager.js';
import type {AppOptions} from '../app.js';
import {PaintSpace} from '../paint-space.js';
import {LayeredPaint} from '../paint-layered.js';
import {checkedPaintPath} from '../paint-files.js';
import {modelIdSchema} from '../../shared/model-service.js';
import {isOfficeWorkspace} from '../../shared/office-workspace.js';

const uuid=z.string().uuid(),hash=z.string().regex(/^[a-f0-9]{64}$/);
const locatorSchema=z.discriminatedUnion('kind',[
 z.object({kind:z.literal('unavailable')}).strict(),
 z.object({kind:z.literal('accepted')}).strict(),
 z.object({kind:z.literal('empty')}).strict(),
 z.object({kind:z.literal('model'),model:modelIdSchema}).strict(),
 z.object({kind:z.literal('paint-entry'),id:uuid,revision:hash,layered:z.boolean(),shape:z.enum(['entry','canvas'])}).strict(),
 z.object({kind:z.literal('paint-commit'),id:uuid,revision:hash,sha256:hash}).strict(),
 z.object({kind:z.literal('document'),threadId:uuid,id:uuid,revision:z.number().int().min(0).max(100),wrapped:z.boolean()}).strict(),
 z.object({kind:z.literal('browser-job'),id:uuid}).strict(),
 z.object({kind:z.literal('codex-settings'),id:uuid}).strict(),
 z.object({kind:z.literal('agent-settings'),id:uuid}).strict(),
 z.object({kind:z.literal('codex-answer'),id:uuid,requestId:z.string().min(1).max(200),status:z.enum(['resolved','pending'])}).strict(),
 z.object({kind:z.literal('workspace-project'),id:uuid}).strict(),
 z.object({kind:z.literal('workspace-project-order'),revision:hash}).strict(),
 z.object({kind:z.literal('workspace-import'),importedProjects:z.number().int().nonnegative(),importedSessions:z.number().int().nonnegative()}).strict(),
 z.object({kind:z.literal('workspace-project-state'),id:uuid,requestedProjectId:uuid.optional(),removed:z.boolean(),preservedSessions:z.number().int().nonnegative()}).strict(),
 z.object({kind:z.literal('workspace-connection'),id:uuid,connected:z.boolean(),note:z.enum(['','会话已保存在 App，Codex 连接尚未就绪。'])}).strict(),
]);
const referenceSchema=z.object({version:z.literal(1),operation:z.string().min(1).max(120),status:z.number().int().min(200).max(499),digest:hash,locator:locatorSchema}).strict();
export type ReceiptLocator=z.infer<typeof locatorSchema>;
export type ReceiptReference=z.infer<typeof referenceSchema>;
export type ReceiptResultReader=(principal:DirectPrincipal,reference:ReceiptReference)=>unknown|Promise<unknown>;
export function canonicalReceipt(value:unknown):string {
 if(Array.isArray(value))return '['+value.map(canonicalReceipt).join(',')+']';
 if(value&&typeof value==='object')return '{'+Object.entries(value).filter(([,v])=>v!==undefined).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([key,v])=>JSON.stringify(key)+':'+canonicalReceipt(v)).join(',')+'}';
 return JSON.stringify(value)??'null';
}
export const receiptResultDigest=(outcome:RemoteOutcome)=>createHash('sha256').update(canonicalReceipt(outcome.kind==='json'?{kind:'json',status:outcome.status,body:outcome.body}:null)).digest('hex');
export function parseReceiptReference(value:unknown){return referenceSchema.safeParse(value);}
/** Projection is a closed per-operation allowlist, never a JSON body copy.
 * IDs/revisions locate existing domain material. Scalars below describe only
 * fixed acknowledgements. No body, path, filename, text or nested payload slot. */
export function projectReceiptReference(call:RemoteCall,result:Extract<RemoteOutcome,{kind:'json'}>,content?:{sha256:string}):ReceiptReference {
 const body=result.body as Record<string,unknown>|undefined;let locator:ReceiptLocator={kind:'unavailable'};
 if(result.status<400){
  switch(call.operation){
   case 'core.stopTask':locator={kind:'accepted'};break;
   case 'core.settings':locator={kind:'model',model:(call.body as {model:string}).model};break;
   case 'paint.deletePaintLibraryById':case 'clipboard.write':locator={kind:'empty'};break;
   case 'paint.postPaintLibraryOpen':case 'paint.postPaintLibraryUpload':case 'paint.postPaintCanvas':{
    const entry=(call.operation==='paint.postPaintCanvas'?body?.entry:body) as Record<string,unknown>|undefined;
    if(uuid.safeParse(entry?.id).success&&hash.safeParse(entry?.revision).success)locator={kind:'paint-entry',id:entry!.id as string,revision:entry!.revision as string,layered:entry!.layered===true,shape:call.operation==='paint.postPaintCanvas'?'canvas':'entry'};
    break;
   }
   case 'paint.postPaintRegionsByIdCompose':
    if(content&&hash.safeParse(body?.revision).success)locator={kind:'paint-commit',id:call.params.id,revision:body!.revision as string,sha256:content.sha256};
    break;
   case 'documents.postCodexSessionsByThreadIdDocumentsOpen':case 'documents.postCodexSessionsByThreadIdDocumentsUpload':case 'documents.postCodexSessionsByThreadIdDocumentsResolve':{
    const wrapped=call.operation.endsWith('Resolve'),document=(wrapped?body?.document:body) as Record<string,unknown>|undefined;
    if(uuid.safeParse(document?.id).success&&z.number().int().min(0).max(100).safeParse(document?.revision).success)locator={kind:'document',threadId:call.params.threadId,id:document!.id as string,revision:document!.revision as number,wrapped};
    break;
   }
   case 'browser.postBrowserJobsByIdStop':locator={kind:'browser-job',id:call.params.id};break;
   case 'codex.updateSettings':locator={kind:'codex-settings',id:call.params.id};break;
   case 'codex.answer':{
    const requestId=(call.body as {requestId:string}).requestId;
    if(body?.threadId===call.params.id&&body.requestId===requestId&&requestId.length<=200&&(body.status==='resolved'||body.status==='pending'))locator={kind:'codex-answer',id:call.params.id,requestId,status:body.status};
    break;
   }
   case 'workspace.createProject':if(uuid.safeParse(body?.id).success)locator={kind:'workspace-project',id:body!.id as string};break;
   case 'workspace.importSelection':if(body?.completed===true&&z.number().int().nonnegative().safeParse(body.importedProjects).success&&z.number().int().nonnegative().safeParse(body.importedSessions).success)locator={kind:'workspace-import',importedProjects:body.importedProjects as number,importedSessions:body.importedSessions as number};break;
   case 'workspace.reorderProjects':if(hash.safeParse(body?.revision).success)locator={kind:'workspace-project-order',revision:body!.revision as string};break;
   case 'workspace.removeProject':case 'workspace.restoreProject':
    if(uuid.safeParse(body?.projectId).success&&typeof body?.removed==='boolean'&&z.number().int().nonnegative().safeParse(body?.preservedSessions).success
      &&(body.requestedProjectId===undefined||body.requestedProjectId===call.params.id)){
     locator={kind:'workspace-project-state',id:body.projectId as string,removed:body.removed,preservedSessions:body.preservedSessions as number,
      ...(body.requestedProjectId!==undefined?{requestedProjectId:call.params.id}:{})};
    }
    break;
   case 'workspace.createSession':case 'workspace.connect':{
    const session=body?.session as Record<string,unknown>|undefined;
    if(uuid.safeParse(session?.id).success&&typeof body?.connected==='boolean'&&(body.note===''||body.note==='会话已保存在 App，Codex 连接尚未就绪。'))locator={kind:'workspace-connection',id:session!.id as string,connected:body.connected,note:body.note};
    break;
   }
   case 'codex.updateAgentSettings':locator={kind:'agent-settings',id:call.params.id};break;
  }
 }
 return referenceSchema.parse({version:1,operation:call.operation,status:result.status,digest:receiptResultDigest(result),locator});
}
export function resolveStaticReceipt(locator:ReceiptLocator):{resolved:true;body:unknown}|{resolved:false}{
 if(locator.kind==='workspace-project-state')return {resolved:true,body:{projectId:locator.id,removed:locator.removed,
  preservedSessions:locator.preservedSessions,...(locator.requestedProjectId?{requestedProjectId:locator.requestedProjectId}:{})}};
 if(locator.kind==='workspace-import')return {resolved:true,body:{importedProjects:locator.importedProjects,importedSessions:locator.importedSessions,completed:true}};
 switch(locator.kind){case 'accepted':return {resolved:true,body:{accepted:true}};case 'empty':return {resolved:true,body:undefined};case 'model':return {resolved:true,body:{model:locator.model}};case 'codex-answer':return {resolved:true,body:{threadId:locator.id,requestId:locator.requestId,status:locator.status}};default:return {resolved:false};}
}
/** Read existing domain stores only; never invoke mutation handlers, refresh,
 * imports, compose or export-start to recover a missing result. The ledger
 * rechecks pairing/preview authorization before and after this reader awaits. */
export function createReceiptResultReader(options:Pick<AppOptions,'dataDir'|'projectRoot'|'paintHome'|'uwDocuments'|'browser'|'codexSettings'|'workspace'>,officeDocuments?:AppOptions['uwDocuments']):ReceiptResultReader {
 const paint=new PaintSpace({dataDir:options.dataDir,home:options.paintHome}),layered=new LayeredPaint({dataDir:options.dataDir,projectRoot:options.projectRoot,home:options.paintHome});
 return async(_principal,{locator})=>{
  switch(locator.kind){
   case 'paint-entry':{
    if(locator.layered){const project=await layered.read(locator.id);if(project.revision!==locator.revision)throw Error('Result changed');return layered.entry(project);}
    const saved=await paint.read(locator.id);if(saved.revision!==locator.revision)throw Error('Result changed');
    const entry=saved.entry;
    return locator.shape==='entry'?entry:{name:entry.name,path:saved.path,source:entry.source,revision:entry.revision,syncsOriginal:entry.syncsOriginal,entry,format:entry.format,note:entry.note};
   }
   case 'paint-commit':{
    // This journal is already written by flat-paint's business transaction.
    // Its patch hash and region ID locate the original immutable commit.
    const commit=JSON.parse(await readFile(join(options.dataDir,'paint-regions',locator.id,`commit-${locator.sha256}.json`),'utf8'));
    if(!commit.complete||commit.afterRevision!==locator.revision)throw Error('Original commit unavailable');
    await checkedPaintPath(paint.home,commit.response.path);
    return commit.response;
   }
   case 'document':{
    const documents=isOfficeWorkspace(locator.threadId)?officeDocuments:options.uwDocuments;
    if(!documents)throw Error('Domain unavailable');
    await documents.assertThreadAccess(locator.threadId);
    const document=await documents.get(locator.threadId,locator.id,locator.revision);
    // resolve()/resolveBytes() identify the selected source separately from
    // the plain get() descriptor. Its ID is already in the bounded locator.
    return locator.wrapped?{document:{...document,latestSourceId:document.id}}:document;
   }
   case 'browser-job':if(options.browser)return options.browser.get(locator.id);break;
   case 'workspace-project-order':if(options.workspace){const order=options.workspace.projectOrder();if(order.revision!==locator.revision)throw Error('Result changed');return order;}break;
   case 'workspace-project':if(options.workspace)return options.workspace.getProject(locator.id);break;
   case 'workspace-connection':if(options.workspace)return {session:options.workspace.displaySession(locator.id),connected:locator.connected,note:locator.note};break;
   case 'agent-settings':if(options.workspace)return options.workspace.settings(locator.id);break;
   case 'codex-settings':if(options.codexSettings)return {threadId:locator.id,status:'updated',settings:await options.codexSettings.list(locator.id)};break;
  }
  throw Error('Original result unavailable');
 };
}
