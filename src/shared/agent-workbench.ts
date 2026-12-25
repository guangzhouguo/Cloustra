import {z} from 'zod';
import {EMPTY_SESSION_USAGE,type SessionItem} from './types.js';
export const serverCreateSchema=z.object({requestId:z.string().uuid(),title:z.string().trim().min(1).max(160),projectId:z.string().uuid().nullable()}).strict();
export const serverPermissionModeSchema=z.enum(['read-only','workspace','full-access']);
export type ServerPermissionMode=z.infer<typeof serverPermissionModeSchema>;
export const serverSettingsSchema=z.object({
 model:z.string().min(1).max(160),effort:z.string().min(1).max(30),permissionMode:serverPermissionModeSchema.optional(),
 ifCurrent:z.object({model:z.string().max(160),effort:z.string().max(30)}).strict().optional(),
}).strict();
export type ServerSettingsInput=z.infer<typeof serverSettingsSchema>;
export const serverSendSchema=z.object({requestId:z.string().uuid(),expectedTurnId:z.string().min(1).max(256).optional(),text:z.string().max(100000),attachmentIds:z.array(z.string().uuid()).max(10).optional(),model:z.string().min(1).max(160),effort:z.string().min(1).max(30),inferenceSource:z.enum(['owner-brain','group-pool']).optional()}).strict().refine(value=>!!value.text.trim()||!!value.attachmentIds?.length,'请输入消息或选择图片。');
export const serverAnswerSchema=z.object({promptId:z.string().uuid(),decision:z.enum(['accept','decline','cancel']).optional(),answers:z.record(z.string(),z.string().max(16000)).optional()}).strict();
export type ServerCreate=z.infer<typeof serverCreateSchema>;
export type ServerSend=z.infer<typeof serverSendSchema>;
export type ServerAnswer=z.infer<typeof serverAnswerSchema>;
export interface ServerModel {id:string;name:string;efforts:string[];defaultEffort:string;isDefault:boolean}
/** A catalog supplies missing settings. A saved value stays visible even if it is now unavailable. */
export function serverModelSettings(settings:Pick<ServerSession,'model'|'effort'>,models:ServerModel[]){
 const choice=settings.model?models.find(m=>m.id===settings.model):models.find(m=>m.isDefault)??models[0];
 const defaultEffort=choice?.efforts.includes(choice.defaultEffort)?choice.defaultEffort:choice?.efforts[0];
 return {model:settings.model||choice?.id||'',effort:settings.effort||defaultEffort||''};
}
export interface ServerMessage {wordReply?:true;completedItem?:true;steerTurnId?:string;ordinal?:number;attachmentIds?:string[];kind?:string;activityStatus?:SessionItem['activityStatus'];assistantPhase?:SessionItem['assistantPhase'];timestamp?:string;delivery?:{status:import('./codex-sync.js').DeliveryStatus;createdAt:string;updatedAt:string;error:string|null};id:string;role:'user'|'assistant'|'tool';text:string;turnId?:string;
 asyncQuestions?:SessionItem['asyncQuestions'];activityLabel?:string;activitySteps?:SessionItem['activitySteps'];exitCode?:number;readWarning?:SessionItem['readWarning'];
 /** Prevent late streaming deltas from restoring content hidden by the native display contract. */
 displayRestricted?:boolean;
 progressText?:string;summaryParts?:Record<string,string>;
 /** Host-only locators; removed by the HTTP image projector. */
 imageSources?:import('./types.js').SessionImageSource[];
 images?:import('./types.js').SessionImage[];
}
export interface ServerQuestionField {id:string;question:string;options:string[];secret?:boolean;required?:boolean;type?:'string'|'number'|'integer'|'boolean';minimum?:number;maximum?:number;minLength?:number;maxLength?:number}
export interface ServerPrompt {id:string;kind:'approval'|'question'|'url';title:string;detail:string;decisions?:('accept'|'decline'|'cancel')[];url?:string;questions?:ServerQuestionField[]}
export interface ServerSession {
 /** Set at creation only for a personal session. No host paths or configuration are stored. */
 productGuide?:true;
 research?:import('./codex-team.js').CollectionSpec;
 /** Runtime-confirmed support for steering this active turn. */
 canSteer?:boolean;
 /** Projected from the complete delivery history, even when the user item is on a previous page. */
 pausedTurnId?:string;
 archived?:boolean;
 /** Recovery metadata only; never persists form contents, URLs, commands, or native wire IDs. */
 approvalState?:{pending:{id:string;kind:ServerPrompt['kind'];turnId:string;connectionGeneration:string}[];expired:number};
 /** Set once the complete native reply history for the current turn has been observed. */
 replyBoundaryTurnId?:string|null;replyItemIds?:string[];
 executionPlan?:{turnId:string;explanation:string;steps:import('./codex-protocol/v2/TurnPlanStep.js').TurnPlanStep[]};
 inferenceSource?:'owner-brain'|'group-pool';history?:{before:string|null;total:number};
 /** Owner-selected permissions for subsequent turns; never answers an outstanding prompt. */
 permissionMode?:ServerPermissionMode;
 id:string;projectId:string|null;title:string;cwd:string;nativeThreadId:string|null;
 state:'idle'|'sending'|'running'|'completed'|'failed'|'unknown';turnId:string|null;model:string;effort:string;
 messages:ServerMessage[];pending:ServerPrompt[];error:string;updatedAt:string;
}
export type ServerSessionSummary=Omit<ServerSession,'messages'|'pending'>&{pendingCount?:number};
export interface ServerCatalog {conditionalSettings?:true;connected:boolean;account:'chatgpt'|'apiKey'|'unavailable';source?:'owner-brain'|'group-pool';catalogState?:'loading'|'ready'|'unavailable';ownerSubscription?:true;models:ServerModel[];error:string}
export interface ServerInventory {state:'available'|'partial'|'unavailable';names:string[];note:string}
export type ServerCapabilities=Record<'skills'|'mcp'|'plugins',ServerInventory>;
export interface ServerDirectory {capabilities?:{collaboration:1;collaborationFrame?:1;steer?:1;stopTurn?:1;continueTurn?:1;resumeInterruptedTurn?:1;history:true};catalog:ServerCatalog;projects:{id:string;name:string}[];sessions:ServerSessionSummary[]}

