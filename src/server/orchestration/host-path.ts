import {basename,dirname,isAbsolute,join,relative,resolve,sep} from 'node:path';
import {realpathSync} from 'node:fs';
export const hostPathKey=(path:string)=>{
 const absolute=resolve(path);
 if(process.platform!=='win32')return absolute;
 // Native realpath expands Windows 8.3 aliases used by TEMP and Git/MSYS.
 let parent=absolute;const tail:string[]=[];
 for(;;){
  try{return join(realpathSync.native(parent),...tail).toLowerCase();}
  catch(error){if(!['ENOENT','ENOTDIR'].includes((error as NodeJS.ErrnoException).code??''))throw error;}
  if(dirname(parent)===parent)return absolute.toLowerCase();
  tail.unshift(basename(parent));parent=dirname(parent);
 }
};
export const sameHostPath=(left:string,right:string)=>hostPathKey(left)===hostPathKey(right);
export function withinHostPath(root:string,path:string){const part=relative(hostPathKey(root),hostPathKey(path));return part===''||part!=='..'&&!part.startsWith('..'+sep)&&!isAbsolute(part);}
