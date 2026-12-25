import {afterEach,expect,it} from 'vitest';
import {createHash} from 'node:crypto';
import {existsSync,linkSync,lstatSync,mkdirSync,mkdtempSync,readFileSync,renameSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {planBundledMacDocumentEngine} from '../src/server/mac-bundled-document-engine';
// @ts-ignore Build-time Node tooling.
import {stageMacDocumentEngine} from '../scripts/bundled-documents.mjs';

const mac=it.skipIf(process.platform!=='darwin'||process.arch!=='arm64');
const roots:string[]=[];
afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});
const site='lib/python3.12/site-packages',pdf=site+'/pymupdf/libmupdfcpp.so';
const licenses=['licenses/LICENSE.python.txt',site+'/pillow-12.3.0.dist-info/licenses/LICENSE'];
function fixture(){
 const root=mkdtempSync(join(tmpdir(),'文档 offline '));roots.push(root);
 const project=join(root,'Cloustra.app/Contents/Resources/app'),data=join(root,'new data');
 const source=join(project,'runtime/python'),meta=join(project,'runtime/mac-document-engine.json');
 for(const name of ['bin/python3.12','lib/libpython3.12.dylib','lib/python3.12/encodings/__init__.py',
  site+'/pymupdf/__init__.py',pdf,site+'/PIL/Image.py',...licenses,site+'/pip/__init__.py',site+'/PIL/__pycache__/Image.pyc']){
  mkdirSync(dirname(join(source,name)),{recursive:true});
  writeFileSync(join(source,name),name);
 }
 if(process.platform!=='win32')symlinkSync('python3.12',join(source,'bin/python3'));
 return {root,project,data,source,meta};
}

it('leaves legacy installations alone when no signed inventory is present',()=>{
 const {project,data}=fixture();
 expect(planBundledMacDocumentEngine(project,data)).toBeUndefined();
 expect(existsSync(data)).toBe(false);
});
it('fails packaging for an incomplete offline source',()=>{
 const {project,source,meta}=fixture();
 rmSync(join(source,site,'PIL/Image.py'));
 expect(()=>stageMacDocumentEngine(project)).toThrow(/incomplete/i);
 expect(existsSync(meta)).toBe(false);
});
mac('installs and repairs a private copy without changing the signed app or executing the source',async()=>{
 const {project,data,source,meta}=fixture();
 stageMacDocumentEngine(project);
 const manifest=readFileSync(meta);
 const plan=planBundledMacDocumentEngine(project,data)!;
 const [python,other]=await Promise.all([plan.install(),plan.install()]);
 expect(python).toBe(other);
 expect(python).toBe(plan.python);
 expect(python.startsWith(join(data,'document-engines')+'/')).toBe(true);
 const installed=dirname(dirname(python));
 expect(readFileSync(python,'utf8')).toContain('python3.12" -E -s -B');
 for(const name of [pdf,...licenses,'lib/libpython3.12.dylib','bin/python3.12']){
  expect(readFileSync(join(installed,name),'utf8')).toBe(name);
  expect(lstatSync(join(installed,name)).mode&0o777).toBe(name.startsWith('bin/')?0o700:0o600);
 }
 for(const name of ['bin/python3',site+'/pip',site+'/PIL/__pycache__'])expect(existsSync(join(installed,name))).toBe(false);
 const inode=lstatSync(python).ino;
 await planBundledMacDocumentEngine(project,data)!.install();
 expect(lstatSync(python).ino).toBe(inode);
 writeFileSync(join(installed,pdf),'damaged');
 await plan.install();
 expect(readFileSync(join(installed,pdf),'utf8')).toBe(pdf);
 expect(readFileSync(join(source,pdf),'utf8')).toBe(pdf);
 expect(lstatSync(join(source,'bin/python3')).isSymbolicLink()).toBe(true);
 expect(readFileSync(meta)).toEqual(manifest);
 expect(existsSync(join(source,'bin/python'))).toBe(false);
});
mac('refuses damaged files and linked inputs before publishing any executable',async()=>{
 const {root,project,data,source}=fixture();
 stageMacDocumentEngine(project);
 const plan=planBundledMacDocumentEngine(project,data)!;
 const lib=join(source,pdf),external=join(root,'outside');
 writeFileSync(lib,'damaged');
 await expect(plan.install()).rejects.toThrow(/verification/);
 writeFileSync(lib,pdf);
 linkSync(lib,external);
 await expect(plan.install()).rejects.toThrow(/source/);
 rmSync(external);
 renameSync(dirname(lib),external);
 symlinkSync(external,dirname(lib));
 await expect(plan.install()).rejects.toThrow(/source/);
 expect(existsSync(plan.python)).toBe(false);
});
mac('can stop during offline setup and retry with a clean private tree',async()=>{
 const {project,source,data}=fixture();
 for(let i=0;i<80;i++)writeFileSync(join(source,site,'PIL',i+'.py'),'');
 stageMacDocumentEngine(project);
 const plan=planBundledMacDocumentEngine(project,data)!,controller=new AbortController();
 const pending=plan.install(controller.signal);
 controller.abort();
 await expect(pending).rejects.toMatchObject({name:'AbortError'});
 expect(existsSync(plan.python)).toBe(false);
 expect(await plan.install()).toBe(plan.python);
});
mac('refuses a linked manifest, invalid checksums, escaping paths and writes into the app',()=>{
 const {root,project,data,meta}=fixture();
 const manifest=stageMacDocumentEngine(project);
 expect(()=>planBundledMacDocumentEngine(project,join(project,'../data'))).toThrow(/outside/);
 symlinkSync(project,data);
 expect(()=>planBundledMacDocumentEngine(project,data)).toThrow(/outside/);
 writeFileSync(meta,JSON.stringify({...manifest,sha256:'0'.repeat(64)}));
 expect(()=>planBundledMacDocumentEngine(project,data)).toThrow(/manifest/);
 const files={...manifest.files,'lib/../../escape':manifest.files[pdf]};
 const sha256=createHash('sha256').update(JSON.stringify(files)).digest('hex');
 writeFileSync(meta,JSON.stringify({...manifest,files,sha256}));
 expect(()=>planBundledMacDocumentEngine(project,data)).toThrow(/inventory/);
 renameSync(meta,join(root,'outside'));
 symlinkSync(join(root,'outside'),meta);
 expect(()=>planBundledMacDocumentEngine(project,data)).toThrow(/manifest/);
});

mac('includes the checked recipe for a stable Mac source checkout without a DMG',async()=>{
 const workers=mkdtempSync(join(tmpdir(),'source workers '));
 try{
  // @ts-ignore build scripts are JavaScript
  const {stageDocumentEngine}=await import('../scripts/stage-document-engine.mjs');
  stageDocumentEngine(workers,'stable');
  expect(JSON.parse(readFileSync(join(workers,'engine.json'),'utf8')).target).toBe('darwin-arm64');
 }finally{rmSync(workers,{recursive:true,force:true});}
});
