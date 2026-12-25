import {createHash} from 'node:crypto';
import {chmodSync,constants,copyFileSync,lstatSync,mkdirSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {dirname,isAbsolute,join,resolve} from 'node:path';
import {setImmediate} from 'node:timers/promises';
import {planManagedDocumentEngine} from './document-engine.js';

const launcher='#!/bin/sh\nexec "${0%/*}/python3.12" -E -s -B -X utf8 "$@"\n';
const digest=(text:string)=>createHash('sha256').update(text).digest('hex');

function checkDestination(project:string,dataDir:string){
 // A new data directory may not exist yet. Resolve its closest existing ancestor.
 let parent=resolve(dataDir);
 while(!lstatSync(parent,{throwIfNoEntry:false}))parent=dirname(parent);
 const bundle=project.endsWith('.app/Contents/Resources/app')?resolve(project,'../../..'):project;
 const actual=realpathSync(parent);
 if(!isAbsolute(dataDir)||!lstatSync(parent).isDirectory()||actual===bundle||actual.startsWith(bundle+'/'))
  throw Error('Document data must be outside the application');
}

/** Stable Mac packages carry their own offline repair source inside the signed app. */
export function planBundledMacDocumentEngine(projectRoot:string,dataDir:string){
 const manifest=join(projectRoot,'runtime/mac-document-engine.json');
 const stat=lstatSync(manifest,{throwIfNoEntry:false});
 if(!stat)return undefined; // Older packages run directly from runtime/python.
 const project=realpathSync(projectRoot);
 if(!stat.isFile()||stat.nlink!==1||stat.size>2*1024*1024||realpathSync(manifest)!==join(project,'runtime/mac-document-engine.json'))
  throw Error('Unsafe bundled document manifest');
 const {format,target,sha256,files}=JSON.parse(readFileSync(manifest,'utf8'));
 if(format!==1||target!=='darwin-arm64'||target!==process.platform+'-'+process.arch
  ||!files?.['bin/python3.12']||digest(JSON.stringify(files))!==sha256)
  throw Error('Invalid bundled document manifest');
 for(const [name,hash] of Object.entries(files)){
  if(typeof hash!=='string'||!/^[a-f0-9]{64}$/.test(hash)
   ||!/^(bin\/python3\.12|lib\/.+|licenses\/.+|LICENSE[^/]*)$/.test(name)
   ||name.split('/').some(part=>!part||part==='.'||part==='..'||part.includes('\\')||part.includes('\0')))
   throw Error('Invalid bundled document inventory');
 }
 checkDestination(project,dataDir);
 const source=join(project,'runtime/python');
 const inventory={...files,'bin/python':digest(launcher)};
 return planManagedDocumentEngine(dataDir,digest(JSON.stringify(inventory)),async(stage,signal)=>{
  let count=0;
  for(const name of Object.keys(files)){
   if(++count%64===0)await setImmediate(undefined,{signal});
   signal?.throwIfAborted();
   const src=join(source,name),dest=join(stage,name),entry=lstatSync(src);
   if(!entry.isFile()||entry.nlink!==1||realpathSync(src)!==src)throw Error('Unsafe bundled document source');
   mkdirSync(dirname(dest),{recursive:true,mode:0o700});
   copyFileSync(src,dest,constants.COPYFILE_EXCL|constants.COPYFILE_FICLONE);
   chmodSync(dest,name.startsWith('bin/')?0o700:0o600);
  }
  writeFileSync(join(stage,'bin/python'),launcher,{mode:0o700,flag:'wx'});
 },inventory);
}
