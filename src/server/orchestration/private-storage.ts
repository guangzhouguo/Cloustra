import {existsSync,lstatSync} from 'node:fs';
import {privatePath,secureDirectory} from '../../shared/private-files.mjs';

/** Existing shared data is rejected; only new application-owned directories are initialized. */
export function createPrivateDirectory(path:string){
 if(!existsSync(path))secureDirectory(path);
 const info=lstatSync(path);
 if(!info.isDirectory()||!privatePath(path,info))throw Object.assign(Error('UNSAFE_STORAGE'),{code:'UNSAFE_STORAGE',status:400});
}
