import {z} from 'zod';

import {antigravityModelIds} from './antigravity-models.js';
export const isAntigravityModel=(value:string)=>antigravityModelIds.includes(value);
export type ManagedLinkOptions={
  available:boolean;
  scope?:'all'|'project';
  canCreateHere?:boolean;
  antigravityWorkspace?:{id:string;folder:string};
  sessions:Array<{id:string;title:string;folder?:string;projectName?:string;workspaceSessionId?:string}>;
  projects?:Array<{id:string;folder:string;title?:string}>;
};
export interface AgentConnection {
  desktop?:'shared'|'history'|'resume';
  canCreate?:boolean;
  zcodeModes?:boolean;
  antigravityModelIds?:boolean;
  antigravityModels?:AgentConnection['models'];
  antigravityImages?:boolean;
  antigravityFolderMismatch?:boolean;
  hasHistory?:boolean;
  state:'ready'|'not-installed'|'model-required'|'unavailable';
  models:{id:string;name:string;reasoningLevels?:string[];defaultReasoningLevel?:string}[];
  model?:string;
}
// 'resume' continues a native conversation without owning the desktop.
// Native creation must be explicitly available. Opening desktop UI requires a shared owner.
export function isAgentWritable(status?:AgentConnection):boolean{
  return status?.state==='ready'&&(status.desktop==='shared'||status.desktop==='resume');
}
// Scoped to one ZCode submission. Never interpret a Codex sandbox profile as a ZCode mode.
export const zcodeTurnSettingsSchema=z.object({
  model:z.string().trim().min(1).max(512).regex(/^[^\x00-\x1f\x7f]+$/).optional(),
  reasoningLevel:z.string().max(64).regex(/^[a-zA-Z0-9_-]+$/).optional(),
  access:z.enum(['default','read-only','plan','ask','autonomous','full']).optional()
}).strict().refine(value=>value.reasoningLevel===undefined||!!value.model);
export type ZCodeTurnSettings=z.infer<typeof zcodeTurnSettingsSchema>;

// Opaque generation of the most recent verified native user step.
export const steerTargetSchema=z.string().regex(/^[a-f0-9]{64}$/);
export const agentMessage=z.object({
  steerTarget:steerTargetSchema.optional(),
  text:z.string().trim().max(64000),
  requestId:z.string().uuid().optional(),
  attachmentIds:z.array(z.string().uuid()).min(1).max(16).optional(),
  model:z.string().trim().min(1).max(512).optional(),
  zcodeSettings:zcodeTurnSettingsSchema.optional(),
}).strict().refine(value=>value.zcodeSettings===undefined||value.model===undefined)
  .refine(value=>!value.steerTarget||!!value.requestId&&!value.model&&!value.zcodeSettings)
  .refine(value=>value.attachmentIds?!!value.requestId:!!value.text);
export type AgentMessage=z.infer<typeof agentMessage>;
