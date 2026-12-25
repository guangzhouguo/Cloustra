import type {ServerRpc} from '../agent-workbench/connection.js';
import {isAbsolute} from 'node:path';
import {z} from 'zod';
import {brainCanonical} from '../../shared/brain-messages.js';

const path=z.string().min(1).refine(isAbsolute);
const approval=z.union([z.enum(['untrusted','on-request','never']),z.object({granular:z.object({sandbox_approval:z.boolean(),rules:z.boolean(),skill_approval:z.boolean(),request_permissions:z.boolean(),mcp_elicitations:z.boolean()}).strict()}).strict()]);
const sandbox=z.discriminatedUnion('type',[
 z.object({type:z.literal('readOnly'),networkAccess:z.literal(false)}).strict(),
 z.object({type:z.literal('dangerFullAccess')}).strict(),
 z.object({type:z.literal('workspaceWrite'),writableRoots:z.array(path),networkAccess:z.boolean(),excludeTmpdirEnvVar:z.boolean(),excludeSlashTmp:z.boolean()}).strict(),
]);
const snapshot=z.object({thread:z.object({id:z.string().min(1)}),cwd:path,model:z.string().min(1),modelProvider:z.literal('openai'),approvalPolicy:approval,approvalsReviewer:z.enum(['user','auto_review','guardian_subagent']),sandbox,activePermissionProfile:z.null().optional()});
export function originalCodexPolicy(value:unknown){return snapshot.parse(value);}
const fail=()=>Object.assign(Error('原 Codex 线程或执行权限无法原样恢复；未新建任务，也未发送模型请求。'),{status:409});

/** Only for an idle, app-owned process after its prior owner has released it.
 * Caller retains the exclusive source/turn lease. Never reconfigure a live
 * desktop process. A trusted native snapshot, not a browser DTO, is required. */
export async function resumeOriginalCodexThread(rpc:Pick<ServerRpc,'request'>,original:unknown,ownership:'owned'|'shared',state:'idle'|'running'|'unknown'){
 if(ownership!=='owned'||state!=='idle')throw fail();
 const parsed=snapshot.safeParse(original);if(!parsed.success)throw fail();
 const saved=parsed.data,policy=saved.sandbox;
 const config=policy.type==='workspaceWrite'?{sandbox_workspace_write:{writable_roots:policy.writableRoots,network_access:policy.networkAccess,exclude_tmpdir_env_var:policy.excludeTmpdirEnvVar,exclude_slash_tmp:policy.excludeSlashTmp}}:undefined;
 const response=await rpc.request('thread/resume',{
  threadId:saved.thread.id,model:saved.model,modelProvider:saved.modelProvider,cwd:saved.cwd,
  approvalPolicy:saved.approvalPolicy,approvalsReviewer:saved.approvalsReviewer,
  sandbox:policy.type==='workspaceWrite'?'workspace-write':policy.type==='readOnly'?'read-only':'danger-full-access',
  ...(config?{config}:{}),excludeTurns:true,
 });
 const actual=snapshot.safeParse(response);
 if(!actual.success||brainCanonical(actual.data)!==brainCanonical(saved))throw fail();
 return actual.data;
}
