import {rm,readdir,stat,realpath} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import type {BrowserRecord} from './store.js';

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
async function ownedDirectory(dataDir:string,...parts:string[]){
  try{const root=await realpath(dataDir),path=join(root,...parts);return await realpath(path)===path?path:null;}catch{return null;}
}
/** Deletes only files allocated by the browser module, never browser/profile. */
export async function removeBrowserRecordFiles(dataDir:string,record:BrowserRecord):Promise<void>{
 const downloads=await ownedDirectory(dataDir,'browser','downloads');
 for(const file of record.files){
   const expected=resolve(dataDir,'browser','downloads',file.id);
   if(downloads&&uuid.test(file.id)&&resolve(file.path)===expected)await rm(join(downloads,file.id),{force:true});
 }
 const harness=await ownedDirectory(dataDir,'browser-harness');
 if(harness&&uuid.test(record.job.id))await rm(join(harness,record.job.id),{recursive:true,force:true});
}
/** Legacy unscoped model traces and failed-cleanup artifacts have the same TTL. */
export async function pruneBrowserOrphans(dataDir:string,sessions:Set<string>,files:Set<string>,now=Date.now()):Promise<void>{
 for(const [parts,retained] of [[['browser-harness'],sessions],[['browser','downloads'],files]] as const){
  const root=await ownedDirectory(dataDir,...parts);if(!root)continue;
  for(const entry of await readdir(root,{withFileTypes:true})){
   if(!uuid.test(entry.name)||retained.has(entry.name)||entry.isSymbolicLink())continue;
   const path=join(root,entry.name),info=await stat(path).catch(()=>null);
   if(info&&info.mtimeMs<=now-30*86400000)await rm(path,{recursive:true,force:true});
  }
 }
}
