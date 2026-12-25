import {homedir} from 'node:os';
import {isAbsolute,resolve,sep} from 'node:path';

/** Compare names only. Even probing a child to resolve its real path can trigger macOS consent. */
export function isMacDownloadsPath(path:string):boolean{
 if(process.platform!=='darwin'||!isAbsolute(path))return false;
 const key=(value:string)=>resolve(value).normalize('NFC').toLowerCase().replace(/^\/system\/volumes\/data(?=\/)/,'');
 const root=key(resolve(homedir(),'Downloads')),candidate=key(path);
 return candidate===root||candidate.startsWith(root+sep);
}
