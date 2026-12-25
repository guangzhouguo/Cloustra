import type {AppWorkspaceDirectory,AppWorkspaceSession,StoredWorkspaceProject} from './agent-workspace.js';

type RowEdit<T> = {index:number;value:T} | {index:number;id:string;set:Partial<T>;unset:(keyof T)[]};
export interface DirectoryRows<T> {
  remove:string[];
  edits:RowEdit<T>[];
  order?:string[];
}
export type DirectoryMetadata=Pick<AppWorkspaceDirectory,'capabilities'|'importState'|'projectOrderRevision'|'sync'>;
export interface WorkspaceDirectoryChange {
  projects?:DirectoryRows<StoredWorkspaceProject>;
  sessions?:DirectoryRows<AppWorkspaceSession>;
  metadata?:DirectoryMetadata;
  observedAt:string;
}
export type WorkspaceDirectoryUpdate=
  | {type:'unchanged'|'reset';cursor:string}
  | {type:'delta';base:string;cursor:string;changes:WorkspaceDirectoryChange[]};

function applyRows<T extends {id:string}>(before:T[],change:DirectoryRows<T>|undefined):T[]|null {
  if(!change)return before;
  const remaining=new Map(before.map(row=>[row.id,row]));
  for(const id of change.remove)if(!remaining.delete(id))return null;
  const destinations=new Map<number,T>();
  for(const edit of change.edits){
    let row:T;
    if('value' in edit){
      row=edit.value;
      if(remaining.has(row.id))return null;
    }else{
      const old=remaining.get(edit.id);
      if(!old)return null;
      remaining.delete(edit.id);
      row={...old,...edit.set};
      for(const field of edit.unset)delete row[field];
      if(row.id!==edit.id)return null;
    }
    if(destinations.has(edit.index))return null;
    destinations.set(edit.index,row);
  }
  const length=remaining.size+destinations.size;
  if(change.order){
    if(change.order.length!==length)return null;
    const all=new Map(remaining);
    for(const row of destinations.values())all.set(row.id,row);
    const result:T[]=[];
    for(const id of change.order){
      const row=all.get(id);
      if(!row)return null;
      result.push(row);all.delete(id);
    }
    return result;
  }
  const survivors=remaining.values(),result:T[]=[];
  for(let index=0;index<length;index++){
    const row=destinations.get(index)??survivors.next().value;
    if(!row)return null;
    result.push(row);
  }
  return result;
}

/** Apply only to a complete snapshot with the exact predecessor cursor. */
export function applyWorkspaceDirectoryUpdate(directory:AppWorkspaceDirectory,update:WorkspaceDirectoryUpdate):AppWorkspaceDirectory|null {
  if(update.type==='reset'||directory.page?.nextCursor)return null;
  if(update.cursor===directory.liveCursor)return directory;
  if(update.type!=='delta'||directory.liveCursor!==update.base)return null;
  let result=directory;
  for(const change of update.changes){
    const projects=applyRows(result.projects,change.projects);
    const sessions=applyRows(result.sessions,change.sessions);
    if(!projects||!sessions)return null;
    result={...result,projects,sessions,observedAt:change.observedAt};
    if(change.metadata){
      const {capabilities,importState,projectOrderRevision,sync}=change.metadata;
      result={...result,capabilities,importState,projectOrderRevision,sync};
    }
  }
  return {...result,page:undefined,liveCursor:update.cursor};
}
