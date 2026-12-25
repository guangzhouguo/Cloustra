import {plainWorkspaceURL} from './device-workspaces.mjs';

/** Restore only a current owned target, using directory metadata rather than saved flags. */
export function ownedWebsiteTarget(saved,catalog,accountId){
 if(!saved?.accountId||saved.accountId!==accountId)return null;
 const device=catalog.get(catalog.resolve(saved.id));
 if(!device?.available)return null;
 return [device.target,device.developmentTarget].find(target=>target?.accountId===accountId&&target.id===saved.id&&target.url===saved.url)??null;
}

// Older builds sometimes saved a workbench as an ordinary web tab. Only
// remove the duplicate when its verified device already has a live workspace.
function duplicateWorkspace(entry,target,catalog,hasWorkspace){
 if(entry.hostBrowser||entry.taskId||entry.home||entry.gateway)return false;
 const id=catalog.resolve(target.id);
 if(entry.deviceId&&catalog.resolve(entry.deviceId)!==id)return false;
 if(hasWorkspace?.(id,target)!==true)return false;
 if(plainWorkspaceURL(entry.url,target.url))return true;
 const device=catalog.get(id);
 const other=target===device.target?device.developmentTarget:device.target;
 return !!other&&other.id===target.id&&other.accountId===target.accountId&&
  plainWorkspaceURL(entry.url,other.url)&&new URL(other.url).hostname===new URL(target.url).hostname;
}

/** Keep offline pages saved, without opening them against an unverified cached directory. */
export async function restoreOwnedWebsiteEntries(entries,{catalog,accountId,directoryReady,getContext,add,hasWorkspace}){
 const deferred=[];
 for(const entry of entries){
  if(!entry.context?.target?.accountId||entry.context.target.accountId!==accountId)continue;
  if(!directoryReady){deferred.push(entry);continue;}
  const target=ownedWebsiteTarget(entry.context.target,catalog,accountId);if(!target)continue;
  if(duplicateWorkspace(entry,target,catalog,hasWorkspace))continue;
  try{const context=await getContext(target);add(entry.url,{id:entry.id,lazy:true,context,deviceId:catalog.resolve(target.id)});}
  catch{deferred.push(entry);}
 }
 return deferred;
}
