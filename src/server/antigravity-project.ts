import {accessSync,closeSync,constants,fstatSync,lstatSync,openSync,readSync,realpathSync} from 'node:fs';
import {isAbsolute,join} from 'node:path';
import {z} from 'zod';
import {localWorkspacePath} from './adapters/antigravity.js';

const projectId=z.uuid();
const maxBytes=1024*1024;

function directory(path:string){
  if(!isAbsolute(path)||/[\0\r\n]/.test(path)||(process.platform==='win32'&&!/^[a-z]:\\/i.test(path)))throw Error();
  const entry=lstatSync(path,{bigint:true});
  if(!entry.isDirectory()||realpathSync(path)!==path)throw Error();
  accessSync(path,constants.R_OK|constants.X_OK);
  return entry;
}

function readConfig(path:string){
  const entry=lstatSync(path,{bigint:true});
  if(!entry.isFile()||entry.nlink!==1n||entry.size>maxBytes||realpathSync(path)!==path||
     (process.getuid&&(entry.uid!==BigInt(process.getuid())||(entry.mode&0o022n))))throw Error();
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const opened=fstatSync(fd,{bigint:true});
    if(opened.dev!==entry.dev||opened.ino!==entry.ino||opened.ctimeNs!==entry.ctimeNs)throw Error();
    const bytes=Buffer.alloc(Number(entry.size));
    if(readSync(fd,bytes,0,bytes.length,0)!==bytes.length||fstatSync(fd,{bigint:true}).ctimeNs!==entry.ctimeNs)throw Error();
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
  }finally{closeSync(fd);}
}

// Diagnostic only. The running worker remains the sole source of workspace
// authorization. Missing or ambiguous desktop state cannot prove a mismatch.
export function antigravityFolderMismatch(home:string,cwd:string):boolean{
  try{
    directory(home);
    const running=directory(cwd);
    const gemini=join(home,'.gemini');
    directory(gemini);
    const config=join(gemini,'config');
    directory(config);
    const sidecar=readConfig(join(config,'config.json'))?.sidecars?.cloustra;
    if(sidecar?.enabled!==true)return false;
    const id=projectId.parse(sidecar.projectId);
    const projects=join(config,'projects');
    directory(projects);
    const project=readConfig(join(projects,id+'.json'));
    if(project?.id!==id||project.sidecar?.sidecarId!=='cloustra')return false;
    const resources=project.projectResources?.resources;
    if(!Array.isArray(resources)||resources.length!==1||typeof resources[0]?.folderUri!=='string')return false;
    const folder=localWorkspacePath(JSON.stringify([resources[0].folderUri]));
    if(!folder||folder===cwd)return false;
    const saved=directory(folder);
    return saved.dev!==running.dev||saved.ino!==running.ino;
  }catch{return false;}
}
