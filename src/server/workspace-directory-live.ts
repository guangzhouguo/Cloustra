import {randomUUID} from 'node:crypto';
import type {AppWorkspaceDirectory} from '../shared/agent-workspace.js';
import type {DirectoryRows,DirectoryMetadata,WorkspaceDirectoryChange,WorkspaceDirectoryUpdate} from '../shared/workspace-directory-live.js';

const same=(a:unknown,b:unknown)=>a===b||JSON.stringify(a)===JSON.stringify(b);
const metadata=({capabilities,importState,projectOrderRevision,sync}:AppWorkspaceDirectory):DirectoryMetadata=>({capabilities,importState,projectOrderRevision,sync});

function diffRows<T extends {id:string}>(before:T[],after:T[]):DirectoryRows<T>|undefined {
  if(before===after)return;
  const previous=new Map(before.map(row=>[row.id,row]));
  const edits:DirectoryRows<T>['edits']=[];
  const stationary=new Set<string>();
  for(const [index,row] of after.entries()){
    const old=previous.get(row.id);
    if(!old){edits.push({index,value:row});continue;}
    previous.delete(row.id);
    if(old!==row){
      const set:Partial<T>={},unset:(keyof T)[]=[];
      for(const key of Object.keys(row) as (keyof T)[])if(row[key]!==undefined&&!same(old[key],row[key]))set[key]=row[key];
      for(const key of Object.keys(old) as (keyof T)[])if(old[key]!==undefined&&row[key]===undefined)unset.push(key);
      if(Object.keys(set).length||unset.length){edits.push({index,id:row.id,set,unset});continue;}
    }
    stationary.add(row.id);
  }
  // Insertions, deletions and changes to sort keys carry only the affected rows.
  // An explicit reorder of otherwise unchanged rows needs the resulting order.
  const oldOrder=before.filter(row=>stationary.has(row.id)).map(row=>row.id);
  const newOrder=[...stationary];
  const needOrder=oldOrder.some((id,index)=>id!==newOrder[index]);
  const remove=[...previous.keys()];
  if(!edits.length&&!remove.length&&!needOrder)return;
  return {remove,edits,...(needOrder?{order:after.map(row=>row.id)}:{})};
}

type Revision={base:string;cursor:string;change:WorkspaceDirectoryChange;bytes:number};
type ReadDirectory=(current?:AppWorkspaceDirectory,ids?:Set<string>)=>Promise<AppWorkspaceDirectory>;

/** One projected catalog and a bounded journal per full-workspace authority.
 * Each client owns its cursor; a read never consumes another client's events. */
export class LiveWorkspaceDirectory {
  private current?:AppWorkspaceDirectory;
  private history:Revision[]=[];
  private bytes=0;
  private generation=0;
  private applied=-1;
  private pending:Set<string>|undefined;
  private flight?:{partial:boolean;done:Promise<void>};
  constructor(private read:ReadDirectory){}

  invalidate(ids?:Iterable<string>){
    this.generation++;
    const changed=ids?Array.from(ids):[];
    if(!changed.length)this.pending=undefined;
    else if(this.pending){
      for(const id of changed)this.pending.add(id);
      if(this.pending.size>256)this.pending=undefined;
    }
  }
  private publish(directory:AppWorkspaceDirectory){
    const before=this.current;
    if(!before){this.current={...directory,liveCursor:randomUUID()};return;}
    const projects=diffRows(before.projects,directory.projects),sessions=diffRows(before.sessions,directory.sessions);
    const meta=metadata(directory),changedMeta=!same(metadata(before),meta);
    if(!projects&&!sessions&&!changedMeta)return;
    const change:WorkspaceDirectoryChange={observedAt:directory.observedAt,...(projects&&{projects}),...(sessions&&{sessions}),...(changedMeta&&{metadata:meta})};
    const cursor=randomUUID(),bytes=Buffer.byteLength(JSON.stringify(change));
    this.history.push({base:before.liveCursor!,cursor,change,bytes});
    this.bytes+=bytes;
    while(this.history.length>64||this.bytes>2*1024*1024)this.bytes-=this.history.shift()!.bytes;
    this.current={...directory,liveCursor:cursor};
  }
  async snapshot(fresh=false):Promise<AppWorkspaceDirectory>{
    // A fresh baseline may share a full read, but cannot be satisfied by a
    // concurrent refresh of just a few rows. Queue one full read behind it.
    if(fresh&&(!this.flight||this.flight.partial&&this.pending))this.invalidate();
    const wanted=this.generation;
    while(!this.current||this.applied<wanted){
      if(!this.flight){
        const generation=this.generation,ids=this.pending;
        this.pending=new Set();
        const done=this.read(this.current,ids).then(directory=>{
          this.publish(directory);this.applied=generation;
        }).catch(error=>{this.invalidate();throw error;}).finally(()=>{this.flight=undefined;});
        this.flight={partial:!!this.current&&!!ids?.size,done};
      }
      await this.flight.done;
    }
    return this.current;
  }
  async update(after:string):Promise<WorkspaceDirectoryUpdate>{
    await this.snapshot();
    const cursor=this.current!.liveCursor!;
    if(cursor===after)return {type:'unchanged',cursor};
    const start=this.history.findIndex(revision=>revision.base===after);
    if(start<0)return {type:'reset',cursor};
    const revisions=this.history.slice(start);
    if(revisions.reduce((sum,revision)=>sum+revision.bytes,0)>512*1024)return {type:'reset',cursor};
    return {type:'delta',cursor,base:after,changes:revisions.map(revision=>revision.change)};
  }
}
