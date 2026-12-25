import {randomUUID} from 'node:crypto';
import type {AppWorkspaceDirectory} from '../shared/agent-workspace.js';
import {workspaceDirectoryPage} from './workspace-display.js';
type Query={pages?:'true';cursor?:string};
interface Snapshot {owner:string;directory:AppWorkspaceDirectory;expires:number;bytes:number}
const expired=()=>Object.assign(Error('目录读取已过期，正在自动重新同步。'),{status:409});
/** Pin one authorized catalog for the whole traversal. Native activity can
 * change continuously without invalidating every subsequent directory page. */
export class WorkspaceDirectoryPager {
 private snapshots=new Map<string,Snapshot>();
 constructor(private now=Date.now){}
 async read(query:Query,owner:string,read:()=>Promise<AppWorkspaceDirectory>):Promise<AppWorkspaceDirectory>{
  for(const [id,snapshot]of this.snapshots)if(snapshot.expires<=this.now())this.snapshots.delete(id);
  if(!query.pages)return workspaceDirectoryPage(await read(),query);
  let id:string,snapshot:Snapshot,cursor:string|undefined;
  if(query.cursor){
   let value:unknown;try{value=JSON.parse(Buffer.from(query.cursor,'base64url').toString());}catch{throw expired();}
   if(!Array.isArray(value)||value.length!==3||value[0]!==2||typeof value[1]!=='string'||typeof value[2]!=='string')throw expired();
   id=value[1];cursor=value[2];const saved=this.snapshots.get(id);
   if(!saved||saved.owner!==owner)throw expired();snapshot=saved;
  }else{
   id=randomUUID();const directory=structuredClone(await read());
   snapshot={owner,directory,expires:this.now()+120000,bytes:Buffer.byteLength(JSON.stringify(directory))};
  }
  const page=workspaceDirectoryPage(snapshot.directory,{pages:'true',cursor});
  if(page.page?.nextCursor){
   snapshot.expires=this.now()+120000;this.snapshots.delete(id);this.snapshots.set(id,snapshot);
   let bytes=[...this.snapshots.values()].reduce((sum,value)=>sum+value.bytes,0);
   // Bound retained cache, not the number of directory records. One large
   // active traversal remains readable; other clients can restart safely.
   while(this.snapshots.size>1&&(this.snapshots.size>32||bytes>32*1024*1024)){
    const oldest=this.snapshots.keys().next().value!;bytes-=this.snapshots.get(oldest)!.bytes;this.snapshots.delete(oldest);
   }
   page.page={...page.page,nextCursor:Buffer.from(JSON.stringify([2,id,page.page.nextCursor])).toString('base64url')};
  }
  return page;
 }
}
