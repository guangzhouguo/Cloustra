import {afterEach,expect,it} from 'vitest';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {chmodSync,existsSync,lstatSync,mkdirSync,mkdtempSync,readFileSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {installDocumentEngine,prepareDocumentEnvironment,planDocumentEngine,documentEnginePending} from '../src/server/document-engine';

const roots:string[]=[];
afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{force:true,recursive:true});});
const hash=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
function fixture(){
 const root=mkdtempSync(join(tmpdir(),'文档 default # '));roots.push(root);
 const assets=join(root,'server/document-workers'),data=join(root,'data'),source=join(root,'staged');
 for(const dir of [assets,data,join(source,'bin')])mkdirSync(dir,{recursive:true});
 const exe=join(source,'bin/python'),body=Buffer.from('#!/bin/sh\necho should-not-probe >"'+root+'/probe"\n');
 writeFileSync(exe,body,{mode:0o700});
 const archive=join(assets,'engine.tar.xz');
 execFileSync('/usr/bin/tar',['-cJf',archive,'-C',source,'bin/python']);
 const manifest={target:process.platform+'-'+process.arch,sha256:hash(readFileSync(archive)),files:{'bin/python':hash(body)}};
 const meta=join(assets,'engine.json');
 writeFileSync(meta,JSON.stringify(manifest));
 return {root,data,assets,body,archive,meta,manifest};
}

it('keeps existing platform or source runtimes when no embedded engine ships',async()=>{
 const root=mkdtempSync(join(tmpdir(),'no-engine-'));roots.push(root);
 expect(await installDocumentEngine(root,root)).toBeUndefined();
});
const unix=it.skipIf(process.platform==='win32');
unix('installs offline once on an old host, without running Python or changing the signed server',async()=>{
 const {root,data,assets,body,archive}=fixture();
 const [a,b]=await Promise.all([installDocumentEngine(data,assets),installDocumentEngine(data,assets)]);
 expect(a).toEqual(b);
 expect(readFileSync(a!)).toEqual(body);
 expect(a).toContain(data);
 expect(existsSync(join(root,'probe'))).toBe(false);
 expect(await installDocumentEngine(data,assets)).toEqual(a);
 expect(existsSync(archive)).toBe(true);
});
unix('repairs changed files and injected imports without following links into another directory',async()=>{
 const {root,data,assets,body}=fixture(),path=(await installDocumentEngine(data,assets))!;
 chmodSync(path,0o700);writeFileSync(path,'broken');
 expect(readFileSync((await installDocumentEngine(data,assets))!)).toEqual(body);
 const external=join(root,'leave-alone');writeFileSync(external,'safe');
 symlinkSync(external,join(dirname(path),'extra.py'));
 expect(readFileSync((await installDocumentEngine(data,assets))!)).toEqual(body);
 expect(existsSync(join(dirname(path),'extra.py'))).toBe(false);
 expect(readFileSync(external,'utf8')).toBe('safe');
});
unix('rejects a corrupt archive, wrong platform, or modified extraction inventory',async()=>{
 const {archive,data,assets,meta,manifest}=fixture();
 writeFileSync(meta,JSON.stringify({...manifest,target:'other'}));
 await expect(installDocumentEngine(data,assets)).rejects.toThrow();
 writeFileSync(meta,JSON.stringify({...manifest,files:{}}));
 await expect(installDocumentEngine(data,assets)).rejects.toThrow();
 writeFileSync(meta,JSON.stringify(manifest));writeFileSync(archive,'damaged');
 await expect(installDocumentEngine(data,assets)).rejects.toThrow();
});
unix('ignores the old broken virtualenv and repairs an interrupted installation during the next check',async()=>{
 const {root,data,assets,body}=fixture();
 const legacy=join(root,'.local/pdf-editor-venv/bin/python');
 mkdirSync(dirname(legacy),{recursive:true});
 symlinkSync(join(root,'removed-python'),legacy);
 const oldEnv={UW_PDF_PYTHON:legacy,MAC_BUTLER_RELEASE_CHANNEL:'development'};
 const python=await prepareDocumentEnvironment(data,assets,oldEnv);
 expect(python).not.toBe(legacy);
 expect(readFileSync(python!)).toEqual(body);
 expect(lstatSync(legacy).isSymbolicLink()).toBe(true);
 chmodSync(python!,0o600);
 expect(await prepareDocumentEnvironment(data,assets,oldEnv)).toBe(python);
 expect(lstatSync(python!).mode&0o100).toBeTruthy();
 rmSync(python!);
 expect(await prepareDocumentEnvironment(data,assets,oldEnv)).toBe(python);
 expect(readFileSync(python!)).toEqual(body);
 expect(existsSync(join(root,'probe'))).toBe(false);
});
unix('rejects missing release assets and never redirects extraction through a symlink',async()=>{
 const {root,data,assets,meta,archive}=fixture();
 const env={MAC_BUTLER_RELEASE_CHANNEL:'development'};
 symlinkSync(root,join(data,'document-engines'));
 await expect(prepareDocumentEnvironment(data,assets,env)).rejects.toThrow(/directory/);
 rmSync(meta);
 await expect(prepareDocumentEnvironment(data,assets,env)).rejects.toThrow(/Incomplete/);
 rmSync(archive);
 await expect(prepareDocumentEnvironment(data,assets,env)).rejects.toThrow(/Missing bundled/);
});
unix('installs a pinned external runtime once and never needs the download when the files are healthy',async()=>{
 const {root,data,assets,archive,meta,body,manifest}=fixture();
 rmSync(archive);
 const version=hash(Buffer.from(JSON.stringify(Object.entries(manifest.files))));
 const packages={archive:'python.tar.gz',sha256:hash(body),wheels:{}};
 writeFileSync(meta,JSON.stringify({target:manifest.target,sha256:version,packages}));
 let downloads=0;
 async function fetchRuntime(_spec:unknown,_assets:string,stage:string){
  downloads++;
  await new Promise(done=>setTimeout(done,10));
  mkdirSync(join(stage,'bin'),{recursive:true});
  writeFileSync(join(stage,'bin/python'),body,{mode:0o700});
 }
 const plan=planDocumentEngine(data,assets,fetchRuntime)!;
 expect(downloads).toBe(0);
 expect(existsSync(plan.python)).toBe(false);
 const pending=plan.install();
 expect(documentEnginePending(plan.python)).toBe(true);
 await Promise.all([pending,planDocumentEngine(data,assets,fetchRuntime)!.install()]);
 expect(downloads).toBe(1);
 expect(documentEnginePending(plan.python)).toBe(false);
 expect(readFileSync(plan.python)).toEqual(body);
 await planDocumentEngine(data,assets,fetchRuntime)!.install();
 expect(downloads).toBe(1);
 rmSync(plan.python);
 symlinkSync(join(root,'not-installed'),plan.python);
 await expect(planDocumentEngine(data,assets,async()=>{throw Error('offline');})!.install()).rejects.toThrow('offline');
 expect(documentEnginePending(plan.python)).toBe(false);
 expect(existsSync(plan.python)).toBe(false);
 await planDocumentEngine(data,assets,fetchRuntime)!.install();
 expect(downloads).toBe(2);
 expect(readFileSync(plan.python)).toEqual(body);
});
