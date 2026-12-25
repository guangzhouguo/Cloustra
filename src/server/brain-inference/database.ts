import {privatePath,secureDirectory} from '../../shared/private-files.mjs';
import {closeSync,constants,lstatSync,existsSync,openSync} from 'node:fs';
import {join} from 'node:path';import {DatabaseSync} from 'node:sqlite';
/** These files contain head-local context; never create them in the cloud metadata directory. */
export function inferenceDatabase(directory:string,name:string){
 if(!existsSync(directory))secureDirectory(directory);const dir=lstatSync(directory);
 if(!dir.isDirectory()||dir.isSymbolicLink()||!privatePath(directory,dir))throw Error('推理数据目录权限不正确。');
 const file=join(directory,name);try{closeSync(openSync(file,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_NOFOLLOW,0o600));}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;}
 const stat=lstatSync(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||!privatePath(file,stat))throw Error('推理数据库权限不正确。');
 const db=new DatabaseSync(file);db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=3000;');return db;
}
