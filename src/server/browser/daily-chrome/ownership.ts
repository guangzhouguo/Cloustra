import {privatePath} from '../../../shared/private-files.mjs';
import {readFile,stat,mkdir,writeFile,rename} from 'node:fs/promises';
import {dirname} from 'node:path';
import {randomUUID} from 'node:crypto';
import {DAILY_CHROME_LIMITS} from '../../../shared/daily-chrome.js';
export interface SavedChromeOwnership {version:1;epoch:string;records:Array<{id:string;owner:string;pending?:{parentId:string;at:number}}>}
/** Opaque identities only. URLs, credentials, page data and old tab numbers
 * are never restoration authority. Browser epoch and live hello must agree. */
export class ChromeOwnershipRegistry {
 private tail:Promise<unknown>=Promise.resolve();
 constructor(private path?:string){}
 async read():Promise<SavedChromeOwnership|undefined>{if(!this.path)return;try{const info=await stat(this.path);if(!info.isFile()||info.size>65536||!privatePath(this.path,info))throw Error('Ownership registry is not private');const value=JSON.parse(await readFile(this.path,'utf8'));if(value.version!==1||typeof value.epoch!=='string'||!Array.isArray(value.records)||value.records.length>DAILY_CHROME_LIMITS.sources||value.records.some((r:any)=>typeof r.id!=='string'||!/^[a-f0-9-]{36}$/.test(r.id)||typeof r.owner!=='string'||!r.owner||r.owner.length>256||r.pending&&(!/^[a-f0-9-]{36}$/.test(r.pending.parentId)||!Number.isSafeInteger(r.pending.at)||r.pending.at<0)))throw Error('Ownership registry is invalid');return value;}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return;throw error;}}
 save(value:SavedChromeOwnership){if(!this.path)return Promise.resolve();const path=this.path,text=JSON.stringify(value)+'\n';const next=this.tail.catch(()=>{}).then(async()=>{await mkdir(dirname(path),{recursive:true,mode:0o700});const temporary=path+'.tmp-'+randomUUID();await writeFile(temporary,text,{mode:0o600,flag:'wx'});await rename(temporary,path);});this.tail=next;return next;}
 settled(){return this.tail;}
}