/** One presentation contract for the project UI, UW and Server history. */
export function serverConversationItems(session:Pick<ServerSession,'messages'|'state'|'turnId'|'executionPlan'|'pausedTurnId'>):SessionItem[]{
 const messages=[...session.messages],plan=session.executionPlan;
 if(plan){const labels={pending:'待开始',inProgress:'进行中',completed:'已完成'};messages.push({id:'execution-plan:'+plan.turnId,turnId:plan.turnId,role:'tool',kind:'plan',activityLabel:'执行计划',text:[plan.explanation,...plan.steps.map(step=>`${labels[step.status]} · ${step.step}`)].filter(Boolean).join('\n')});}
 return messages.map(m=>({id:m.id,role:m.role,text:m.text,kind:m.kind??(m.role==='tool'?'commandExecution':m.role==='user'?'userMessage':'agentMessage'),timestamp:m.timestamp??m.delivery?.createdAt??null,turnId:m.turnId,assistantPhase:m.assistantPhase,activityStatus:m.activityStatus,asyncQuestions:m.asyncQuestions,activityLabel:m.activityLabel,activitySteps:m.activitySteps,exitCode:m.exitCode,readWarning:m.readWarning,turnStatus:m.turnId&&m.turnId===session.turnId?['sending','running','unknown'].includes(session.state)?'inProgress':m.turnId===session.pausedTurnId?'interrupted':session.state==='failed'?'failed':'completed':undefined,images:m.images,imageSources:m.imageSources}));
}

export function serverSessionDetail(s:ServerSession):import('./types.js').SessionDetail{
 return {session:{id:s.id,provider:'codex',title:s.title,cwd:s.cwd,model:s.model||null,updatedAt:s.updatedAt,archived:!!s.archived,state:s.state,stateSource:'codex-server',...s.pausedTurnId?{latestTurn:{id:s.pausedTurnId,status:'interrupted' as const}}:{},capabilities:{read:true,send:!s.archived,interrupt:!s.archived}},items:serverConversationItems(s),coverage:'partial',coverageNote:'Codex Server 近期会话记录',totalItems:null,observedAt:s.updatedAt,usage:EMPTY_SESSION_USAGE};
}
