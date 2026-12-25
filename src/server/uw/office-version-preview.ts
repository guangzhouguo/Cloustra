import {mkdtemp,mkdir,rename,rm,stat,copyFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {convertOfficeToPdf,detectOfficeKind,type OfficeKind} from './office-preview.js';
import {atomicHistoryJson,historyJson} from './document-history.js';

interface Preview {key:string;kind:OfficeKind;pageCount:number;path:string}
/** Disposable PDF views of immutable native bytes, never a second editable original. */
export class OfficeVersionPreviews {
 private pending=new Map<string,Promise<Preview>>();
 constructor(private options:{directory:string;soffice?:string;inspect:(path:string)=>Promise<{pageCount:number}>}){}
 async read(bytes:Buffer,name:string):Promise<Preview|undefined>{
  const kind=detectOfficeKind(bytes,name);if(!kind)return;
  const key=createHash('sha256').update(kind).update(bytes).digest('hex'),pending=this.pending.get(key);if(pending)return pending;
  const operation=this.render(bytes,kind,key);this.pending.set(key,operation);
  try{return await operation;}finally{this.pending.delete(key);}
 }
 private async render(bytes:Buffer,kind:OfficeKind,key:string):Promise<Preview>{
  const directory=join(this.options.directory,key),path=join(directory,'preview.pdf');
  try{const info=await historyJson<{pageCount:number}>(join(directory,'preview.json'));if(Number.isSafeInteger(info.pageCount)&&info.pageCount>0&&(await stat(path)).size>5)return {key,kind,pageCount:info.pageCount,path};}catch{}
  await mkdir(directory,{recursive:true,mode:0o700});const work=await mkdtemp(join(directory,'.render-'));
  try{
   const input=join(work,'source.'+kind);await writeFile(input,bytes,{mode:0o600,flag:'wx'});
   const output=await convertOfficeToPdf(input,work,kind,{soffice:this.options.soffice}),info=await this.options.inspect(output);
   // Conversion inputs are removed, only the derived PDF remains in this cache.
   const staged=join(work,'preview.pdf');await copyFile(output,staged);await rename(staged,path);
   await atomicHistoryJson(join(directory,'preview.json'),{pageCount:info.pageCount});
   return {key,kind,pageCount:info.pageCount,path};
  }finally{await rm(work,{recursive:true,force:true});}
 }
}
