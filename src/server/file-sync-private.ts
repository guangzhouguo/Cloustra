import {secureDirectory,privatePath,syncDirectory} from '../shared/private-files.mjs';
import {dirname} from 'node:path';
import {lstatSync,mkdirSync,readFileSync,writeFileSync,renameSync,openSync,fsyncSync,closeSync} from 'node:fs';

/** Protect only the agent's own directory, using the real Windows DACL. */
export function privateSyncDirectory(path:string){secureDirectory(path);if(!privatePath(path))throw Error('同步状态目录必须仅当前用户可访问。');}
export function readSyncJson<T>(path:string):T|undefined{
 try{const info=lstatSync(path);if(!info.isFile()||info.isSymbolicLink()||info.size>32*1024*1024||!privatePath(path,info))throw Error('同步状态文件权限无效。');return JSON.parse(readFileSync(path,'utf8'));}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return;throw error;}
}
export function saveSyncJson(path:string,value:unknown){
 const temporary=path+'.tmp';writeFileSync(temporary,JSON.stringify(value),{mode:0o600});
 // FlushFileBuffers requires a writable handle on Windows.
 const fd=openSync(temporary,'r+');try{fsyncSync(fd);}finally{closeSync(fd);}
 renameSync(temporary,path);syncDirectory(dirname(path));
}
