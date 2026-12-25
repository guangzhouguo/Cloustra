import {lstat,realpath} from 'node:fs/promises';
import {isAbsolute,join,relative,resolve,sep} from 'node:path';
import {hostPathSchema} from '../shared/remote/extensions.js';
export {hostPathSchema} from '../shared/remote/extensions.js';

export const hiddenHostEntry=(name:string)=>name.startsWith('.')||name==='Library'||/\.(?:app|photoslibrary|photolibrary)$/i.test(name);
const fail=(status:number,message:string)=>Object.assign(Error(message),{status});

/** Same ordinary-home-files boundary for the browser and existing paint picker. */
export async function checkedHostPath(home:string,path?:string){
  if(path!==undefined)hostPathSchema.parse(path);
  const root=await realpath(home),target=path?resolve(path):root,rel=relative(root,target);
  if(isAbsolute(rel)||rel==='..'||rel.startsWith('..'+sep)||rel.split(sep).some(hiddenHostEntry))throw fail(403,'此位置不在普通文件浏览范围内。');
  let step=root;
  for(const part of rel.split(sep).filter(Boolean)){
    step=join(step,part);const info=await lstat(step).catch(()=>{throw fail(404,'文件暂不可用。');});
    if(info.isSymbolicLink())throw fail(403,'请从文件的原始文件夹打开。');
  }
  if(await realpath(target)!==resolve(target))throw fail(403,'文件位置已改变，请重新选择。');
  return {root,target};
}
