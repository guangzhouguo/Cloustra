import {parentPort,workerData} from 'node:worker_threads';

// Source tests run under Node's TS loader. The shipped worker only uses sealed JS.
const {DeveloperVersions}:typeof import('./developer-versions.js')=import.meta.url.endsWith('.ts')
 ?await (await import('tsx/esm/api')).tsImport('./developer-versions.ts',import.meta.url)
 :await import('./developer-versions.js');
const {projectRoot,dataDir,buildId,previous}=workerData;
const store=new DeveloperVersions({projectRoot,dataDir,allowed:true,refresh:'manual'});
const port=parentPort!;
try{
 const release=store.prepareSnapshot();
 port.once('message',(published:boolean)=>{
  if(published)store.prune(release.buildId);
 });
 port.postMessage({release});
}catch(error){
 // A failed replacement may only fall back to an independently verified prior build.
 const retained=previous&&previous!==buildId&&store.verifiedSnapshot(previous)?previous:undefined;
 port.postMessage({retained,error:error instanceof Error&&'status' in error?error.message:'开发预览校验失败。'});
}
