import {agentMessage,isAntigravityModel,zcodeTurnSettingsSchema} from '../agent-connection.js';
import {sessionReadsWriteSchema} from '../session-reads.js';
import {roomLayoutWriteSchema} from '../town-room-layout.js';
import {townLayoutWriteSchema} from '../town-layout.js';
import {townBuildingIdSchema} from '../town-buildings.js';
import {z} from 'zod';
import {contract,uuidParams,noFields} from './contracts.js';
import {directSyncQuerySchema} from '../direct-protocol.js';
import {importAgents,isManagedSessionAgent,sessionAgents,workspaceProjectOrderSchema} from '../agent-workspace.js';
import {sessionCreationSettingsSchema} from '../codex-settings.js';
import {roomSendSchema,roomActionSchema} from '../room-coordinator.js';
const townLayoutQuery=z.object({buildings:z.literal('true').optional(),postOffice:z.literal('true').optional(),marketPosition:z.literal('true').optional(),hiddenBuildings:z.literal('true').optional()}).strict();
const name=z.string().trim().min(1).max(200).regex(/^[^\u0000-\u001f\u007f]+$/u);
const path=z.string().trim().min(1).max(4096).regex(/^[^\u0000-\u001f\u007f]+$/u);
const selection=z.array(z.string().min(1).max(8192)).max(10000).refine(ids=>new Set(ids).size===ids.length,'不能重复选择。');
export const workspaceImportInput=z.object({agent:z.enum(importAgents).optional(),projectKeys:selection,sessionIds:selection,buildingId:townBuildingIdSchema.optional()}).strict();
export type WorkspaceImportInput=z.infer<typeof workspaceImportInput>;
export const workspaceImportQuery=z.object({agent:z.enum(importAgents).optional(),cursor:z.string().min(1).max(8192).optional()}).strict();
export const appProjectInput=z.object({requestId:z.string().uuid(),name,path,createDirectory:z.boolean(),collaboration:z.boolean().optional()}).strict();
export const workspaceProjectRenameInput=z.object({name,expectedName:z.string().max(8192)}).strict();
export const workspaceRenameInput=z.object({title:name,expectedTitle:z.string().max(2000)}).strict();
export const workspaceArchiveInput=z.object({archived:z.boolean()}).strict();
// The legacy field remains valid for older ZCode clients. Each workspace
// provider validates its own source identifier before host-side binding checks.
export const appSessionInput=z.object({
 requestId:z.string().uuid(),projectId:z.string().uuid(),title:name.default('新会话'),
 agent:z.enum(importAgents).default('codex'),mode:z.enum(['native','server']).optional(),settings:sessionCreationSettingsSchema.optional(),
 sourceSessionId:z.string().min(1).max(4096).optional(),zcodeSessionId:z.string().regex(sessionAgents.zcode.sourceId).optional(),
 folderSessionId:z.string().regex(sessionAgents.zcode.sourceId).optional(),
 antigravityWorkspace:z.string().regex(/^[a-f0-9]{64}$/).optional(),
 model:zcodeTurnSettingsSchema.shape.model,
 reasoningLevel:zcodeTurnSettingsSchema.shape.reasoningLevel,
 access:zcodeTurnSettingsSchema.shape.access
}).strict().refine(input=>{
 if(input.antigravityWorkspace!==undefined&&(input.agent!=='antigravity'||input.sourceSessionId!==undefined))return false;
 if(input.folderSessionId!==undefined&&(input.agent!=='zcode'||input.sourceSessionId!==undefined||input.zcodeSessionId!==undefined))return false;
 if(input.reasoningLevel!==undefined&&!input.model)return false;
 if(input.agent==='antigravity'&&input.model!==undefined){
  if(!isAntigravityModel(input.model)||input.sourceSessionId||input.reasoningLevel||input.access)return false;
 }else if((input.model!==undefined||input.access!==undefined)&&(input.agent!=='zcode'||input.sourceSessionId!==undefined||input.zcodeSessionId!==undefined))return false;
 if(input.agent==='codex')return input.zcodeSessionId===undefined&&(input.sourceSessionId===undefined||
   !input.mode&&!input.settings&&z.string().uuid().safeParse(input.sourceSessionId).success);
 if(!isManagedSessionAgent(input.agent))return false;
 if(input.mode||input.settings)return false;
 if(input.zcodeSessionId!==undefined)return input.agent==='zcode'&&input.sourceSessionId===undefined;
 return input.sourceSessionId===undefined||sessionAgents[input.agent].sourceId.test(input.sourceSessionId);
}).transform(({zcodeSessionId,...input})=>zcodeSessionId?{...input,sourceSessionId:zcodeSessionId}:input);
export type AppSessionInput=z.infer<typeof appSessionInput>;
export const appHistoryQuery=z.object({before:z.string().min(1).max(8192),limit:z.coerce.number().int().min(1).max(200).default(100)}).strict();
export const appSearchQuery=z.object({query:z.string().trim().min(1).max(200).regex(/^[^\u0000-\u001f\u007f]+$/u),before:z.string().min(1).max(16384).optional(),limit:z.coerce.number().int().min(1).max(200).default(200)}).strict();
export const appDirectoryQuery=z.object({pages:z.literal('true').optional(),cursor:z.string().min(1).max(8192).optional()}).strict();
export const appRecordQuery=z.object({source:z.string().regex(/^(catalog|snapshot|[a-f0-9]{64})$/),revision:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
// Keep operation IDs and URL templates stable for direct peers and older
// hosts. Provider names only come from the compiled registry, never a URL.
export const managedSessionContracts=importAgents.filter(isManagedSessionAgent).map(provider=>{
 const operation='workspace.'+provider,root='/api/workspace/',session=root+'sessions/:id/'+provider;
 return {provider,routes:{
  options:contract(operation+'Options','GET',root+'projects/:id/'+provider,{params:uuidParams}),
  // Older hosts probe a desktop extension on both status and connect.
  // Separate operation IDs also prevent direct peers from invoking those handlers.
  nativeStatus:contract(operation+'NativeStatus','GET',root+provider+'/native/status'),
  nativeConnect:contract(operation+'NativeConnect','POST',root+provider+'/native/connect',{body:noFields}),
  status:contract(operation+'Status','GET',root+provider+'/status'),
  connect:contract(operation+'Connect','POST',root+provider+'/connect',{body:noFields}),
  stop:contract(operation+'Stop','POST',session+'/stop',{params:uuidParams,body:noFields}),
  send:contract(operation+'Send','POST',session+'/messages',{params:uuidParams,body:agentMessage
   .refine(input=>provider==='zcode'||input.zcodeSettings===undefined)
   .refine(input=>provider==='antigravity'||input.steerTarget===undefined)})
 }};
});
export const WORKSPACE_CONTRACTS=[
 contract('workspace.sessionReads','GET','/api/workspace/session-reads'),
 contract('workspace.updateSessionReads','POST','/api/workspace/session-reads',{body:sessionReadsWriteSchema,mutation:'idempotent',receiptOwner:'domain'}),
 contract('workspace.roomMain','POST','/api/workspace/projects/:id/main',{params:uuidParams,body:noFields,mutation:'idempotent',receiptOwner:'domain'}),
 contract('workspace.roomCoordination','GET','/api/workspace/sessions/:id/coordination',{params:uuidParams}),
 contract('workspace.roomMessage','POST','/api/workspace/sessions/:id/coordination/messages',{params:uuidParams,body:roomSendSchema,mutation:'idempotent',receiptOwner:'domain'}),
 contract('workspace.roomAction','POST','/api/workspace/sessions/:id/coordination/actions',{params:uuidParams,body:roomActionSchema,mutation:'idempotent',receiptOwner:'domain'}),
 contract('workspace.townRoomLayout','GET','/api/workspace/town-room-layout',{query:z.object({anchors:z.literal('true').optional(),buildings:z.literal('true').optional(),postOffice:z.literal('true').optional()}).strict()}),
 contract('workspace.updateTownRoomLayout','POST','/api/workspace/town-room-layout',{query:z.object({anchors:z.literal('true').optional(),buildings:z.literal('true').optional(),postOffice:z.literal('true').optional()}).strict(),body:roomLayoutWriteSchema,mutation:'idempotent',receiptOwner:'domain'}),
 contract('workspace.townLayout','GET','/api/workspace/town-layout',{query:townLayoutQuery}),
 contract('workspace.updateTownLayout','POST','/api/workspace/town-layout',{query:townLayoutQuery,body:townLayoutWriteSchema,mutation:'idempotent',receiptOwner:'domain'}),
 contract('workspace.directory','GET','/api/workspace/directory',{query:appDirectoryQuery}),
 contract('workspace.importCatalog','GET','/api/workspace/imports',{query:workspaceImportQuery}),
 contract('workspace.importSelection','POST','/api/workspace/imports',{body:workspaceImportInput,mutation:'receipt',receiptOwner:'ledger'}),
 contract('workspace.folders','GET','/api/workspace/folders',{query:z.object({path:z.string().max(4096).optional(),offset:z.coerce.number().int().nonnegative().optional()}).strict()}),
 contract('workspace.createProject','POST','/api/workspace/projects',{body:appProjectInput,mutation:'receipt',receiptOwner:'ledger'}),
 contract('workspace.reorderProjects','POST','/api/workspace/projects/reorder',{body:workspaceProjectOrderSchema,mutation:'receipt',receiptOwner:'ledger'}),
 contract('workspace.renameProject','POST','/api/workspace/projects/:id/rename',{params:uuidParams,body:workspaceProjectRenameInput,mutation:'idempotent',receiptOwner:'domain'}),
 contract('workspace.removeProject','POST','/api/workspace/projects/:id/remove',{params:uuidParams,body:noFields,mutation:'receipt',receiptOwner:'ledger'}),
 contract('workspace.restoreProject','POST','/api/workspace/projects/:id/restore',{params:uuidParams,body:noFields,mutation:'receipt',receiptOwner:'ledger'}),
 contract('workspace.zcodeModels','GET','/api/workspace/projects/:id/zcode/models',{params:uuidParams}),
 contract('workspace.codexOptions','GET','/api/workspace/projects/:id/codex/sessions',{params:uuidParams}),
 contract('workspace.sessionOptions','GET','/api/workspace/projects/:id/session-options',{params:uuidParams,query:z.object({mode:z.enum(['native','server']).optional()}).strict()}),
 ...managedSessionContracts.flatMap(({routes})=>Object.values(routes)),
 contract('workspace.createSession','POST','/api/workspace/sessions',{body:appSessionInput,mutation:'receipt',receiptOwner:'ledger'}),
 contract('workspace.renameSession','POST','/api/workspace/sessions/:id/rename',{params:uuidParams,body:workspaceRenameInput,mutation:'idempotent',receiptOwner:'domain'}),
 contract('workspace.archiveSession','POST','/api/workspace/sessions/:id/archive',{params:uuidParams,body:workspaceArchiveInput,mutation:'idempotent',receiptOwner:'domain'}),
 contract('workspace.connect','POST','/api/workspace/sessions/:id/connect',{params:uuidParams,body:noFields,mutation:'receipt',receiptOwner:'ledger'}),
 contract('workspace.projectRecord','GET','/api/workspace/projects/:id/record',{params:uuidParams,query:z.object({revision:z.string().regex(/^[a-f0-9]{64}$/)}).strict(),responseKind:'file'}),
 contract('workspace.record','GET','/api/workspace/sessions/:id/record',{params:uuidParams,query:appRecordQuery,responseKind:'file'}),
 contract('workspace.session','GET','/api/workspace/sessions/:id',{params:uuidParams}),
 contract('workspace.sync','GET','/api/workspace/sessions/:id/sync',{params:uuidParams,query:directSyncQuerySchema}),
 contract('workspace.search','GET','/api/workspace/sessions/:id/search',{params:uuidParams,query:appSearchQuery}),
 contract('workspace.history','GET','/api/workspace/sessions/:id/history',{params:uuidParams,query:appHistoryQuery}),
];
