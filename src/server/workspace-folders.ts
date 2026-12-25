import {readdir,realpath} from 'node:fs/promises';
import {join} from 'node:path';
const visible=(name:string)=>!!name&&!name.startsWith('.')&&!/[/\\\u0000-\u001f\u007f]/u.test(name)&&name.trim()===name;
export async function workspaceFolders(home:string,path:string,offset=0){
  try{
    const parts=path?path.split('/'):[];
    if(!parts.every(visible))throw Error();
    const root=await realpath(home),directory=join(root,...parts);
    if(await realpath(directory)!==directory)throw Error();
    const entries=await readdir(directory,{withFileTypes:true});
    const names=entries.filter(entry=>entry.isDirectory()&&visible(entry.name)).map(entry=>entry.name).sort((a,b)=>a.localeCompare(b));
    const folders=names.slice(offset,offset+100);
    return {path,folders,more:offset+folders.length<names.length};
  }catch{throw Object.assign(Error('无法打开此文件夹，请检查主机上的访问权限。'),{status:400});}
}
