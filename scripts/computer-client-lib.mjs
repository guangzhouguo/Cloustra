import {closeSync,cpSync,lstatSync,mkdirSync,openSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {z} from 'zod';
import {legacyBuildInfo,readRelease,verifyDirectory} from './release-lib.mjs';

const computerIdSchema=z.string().uuid();
const buildIdSchema=z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/);
const selectionSchema=z.object({format:z.literal(1),buildId:buildIdSchema}).strict();
function stat(path){try{return lstatSync(path);}catch(error){if(error.code==='ENOENT')return null;throw error;}}
function directory(path,create=false){
 if(create)mkdirSync(path,{recursive:true,mode:0o755});
 const value=stat(path);if(!value)return false;
 if(!value.isDirectory()||value.isSymbolicLink()||(value.mode&0o022))throw Error('Publication directory must be real and not group/world writable');
 return true;
}
function regularFile(path){
 const value=lstatSync(path);
 if(!value.isFile()||value.isSymbolicLink())throw Error('Publication metadata must be a regular file');
 return value;
}
function computerDirectory(root,id,create=false){
 computerIdSchema.parse(id);
 if(!directory(root,create))return null;
 const computer=join(root,id);
 return directory(computer,create)?computer:null;
}
function releaseDirectory(computer,buildId){
 buildIdSchema.parse(buildId);
 const releases=join(computer,'releases'),target=join(releases,buildId);
 if(!directory(releases)||!directory(target))throw Error('Published computer build does not exist');
 for(const name of ['release-info.json','build-info.json','release-files.json','index.html'])regularFile(join(target,name));
 const release=readRelease(target);
 if(release.buildId!==buildId||JSON.stringify(JSON.parse(readFileSync(join(target,'build-info.json'),'utf8')))!==JSON.stringify(legacyBuildInfo(release)))throw Error('Published computer metadata mismatch');
 return {directory:target,buildId,channel:release.channel};
}

/** Read only. A missing selection preserves the legacy shared public client. */
export function computerClientDirectory(root,id,buildId){
 const computer=computerDirectory(root,id);
 if(!computer){if(buildId)throw Error('Published computer build does not exist');return null;}
 if(buildId)return releaseDirectory(computer,buildId);
 const path=join(computer,'selected.json');if(!stat(path))return null;
 if(regularFile(path).size>4096)throw Error('Invalid computer selection');
 const selection=selectionSchema.parse(JSON.parse(readFileSync(path,'utf8')));
 return releaseDirectory(computer,selection.buildId);
}
function lock(root,id,fn){
 const computer=computerDirectory(root,id,true);
 directory(join(computer,'releases'),true);
 const path=join(computer,'.publish.lock'),fd=openSync(path,'wx',0o600);
 try{return fn(computer);}finally{closeSync(fd);rmSync(path);}
}
function select(computer,buildId){
 const selected=releaseDirectory(computer,buildId);verifyDirectory(selected.directory);
 const current=join(computer,'selected.json');if(stat(current))regularFile(current);
 const temporary=join(computer,`.selection-${randomUUID()}`);
 try{writeFileSync(temporary,JSON.stringify({format:1,buildId})+'\n',{flag:'wx',mode:0o644});renameSync(temporary,current);}
 finally{rmSync(temporary,{force:true});}
 return readRelease(selected.directory);
}
function validateSource(source){
 if(!directory(source))throw Error('Client build does not exist');
 for(const name of ['release-info.json','build-info.json','release-files.json','index.html'])regularFile(join(source,name));
 const release=readRelease(source),inventory=verifyDirectory(source);
 if(JSON.stringify(JSON.parse(readFileSync(join(source,'build-info.json'),'utf8')))!==JSON.stringify(legacyBuildInfo(release)))throw Error('Client release metadata mismatch');
 return {release,inventory};
}

/** Administrator CLI only: never call this from a browser or connector API. */
export function publishComputerClient(source,root,id){
 computerIdSchema.parse(id);
 const {release,inventory}=validateSource(source);
 return lock(root,id,computer=>{
  const destination=join(computer,'releases',release.buildId);
  if(stat(destination)){
   const existing=releaseDirectory(computer,release.buildId);
   if(JSON.stringify(verifyDirectory(existing.directory))!==JSON.stringify(inventory))throw Error('Cannot replace an immutable computer build');
  }else{
   const staging=join(computer,`.staging-${randomUUID()}`);
   try{cpSync(source,staging,{recursive:true});validateSource(staging);renameSync(staging,destination);}
   finally{rmSync(staging,{recursive:true,force:true});}
  }
  return select(computer,release.buildId);
 });
}
export function selectComputerClient(root,id,buildId){return lock(root,id,computer=>select(computer,buildId));}
export function usePublicClient(root,id){
 return lock(root,id,computer=>{const selected=join(computer,'selected.json');if(stat(selected)){regularFile(selected);rmSync(selected);}return {computerId:id,source:'public'};});
}
