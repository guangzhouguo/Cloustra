import type {ChildProcess} from 'node:child_process';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

// Signed updates replace dist/server, not the original checkout.
export function documentWorker(root:string,name:'uw-document-worker.py'|'pdf-preview-worker.py'|'paint-patch.py'|'paint_layered.py'){
 return import.meta.url.endsWith('.ts')?resolve(root,'scripts',name)
  :fileURLToPath(new URL('../document-workers/'+name,import.meta.url));
}

export type DocumentTool = 'documents' | 'layeredImages';
export type RuntimeObserver = (tool:DocumentTool, available:boolean)=>void;

/** Learn from an existing worker. Bad input, timeouts and cancellation are
 * not evidence of a missing library. The Python entry points reserve exit 78
 * for a failed import, before they read any user file. */
export function observeWorker(child:ChildProcess,tool:DocumentTool,observe?:RuntimeObserver,success:'exit'|'response'='exit'){
 if(!observe)return;
 child.once('error',(error:NodeJS.ErrnoException)=>{
  if(error.code==='ENOENT'||error.code==='EACCES')observe(tool,false);
 });
 child.once('exit',code=>{
  if(code===78)observe(tool,false);
  // The document editor can return an error JSON with exit status zero.
  if(code===0&&success==='exit')observe(tool,true);
 });
}
