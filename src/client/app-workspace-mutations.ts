import {apiPost,getAccessMode} from './api';
import {matchRemoteCall} from '../shared/remote/registry';
import {pendingRemoteMutations,RemoteUncertainError,lookupRemoteMutation} from './remote-transport';
import {matchesRemoteMutation} from './remote-mutation-journal';
/** Root creation forms may remount with a fresh domain UUID. An unresolved
 * ledger owner still fences that operation until the original result is read. */
export async function workspaceMutation<T>(path:string,body:unknown):Promise<T>{
 if(getAccessMode()==='public'){
  const operation=matchRemoteCall('POST',path,body)?.operation;
  const pending=['workspace.createProject','workspace.createSession','workspace.importSelection'].includes(operation??'')?(await pendingRemoteMutations()).find(row=>row.operation===operation):undefined;
  if(pending)throw new RemoteUncertainError(pending.requestId,pending.owner);
 }
 return apiPost<T>(path,body,30000);
}
export async function checkWorkspaceMutation(id:string){return lookupRemoteMutation(id);}
export async function ownsWorkspaceMutation(id:string,path:string,body:unknown){const call=matchRemoteCall('POST',path,body);return !!call&&matchesRemoteMutation(id,call);}
