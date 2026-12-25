import {AUTO_COLLABORATION_ROOM_PATH} from '../shared/collaboration.js';
import {createHash} from 'node:crypto';
import {z} from 'zod';
import {CORE_CONTRACTS,CORE_UPLOAD_CONTRACTS} from '../shared/remote/core.js';
import {CODEX_CONTRACTS} from '../shared/remote/codex.js';
import {CODEX_SERVER_CONTRACTS} from '../shared/remote/agent-workbench.js';
import {WORKSPACE_CONTRACTS} from '../shared/remote/workspace.js';
import {DOCUMENTS_CONTRACTS} from '../shared/remote/documents.js';
import {COLLABORATION_BUILDING_ID} from '../shared/collaboration.js';
import {documentSnapshotLink} from '../shared/uw-documents.js';
import {contract,uuidParams} from '../shared/remote/contracts.js';

/** Receiver-owned, current membership. Never derive these IDs from a request,
 * a gateway assertion, the native sidebar, or a cached browser directory. */
export interface PairedRoomScope {
 roomIds:readonly string[];
 roomNames?:readonly string[];
 threadRevision?:(id:string)=>number;
 sessions:ReadonlyArray<{id:string;projectId:string;nativeThreadId:string|null;executionDriver?:string;agent?:string;title?:string;archived?:boolean;updatedAt?:string}>;
 /** Optional receiver-verified attachment bindings; missing/legacy bindings fail closed. */
 attachmentThreadIds?:ReadonlyMap<string,string>;
 sessionImageThreadIds?:ReadonlyMap<string,string>;
}
export interface PairedRoomRequest {method:string;path:string;query?:Record<string,unknown>;body?:unknown}
type ResponseFilter='passthrough'|'bootstrap'|'directory'|'town-layout'|'room-layout'|'session-reads'|'server-directory'|'apps'|'bridge'|'file-manager'|'file-preferences';
export interface PairedRoomDecision {operation:string;response:ResponseFilter;responseKind:'json'|'file';threadId?:string}
type Domain='global'|'workspace'|'native'|'server'|'file'|'room'|'create'|'server-connect'|'reads'|'image'|'session-image';
type Rule={domain:Domain;response:ResponseFilter};
const deny=()=>Object.assign(Error('此连接仅能访问已授权协作房间内的会话。'),{status:403,code:'PAIRED_ROOM_DENIED'});
const object=(value:unknown):Record<string,unknown>=>value!==null&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{};
const rows=(value:unknown):Record<string,unknown>[]=>Array.isArray(value)?value.map(object):[];
const pick=(value:unknown,keys:readonly string[])=>Object.fromEntries(keys.filter(key=>Object.hasOwn(object(value),key)).map(key=>[key,object(value)[key]]));
const rules=new Map<string,Rule>();
const add=(domain:Domain,operations:readonly string[],response:ResponseFilter='passthrough')=>{for(const operation of operations)rules.set(operation,{domain,response});};
add('global',['workspace.createProject','core.health']);add('global',['core.bootstrap'],'bootstrap');add('global',['core.apps'],'apps');
add('global',['codex.bridge'],'bridge');add('global',['workspace.directory'],'directory');
add('global',['workspace.townLayout'],'town-layout');add('global',['workspace.townRoomLayout'],'room-layout');
add('global',['codexServer.directory'],'server-directory');
add('reads',['workspace.sessionReads','workspace.updateSessionReads'],'session-reads');
add('workspace',['workspace.session','workspace.sync','workspace.history','workspace.search','workspace.record','workspace.connect','workspace.renameSession','workspace.roomCoordination','workspace.roomMessage','workspace.roomAction']);
add('room',['workspace.roomMain','workspace.projectRecord','workspace.sessionOptions']);add('create',['workspace.createSession']);
add('server-connect',['codexServer.connect']);
add('native',['core.session','core.legacySession','core.appContext','codex.history','codex.sync','codex.deliveries','codex.send','codex.interactions','codex.interactionSubmission','codex.answer','codex.dismiss','codex.autoApproval','codex.approvalActivity','codex.queue','codex.queueAction','codex.settings','codex.updateSettings','codex.agentSettings','codex.updateAgentSettings','codex.renameSession']);
// The existing receipt handler explicitly supports both execution drivers.
add('file',['codex.deliveries']);
add('server',['codexServer.session','codexServer.sync','codexServer.history','codexServer.capabilities','codexServer.settings','codexServer.send','codexServer.stop','codexServer.answer']);
add('image',['core.uploadCodexImage']);
add('image',['pairedRoom.uploadReceipt']);
add('session-image',['core.sessionImage']);
add('file',['documents.fileManagerCatalog'],'file-manager');
add('file',['documents.fileManagerPreferences'],'file-preferences');
add('file',['documents.fileManagerOpen','documents.fileManagerDownload','documents.postCodexSessionsByThreadIdDocumentsResolve','documents.postCodexSessionsByThreadIdDocumentsPreview',
 'documents.previewMarkdownImage','documents.getCodexSessionsByThreadIdDocumentsPreviewsByDocId','documents.getCodexSessionsByThreadIdDocumentsPreviewsByDocIdText','documents.getCodexSessionsByThreadIdDocumentsPreviewsByDocIdPageSizes','documents.getCodexSessionsByThreadIdDocumentsPreviewsByDocIdPagesByPage','documents.getCodexSessionsByThreadIdDocumentsPreviewsByDocIdPagesByPageImage','documents.getCodexSessionsByThreadIdDocumentsPreviewsByDocIdDownload','documents.getCodexSessionsByThreadIdDocumentsPreviewsByDocIdOriginalDownload']);
