import {it,expect} from 'vitest';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {mkdirSync,mkdtempSync,writeFileSync,rmSync,renameSync} from 'node:fs';
import {join} from 'node:path';
// @ts-expect-error The release tool runs as plain Node ESM.
import {buildServerEntry} from '../scripts/build-server-entry.mjs';

it('relocates bundled host modules without changing asset URLs, worker entry points or lazy evaluation',async()=>{
 const root=mkdtempSync(join(tmpdir(),'host-entry-')),stage=join(root,'stage');
 try{
  const dir=join(stage,'server');
  mkdirSync(join(dir,'tools'),{recursive:true});
  writeFileSync(join(stage,'package.json'),'{"type":"module"}');
  writeFileSync(join(dir,'index.js'),[
   "import {asset} from './tools/feature.js';",
   "import {Worker} from 'node:worker_threads';",
   "const worker=new Worker(new URL('./developer-preview-worker.js',import.meta.url));",
   "const received=new Promise(resolve=>worker.once('message',resolve));",
   "const early=!!globalThis.late;",
   "const awaited=await import('./lazy.js');",
   "console.log(JSON.stringify([await received,asset(),early,awaited.value]));",
  ].join('\n'));
  writeFileSync(join(dir,'tools/feature.js'),"import {readFileSync} from 'node:fs';export function asset(){return readFileSync(new URL('./note.txt',import.meta.url),'utf8')+' import.meta.url';}");
  writeFileSync(join(dir,'tools/note.txt'),'relative');
  writeFileSync(join(dir,'developer-preview-worker.js'),"import {parentPort} from 'node:worker_threads';parentPort.postMessage('worker');");
  writeFileSync(join(dir,'lazy.js'),"globalThis.late=true;export const value='later';");
  await buildServerEntry(stage);
  const moved=join(root,'已移动 host');renameSync(stage,moved);
  for(const name of ['tools/feature.js','lazy.js'])rmSync(join(moved,'server',name));
  expect(JSON.parse(execFileSync(process.execPath,['server/index.js'],{cwd:moved,encoding:'utf8',timeout:5000}))).toEqual(['worker','relative import.meta.url',false,'later']);
 }finally{rmSync(root,{recursive:true,force:true});}
});
