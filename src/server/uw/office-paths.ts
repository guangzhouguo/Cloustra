import {homedir} from 'node:os';
import {join} from 'node:path';
import {access} from 'node:fs/promises';
import {constants} from 'node:fs';

// Keep removable runtimes outside the application, project and document stores.
export function officeRoot(){
 return join(homedir(),'.cloustra','office-components');
}
export function kitModules(root=officeRoot()){return join(root,'kit','node_modules');}
export function kitName(platform=process.platform,arch=process.arch){
 return '@deepseek-ai/libreoffice-kit-'+(platform==='linux'?'wasm':platform+'-'+arch);
}
export function officeBinary(dir:string,platform=process.platform){
 return platform==='darwin'?join(dir,'LibreOffice.app','Contents','MacOS','soffice'):
  join(dir,'program',platform==='win32'?'soffice.exe':'soffice');
}
export async function executable(file:string){
 try{await access(file,constants.X_OK);return true;}catch{return false;}
}
