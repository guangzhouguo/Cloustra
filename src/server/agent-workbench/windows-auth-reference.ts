import {createHash,randomUUID} from 'node:crypto';
import {existsSync,lstatSync,linkSync,readFileSync,realpathSync,renameSync,unlinkSync,writeFileSync,watchFile,unwatchFile} from 'node:fs';
import {join,resolve} from 'node:path';
import {privatePath,secureDirectory} from '../../shared/private-files.mjs';

const identity=(path:string)=>{const info=lstatSync(path,{bigint:true});return `${info.dev}:${info.ino}`;};
/** A same-volume NTFS hard link references the existing auth file without
 * reading/copying credentials or requiring Windows Developer Mode. Native Codex
 * saves its auth store in place, so refreshes keep the shared file identity. */
export function prepareWindowsCodexHome(requestedHome:string,authHome:string):string{
 requestedHome=resolve(requestedHome);authHome=realpathSync(authHome);
 if(!privatePath(authHome))throw Error('Codex 数据目录的 Windows 访问权限不正确。');
 if(requestedHome.toLowerCase()===authHome.toLowerCase())throw Error('Codex Server 必须使用独立运行目录。');
 const source=join(authHome,'auth.json');let sourceInfo;
 try{sourceInfo=lstatSync(source);if(!sourceInfo.isFile()||sourceInfo.isSymbolicLink()||!privatePath(source,sourceInfo))throw Error();}
 catch{throw Error('主机 Codex 登录文件不可用或 Windows 权限不正确，请先完成本机 Codex 登录。');}
 // Keeping the native thread store next to the auth home guarantees the same
 // volume, including when the development checkout is on another drive.
 const parent=join(authHome,'cloustra-servers');secureDirectory(parent);
 const home=join(parent,createHash('sha256').update(requestedHome.toLowerCase()).digest('hex').slice(0,24));secureDirectory(home);
 const target=join(home,'auth.json'),marker=join(home,'auth-reference.json');
 let record:{format:number;source:string;requestedHome:string;linkedIdentity:string}|undefined;
 if(existsSync(marker)){
  const info=lstatSync(marker);if(!info.isFile()||info.isSymbolicLink()||info.size>4096||!privatePath(marker,info))throw Error('Codex 登录引用记录无效。');
  record=JSON.parse(readFileSync(marker,'utf8'));
  if(record?.format!==1||record.source!==source||record.requestedHome?.toLowerCase()!==requestedHome.toLowerCase())throw Error('Codex 登录引用不属于当前主机，请检查运行目录。');
 }
 if(existsSync(target)){
  const info=lstatSync(target);if(!info.isFile()||info.isSymbolicLink()||!privatePath(target,info))throw Error('Codex 登录引用权限无效。');
  if(identity(target)!==identity(source)){
   if(!record||identity(target)!==record.linkedIdentity)throw Error('Codex 登录引用已改变，请结束任务后在本机重新连接。');
   // A host login may atomically replace auth.json. Replace only our recorded
   // reference; leave the old link intact if the new link cannot be prepared.
   const temporary=join(home,'auth-reference-'+randomUUID()+'.tmp');
   try{linkSync(source,temporary);if(identity(temporary)!==identity(source))throw Error('Codex 登录文件在连接期间改变，请重新连接。');renameSync(temporary,target);}
   finally{if(existsSync(temporary))unlinkSync(temporary);}
  }
 }
 if(!existsSync(target))linkSync(source,target);
 if(identity(target)!==identity(source))throw Error('Codex 登录文件在连接期间改变，请重新连接。');
 const next={format:1,source,requestedHome,linkedIdentity:identity(target)};
 if(!record||record.linkedIdentity!==next.linkedIdentity){const temporary=marker+'.'+randomUUID()+'.tmp';writeFileSync(temporary,JSON.stringify(next),{flag:'wx',mode:0o600,flush:true});renameSync(temporary,marker);}
 return home;
}

/** End our connection if a host login/logout replaces or removes its canonical
 * file. Refresh writes to the same inode do not interrupt an active turn. */
export function observeWindowsCodexAuth(authHome:string,serverHome:string,changed:()=>void):()=>void{
 const source=join(authHome,'auth.json'),target=join(serverHome,'auth.json'),expected=identity(target);
 let matched=false;try{matched=identity(source)===expected;}catch{/* Host logout removed its canonical file. */}
 if(!matched){if(identity(target)===expected)unlinkSync(target);throw Error('主机 Codex 登录已改变，请重新连接。');}
 let stopped=false;
 const stop=()=>{
  if(stopped)return;stopped=true;unwatchFile(source,check);
  // Remove only our own recorded alias, never the canonical host file or a
  // later connection's replacement. No retired credentials remain on close.
  try{if(identity(target)===expected)unlinkSync(target);}catch{/* A missing alias is already released. */}
 };
 const check=(current:{dev:bigint;ino:bigint})=>{if(`${current.dev}:${current.ino}`!==expected){stop();changed();}};
 watchFile(source,{interval:500,persistent:false,bigint:true},check);
 return stop;
}