// These exact routes already resolve document IDs inside the supplied thread.
// No source/download, open/resolve/preview locators, library or global manager.
add('file',[
 'documents.markdownImage','documents.createText','documents.sessionFilesCapability','documents.prepareSessionInputs','documents.sessionInputsReceipt',
 'documents.getCodexSessionsByThreadIdDocuments','documents.postCodexSessionsByThreadIdDocumentsRefresh',
 'documents.postCodexSessionsByThreadIdDocumentsByDocIdMembership','documents.postCodexSessionsByThreadIdDocumentsUpload',
 'documents.getCodexSessionsByThreadIdDocumentsByDocId','documents.documentHistory','documents.documentHistoryVersion','documents.documentRestore','documents.documentDiscard','documents.documentApplyResult',
 'documents.getCodexSessionsByThreadIdDocumentsByDocIdBackgroundPageSizes','documents.getCodexSessionsByThreadIdDocumentsByDocIdBackgroundPagesByPage','documents.getCodexSessionsByThreadIdDocumentsByDocIdBackgroundPagesByPageImage',
 'documents.getCodexSessionsByThreadIdDocumentsByDocIdText','documents.postCodexSessionsByThreadIdDocumentsByDocIdText','documents.textSavePart',
 'documents.postCodexSessionsByThreadIdDocumentsByDocIdNative','documents.getCodexSessionsByThreadIdDocumentsByDocIdPageSizes','documents.getCodexSessionsByThreadIdDocumentsByDocIdPagesByPage','documents.getCodexSessionsByThreadIdDocumentsByDocIdPagesByPageImage',
 'documents.getCodexSessionsByThreadIdDocumentsByDocIdDownload','documents.getCodexSessionsByThreadIdDocumentsByDocIdOriginalDownload','documents.getCodexSessionsByThreadIdDocumentsByDocIdNativeDownload',
 'documents.getCodexSessionsByThreadIdDocumentsByDocIdContent','documents.postCodexSessionsByThreadIdDocumentsByDocIdContent','documents.postCodexSessionsByThreadIdDocumentsByDocIdSave','documents.postCodexSessionsByThreadIdDocumentsByDocIdSend',
 'documents.getCodexSessionsById','documents.getCodexSessionsByIdArtifacts','documents.uwMessageFile','documents.postCodexSessionsByIdMessages','documents.postCodexSessionsByIdTasksByTaskIdStop',
]);
const receiptContract=contract('pairedRoom.uploadReceipt','GET','/api/upload-receipts/:id',{params:uuidParams,query:z.object({kind:z.literal('codex-images'),threadId:z.string().uuid()}).strict()});
const compiled=[...CORE_CONTRACTS,...CORE_UPLOAD_CONTRACTS,...CODEX_CONTRACTS,...CODEX_SERVER_CONTRACTS,...WORKSPACE_CONTRACTS,...DOCUMENTS_CONTRACTS,receiptContract]
 .filter(contract=>rules.has(contract.operation)).map(contract=>{
  const names:string[]=[];const pattern=contract.path.split('/').map(part=>part.startsWith(':')?(names.push(part.slice(1)),'([^/]+)'):part.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('/');
  return {contract,names,pattern:new RegExp('^'+pattern+'$')};
 });
/** Exact reviewed contract metadata, used only to choose a bounded parser before authorization. */
export function pairedRoomBodyKind(method:string,path:string){
 const match=compiled.find(row=>row.contract.method===(method==='HEAD'?'GET':method)&&row.pattern.test(path));
 if(!match)throw deny();return {kind:match.contract.bodyKind,limit:match.contract.bodyLimit};
}
function parse(schema:z.ZodType,value:unknown){
 const result=schema.safeParse(value);if(!result.success)throw deny();
 // Several historical contracts strip unknown keys; a restricted capability
 // must not silently admit a new field before it has been reviewed here.
 if(Object.keys(object(value)).some(key=>!Object.hasOwn(object(result.data),key)))throw deny();
 return result.data;
}
const projectKeys=['id','name','roots','nativeProjectId','collaboration','recordUrl'] as const;
const sessionKeys=['id','projectId','title','cwd','nativeThreadId','executionDriver','agent','collaboration','archived','updatedAt','pendingInteractionCount','nativeRunState','recordUrl'] as const;
const summaryKeys=['id','provider','title','cwd','model','updatedAt','archived','state','stateSource','pendingInteractionCount'] as const;
const serverKeys=['id','projectId','title','cwd','nativeThreadId','state','turnId','model','effort','error','updatedAt','permissionMode','inferenceSource','pendingCount'] as const;

/** Construct per request from the receiver's current workspace. Recheck after
 * asynchronous preparation and immediately before mutation/file dispatch;
 * ordinary auth, CSRF, document ownership and body limits remain mandatory.
 * General WebSockets/direct/transfer IDs are intentionally not authorized.
 * Global layout POSTs replace the entire host layout, so are read-only here. */
export function createPairedRoomPolicy(scope:PairedRoomScope){
 const rooms=new Set(scope.roomIds.map(id=>z.string().uuid().parse(id)));
 const sessions=new Map<string,PairedRoomScope['sessions'][number]>(),native=new Set<string>(),server=new Set<string>();
 for(const row of scope.sessions){
  if(!rooms.has(row.projectId))continue;
  z.string().uuid().parse(row.id);if(sessions.has(row.id))throw deny();sessions.set(row.id,{...row});
  if(row.executionDriver==='codex-server')server.add(row.id);
  else if(row.executionDriver===undefined&&(!row.agent||row.agent==='codex')&&row.nativeThreadId)native.add(z.string().uuid().parse(row.nativeThreadId));
 }
 const files=new Set([...native,...server]),readIds=new Set([...sessions.keys(),...files]);
 for(const row of sessions.values())readIds.add(`${row.agent??'codex'}:${row.nativeThreadId??row.id}`);
 const attachments=new Map(scope.attachmentThreadIds??[]);
 const sessionImages=new Map(scope.sessionImageThreadIds??[]);
 const member=(set:ReadonlySet<string>,id:unknown)=>typeof id==='string'&&set.has(id);
 const hasSession=(id:unknown)=>typeof id==='string'&&sessions.has(id);
 const project=(row:Record<string,unknown>)=>member(rooms,row.id);
 const session=(row:Record<string,unknown>)=>hasSession(row.id)&&sessions.get(row.id as string)!.projectId===row.projectId;
 const boundAttachments=(ids:unknown,threadId:string)=>{if(ids!==undefined&&(!Array.isArray(ids)||ids.some(id=>typeof id!=='string'||attachments.get(id)!==threadId)))throw deny();};
 const decisions=new WeakSet<object>();
 const authorize=(request:PairedRoomRequest):PairedRoomDecision=>{
  const {path}=request,method=request.method==='HEAD'?'GET':request.method;
  if(!path.startsWith('/')||path.startsWith('//')||/[\\%?#\x00-\x20\x7f]/.test(path)||path.split('/').some(part=>part==='.'||part==='..'))throw deny();
  const query=request.query??{};
  if(Object.getPrototypeOf(query)!==Object.prototype&&Object.getPrototypeOf(query)!==null||Object.values(query).some(value=>typeof value!=='string'))throw deny();
  for(const {contract,names,pattern} of compiled){
   if(contract.method!==method)continue;const match=pattern.exec(path);if(!match)continue;
   const params=object(parse(contract.params,Object.fromEntries(names.map((name,index)=>[name,match[index+1]]))));
   parse(contract.query,query);
   const body=contract.bodyKind==='binary'?{}:object(parse(contract.body,request.body));
   const rule=rules.get(contract.operation)!,id=params.id??params.threadId;
   let target='';
   if(contract.operation==='documents.postCodexSessionsByThreadIdDocumentsByDocIdSend'&&body.targetThreadId!==undefined&&!member(files,body.targetThreadId))throw deny();
   switch(rule.domain){
    case 'workspace':if(!hasSession(id))throw deny();target=String(id);break;
    case 'native':if(contract.operation==='codex.send'&&body.agent!==undefined)throw deny();target=String(id??body.sessionId??'');if(params.app!==undefined&&params.app!=='codex'||!native.has(target))throw deny();break;
    case 'server':if(!member(server,id))throw deny();target=String(id);break;
    case 'file':if(!member(files,id))throw deny();target=String(id);break;
    case 'room':if(!member(rooms,id))throw deny();break;
    // New workspace providers require a separate receiver-side review.
    case 'create':if(body.agent!=='codex'||body.sourceSessionId!==undefined||!member(rooms,body.projectId))throw deny();break;
    case 'server-connect':if(!member(server,body.sessionId))throw deny();break;
    case 'reads':if(method!=='GET'&&rows(body.receipts).some(receipt=>!member(readIds,receipt.sessionId)))throw deny();break;
    case 'image':if(!member(files,query.threadId))throw deny();target=String(query.threadId);break;
    case 'session-image':if(!member(files,sessionImages.get(String(id))))throw deny();target=sessionImages.get(String(id))!;break;
   }
   if(contract.operation==='workspace.createProject'&&(body.path!==AUTO_COLLABORATION_ROOM_PATH||body.createDirectory!==true||body.collaboration!==true))throw deny();
   if(contract.operation==='documents.fileManagerCatalog'&&(query.mspace!==undefined||query.owner!==undefined||query.scope!==undefined&&query.scope!=='session'||query.collection!==undefined&&query.collection!==''))throw deny();
   if(['documents.fileManagerOpen','documents.fileManagerDownload'].includes(contract.operation)){
    const owner=/^(?:saved|session):([a-f0-9-]{36}):([a-f0-9-]{36})$/.exec(String(body.id??query.id));if(!owner||owner[1]!==target)throw deny();
   }
   if(['documents.postCodexSessionsByThreadIdDocumentsResolve','documents.postCodexSessionsByThreadIdDocumentsPreview'].includes(contract.operation)){
    if(typeof body.url!=='string'||documentSnapshotLink(body.url)?.threadId!==target)throw deny();
   }
   if(target){boundAttachments(body.attachmentIds,target);boundAttachments(body.imageIds,target);}
   if(contract.operation==='documents.postCodexSessionsByThreadIdDocumentsRefresh'&&request.body!==undefined&&(!request.body||typeof request.body!=='object'||Array.isArray(request.body)||Object.keys(object(request.body)).length)||
    query.name!==undefined&&(typeof query.name!=='string'||!query.name||/[\\/:\x00-\x1f\x7f]/.test(query.name)||query.name==='.'||query.name==='..'))throw deny();
   const decision:PairedRoomDecision=Object.freeze({operation:contract.operation,response:rule.response,responseKind:contract.responseKind,...target?{threadId:target}:{}});decisions.add(decision);return decision;
  }
  throw deny();
 };
 const scopedProjects=(value:unknown)=>rows(value).filter(project).map(row=>pick(row,projectKeys));
 const scopedSessions=(value:unknown)=>rows(value).filter(session).map(row=>{
  const result=pick(row,sessionKeys),summary=object(row.summary),expected=sessions.get(String(row.id))!;
  result.summary=summary.id===(expected.nativeThreadId??expected.id)?{...pick(summary,summaryKeys),capabilities:pick(summary.capabilities,['read','send','interrupt']),...(summary.latestTurn?{latestTurn:pick(summary.latestTurn,['id','status','ordinal','completedAt','endedAt'])}:{})}:null;return result;
 });
 const filterResponse=(decision:PairedRoomDecision,value:unknown):unknown=>{
  if(!decisions.has(decision))throw deny();const source=object(value);
  switch(decision.response){
   case 'file-preferences':return {revision:0,grouping:'all'};
   case 'file-manager':return {items:rows(source.items).filter(row=>row.threadId===decision.threadId&&new RegExp(`^(saved|session):${decision.threadId}:[a-f0-9-]{36}$`).test(String(row.id))).map(row=>({...pick(row,['id','key','name','threadId','documentId','available','type','apps','updatedAt']),sourcePath:''})),total:source.total,nextOffset:source.nextOffset,settings:{revision:0,pins:[],collections:[]},apps:rows(source.apps).map(row=>pick(row,['id','name','basis','count'])),collections:[],types:rows(source.types).map(row=>pick(row,['id','count'])),discoveryAvailable:false};
   case 'bootstrap':return {roomDirectoryRevision:createHash('sha256').update(JSON.stringify([
    [...rooms],scope.roomNames,[...sessions.values()].map(s=>[s.id,s.projectId,s.nativeThreadId,s.title,s.archived,scope.threadRevision?.(s.id),s.nativeThreadId?scope.threadRevision?.(s.nativeThreadId):0])
   ])).digest('hex'),csrfToken:typeof source.csrfToken==='string'?source.csrfToken:'',settings:{model:'',baseUrl:'',credentialConfigured:false,runtime:'Room'},system:{hostname:'',platform:'',architecture:'',uptimeSeconds:0,cpuCount:0,loadAverage:[],totalMemory:0,freeMemory:0,appRoot:'',observedAt:typeof object(source.system).observedAt==='string'?object(source.system).observedAt:''},messages:[],messagePage:{before:null,hasMore:false},tasks:[],adapters:[],applications:[{id:'codex',name:'GPT',description:'房间内的原会话',mode:'local-sessions',installed:true,localHistory:true,connectionNote:''}]};
   case 'apps':return rows(value).filter(row=>row.id==='codex').map(row=>pick(row,['id','name','mode','installed','localHistory']));
   case 'bridge':return pick(source,['state','canSend']);
   case 'directory':return {projects:scopedProjects(source.projects),sessions:scopedSessions(source.sessions),observedAt:source.observedAt??'',sync:{available:object(source.sync).available===true,note:''},capabilities:{directoryEvents:object(source.capabilities).directoryEvents===true,nativeMini:object(source.capabilities).nativeMini===true,projectRemoval:false,projectOrdering:false,selectiveImport:false,townImport:false,roomCoordinator:true},...(source.page?{page:{nextCursor:typeof object(source.page).nextCursor==='string'?object(source.page).nextCursor:null,totalProjects:rooms.size,totalSessions:sessions.size}}:{})};
   case 'server-directory':return {capabilities:pick(source.capabilities,['collaboration','collaborationFrame','steer','history']),catalog:{connected:object(source.catalog).connected===true,account:'unavailable',models:rows(object(source.catalog).models).filter(model=>typeof model.id==='string'&&typeof model.name==='string'&&Array.isArray(model.efforts)&&model.efforts.every(e=>typeof e==='string')).map(model=>pick(model,['id','name','efforts','defaultEffort','isDefault'])),error:''},projects:scopedProjects(source.projects).map(row=>pick(row,['id','name'])),sessions:rows(source.sessions).filter(row=>member(server,row.id)&&session(row)).map(row=>pick(row,serverKeys))};
   case 'session-reads':return {receipts:rows(source.receipts).filter(row=>member(readIds,row.sessionId)).map(row=>pick(row,['sessionId','turnId','ordinal']))};
   case 'room-layout':{
    const layout=Object.fromEntries(Object.entries(object(source.layout)).filter(([id])=>rooms.has(id)).map(([id,position])=>[id,pick(position,['building','x','y'])]));
    const anchors=Object.fromEntries(Object.entries(object(source.anchors)).flatMap(([id,value])=>{const anchor=object(value),members=Array.isArray(anchor.members)?anchor.members.filter(member=>typeof member==='string'&&rooms.has(member)&&object(layout[member]).building===id):[];return members.length?[[id,{y:anchor.y,members}]]:[];}));
    return {revision:source.revision,layout,...(source.anchors?{anchors}:{})};
   }
   case 'town-layout':{
    if(source.layout===null)return {revision:source.revision,layout:null};const layout=object(source.layout);
    const assignments=Object.fromEntries(Object.entries(object(layout.assignments)).filter(([id])=>rooms.has(id)));
    const buildings=new Set([COLLABORATION_BUILDING_ID,...Object.values(assignments)]);
    return {revision:source.revision,layout:{version:1,columns:layout.columns,assignments,windows:Array.isArray(layout.windows)?layout.windows.filter(id=>member(rooms,id)):[],positions:Object.fromEntries(Object.entries(object(layout.positions)).filter(([id])=>rooms.has(id)).map(([id,position])=>[id,pick(position,['x','y','width','height'])])),...(layout.buildings?{buildings:Object.fromEntries(Object.entries(object(layout.buildings)).filter(([id])=>buildings.has(id)).map(([id,building])=>[id,pick(building,['name','kind','x','y'])]))}:{})}};
   }
   case 'passthrough':return value;
  }
 };
 return {authorize,filterResponse};
}
