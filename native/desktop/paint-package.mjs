import {createHash,randomUUID} from 'node:crypto';
import {lstat,readFile,rename,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {privatePath,secureDirectory} from '../../src/shared/private-files.mjs';
const maxArchive=50*1024*1024;

function verify(bytes,digest){
 if(!(bytes instanceof Uint8Array)||!bytes.byteLength||bytes.byteLength>maxArchive||createHash('sha256').update(bytes).digest('hex')!==digest)throw Error('无效的 PS 安装包。');
}
/** Caller derives the profile and target scope from the authorized desktop tab. */
export async function desktopPaintPackage(profile,key,action,digest,bytes){
 if(!/^[a-f0-9]{32}$/.test(key))throw Error('无效的 PS 安装位置。');
 const dir=join(profile,'paint-packages'),file=join(dir,key+'.zip');
 if(action!=='remove'&&(typeof digest!=='string'||!/^[a-f0-9]{64}$/.test(digest)))throw Error('无效的安装包校验值。');
 let directory;try{directory=await lstat(dir);}catch(e){if(e.code!=='ENOENT')throw e;}
 if(directory){if(!directory.isDirectory()||!privatePath(dir,directory))throw Error('PS 插件目录需要当前用户的私有权限。');}
 else if(action==='read')return null;
 else if(action==='remove')return;
 let entry;try{entry=await lstat(file);}catch(e){if(e.code!=='ENOENT')throw e;}
 if(entry&&(!entry.isFile()||entry.nlink!==1||entry.size>maxArchive||!privatePath(file,entry)))throw Error('PS 安装包需要当前用户的私有权限。');
 if(action==='read'){
  let archive;try{archive=await readFile(file);}catch(e){if(e.code==='ENOENT')return null;throw e;}
  try{verify(archive,digest);}catch{return null;}return archive;
 }
 if(action==='remove'){await rm(file,{force:true});return;}
 if(action!=='save')throw Error('无效的 PS 插件操作。');
 verify(bytes,digest);if(!directory)secureDirectory(dir);
 const tmp=join(dir,randomUUID()+'.tmp');
 try{await writeFile(tmp,bytes,{mode:0o600,flag:'wx'});await rename(tmp,file);}
 finally{await rm(tmp,{force:true});}
}
