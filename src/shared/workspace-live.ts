import {z} from 'zod';

// The original /events connection carries state and negotiates the other two.
// Using subprotocols keeps the same gateway route and authorization checks.
export const workspaceProtocols = {
  control: 'cloustra-control-v1',
  body: 'cloustra-body-v1',
} as const;
export type WorkspaceResource='mail'|'friends'|'human'|'reads'|'task-ready';
export type WorkspaceChannel = 'state' | keyof typeof workspaceProtocols;
export function workspaceChannel(protocol:string):WorkspaceChannel {
  if(protocol===workspaceProtocols.control)return 'control';
  if(protocol===workspaceProtocols.body)return 'body';
  return 'state';
}

export const workspaceLiveTarget=z.discriminatedUnion('kind',[
  z.object({kind:z.literal('directory')}).strict(),
  z.object({kind:z.literal('layout'),name:z.enum(['town','rooms']),marketPosition:z.literal(true).optional(),hiddenBuildings:z.literal(true).optional()}).strict(),
  z.object({kind:z.literal('interactions'),id:z.string().uuid(),source:z.enum(['live','history']).optional()}).strict(),
  z.object({kind:z.literal('queue'),id:z.string().uuid()}).strict(),
  z.object({kind:z.literal('deliveries'),id:z.string().uuid(),requestIds:z.array(z.string().uuid()).min(1).max(200).optional()}).strict(),
  z.object({kind:z.literal('session'),operation:z.enum(['workspace.sync','codex.sync']),id:z.string().uuid(),limit:z.number().int().min(1).max(200)}).strict(),
]);
export type WorkspaceLiveTarget=z.infer<typeof workspaceLiveTarget>;
export function targetChannel(kind:WorkspaceLiveTarget['kind']):WorkspaceChannel {
  if(kind==='directory'||kind==='layout')return 'state';
  if(kind==='session')return 'body';
  return 'control';
}
export const watchFrame=z.object({
  native:z.object({after:z.object({epoch:z.string().uuid(),seq:z.number().int().nonnegative().safe()}).strict().optional()}).strict().optional(),
  textAppends:z.boolean().optional(),
  type:z.literal('workspace.watch'),id:z.string().uuid(),csrfToken:z.string().min(1).max(256),
  target:workspaceLiveTarget,cursor:z.string().min(1).max(2048),
}).strict();
