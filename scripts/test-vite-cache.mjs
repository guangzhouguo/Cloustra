import {lstatSync,readdirSync,rmSync} from 'node:fs';
import {join} from 'node:path';
const cacheName=/^([1-9]\d*)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function ownedDirectory(path){try{const stat=lstatSync(path);return stat.isDirectory()&&!stat.isSymbolicLink()&&typeof process.getuid==='function'&&stat.uid===process.getuid();}catch{return false;}}
function exited(pid){if(!Number.isSafeInteger(pid)||pid<2||pid>2147483647)return false;try{process.kill(pid,0);return false;}catch(error){return error.code==='ESRCH';}}
/** Only regenerable caches with a dead owner; uncertainty always preserves data. */
export function pruneTestViteCache(root,{limit=32}={}){
 if(!Number.isInteger(limit)||limit<1)return 0;
 const local=join(root,'.local'),cache=join(local,'test-vite-cache');
 if(!ownedDirectory(local)||!ownedDirectory(cache))return 0;
 let removed=0,entries;try{entries=readdirSync(cache);}catch{return 0;}
 for(const name of entries){
  if(removed>=limit)break;
  const match=cacheName.exec(name);if(!match)continue;
  const path=join(cache,name);if(!exited(Number(match[1]))||!ownedDirectory(path))continue;
  try{rmSync(path,{recursive:true,force:true});removed++;}catch{/* Another test may be cleaning the same abandoned cache. */}
 }
 return removed;
}
