import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {rmSync} from 'node:fs';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {promisify} from 'node:util';

async function quarantine(path){
 const value=['0081',Math.floor(Date.now()/1000).toString(16),'Cloustra',randomUUID()].join(';');
 await promisify(execFile)('/usr/bin/xattr',['-w','com.apple.quarantine',value,path],{timeout:5000});
}

// Finder consumes a file URL, not a filename string. Only the main process
// chooses that URL. Keep one private copy alive until replacement or app exit.
export function createClipboardFiles(temp,writeURL,mark=quarantine){
 let current,busy=false,closed=false;
 return {
  async copy(name,bytes,allowed){
   if(closed||busy||!allowed()||typeof name!=='string'||!name||name==='.'||name==='..'||
    /[\\/:\x00-\x1f\x7f]/.test(name)||Buffer.byteLength(name)>255||
    !(bytes instanceof Uint8Array)||bytes.byteLength>50*1024*1024)throw Error('Invalid clipboard file');
   busy=true;
   let directory;
   try{
    directory=await mkdtemp(join(temp,'Cloustra-clipboard-'));
    const path=join(directory,name);
    await writeFile(path,bytes,{flag:'wx',mode:0o600});
    await mark(path);
    if(closed||!allowed())throw Error('Inactive workspace');
    await writeURL(pathToFileURL(path).href);
    const old=current;current=directory;directory=old;
   }finally{
    busy=false;
    if(directory)await rm(directory,{recursive:true,force:true}).catch(()=>{});
   }
  },
  dispose(){
   closed=true;
   if(current)try{rmSync(current,{recursive:true,force:true,maxRetries:1});}catch{/* Don't block shutdown on temporary files. */}
  },
 };
}
