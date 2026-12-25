import type {ServerPermissionMode} from '../../shared/agent-workbench.js';

export function serverThreadPermissions(mode:ServerPermissionMode|undefined){
 return {approvalPolicy:mode==='full-access'?'never':'on-request',sandbox:mode==='full-access'?'danger-full-access':mode==='read-only'?'read-only':'workspace-write'};
}

/** Explicit turn overrides also apply to hot threads and owned Mini runtimes.
 * Legacy sessions without a selection retain their original turn behavior. */
export function serverTurnPermissions(mode:ServerPermissionMode|undefined,writableRoots:string[]=[]){
 if(mode==='full-access')return {approvalPolicy:'never',sandboxPolicy:{type:'dangerFullAccess'}};
 if(mode==='read-only')return {approvalPolicy:'on-request',sandboxPolicy:{type:'readOnly',networkAccess:false}};
 if(mode==='workspace'||writableRoots.length)return {...mode?{approvalPolicy:'on-request'}:{},sandboxPolicy:{type:'workspaceWrite',writableRoots,networkAccess:false,excludeTmpdirEnvVar:false,excludeSlashTmp:false}};
 return {};
}
