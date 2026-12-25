import {afterEach,expect,it} from 'vitest';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {cpSync,existsSync,linkSync,mkdirSync,mkdtempSync,readFileSync,renameSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {tmpdir} from 'node:os';
// @ts-ignore Exercise the real JS packaging entry point.
import {stageDocumentEngine,stageWindowsDocumentEngine} from '../scripts/stage-document-engine.mjs';
import {planWindowsDocumentEngine} from '../src/server/windows-document-engine';

const roots:string[]=[];
const directoryLink=process.platform==='win32'?'junction':'dir';
afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});
function fixture(){
 const root=mkdtempSync(join(tmpdir(),'云舱 documents '));roots.push(root);
 const source=join(root,'.local/windows-python'),assets=join(root,'dist/server/document-workers'),data=join(root,'private');
 mkdirSync(assets,{recursive:true});
 for(const file of ['python.exe','python314.dll','python314.zip','Lib/site-packages/pymupdf/__init__.py','Lib/site-packages/PIL/Image.py']){
  mkdirSync(dirname(join(source,file)),{recursive:true});
  writeFileSync(join(source,file),file);
 }
 writeFileSync(join(source,'python314._pth'),'python314.zip\n.\nLib/site-packages\nimport site\n');
 const stage=()=>stageWindowsDocumentEngine(assets,root);
 stage();
 return {root,source,assets,data,stage,plan:()=>planWindowsDocumentEngine(root,data,assets)};
}

it.each(['source','development','stable'])('stages a private offline copy and reuses it after the %s source disappears',async channel=>{
 const {root,source,assets,data,plan}=fixture();
 const packaged=join(root,'runtime/python');
 if(channel!=='source'){
  cpSync(source,packaged,{recursive:true});
  writeFileSync(join(root,'installation.json'),JSON.stringify({format:1,application:'mac-butler',channel,buildId:'build'}));
  writeFileSync(join(source,'python.exe'),'unused checkout');
 }
 const engine=plan();
 expect(dirname(dirname(engine.python))).toBe(join(data,'document-engines'));
 expect(await engine.install()).toBe(engine.python);
 expect(readFileSync(engine.python,'utf8')).toBe('python.exe');
 const active=channel==='source'?source:packaged;
 expect(readFileSync(join(active,'python.exe'),'utf8')).toBe('python.exe');
 expect(existsSync(join(assets,'engine.json'))).toBe(false);
 rmSync(active,{recursive:true});
 expect(await plan().install()).toBe(engine.python);
});

it('repairs changed files and removes foreign imports without following directory links',async()=>{
 const {root,plan}=fixture(),engine=plan(),binary=await engine.install();
 writeFileSync(binary,'corrupt');
 const other=join(root,'outside');
 mkdirSync(other);writeFileSync(join(other,'preserve'),'original');
 symlinkSync(other,join(dirname(binary),'injected'),directoryLink);
 writeFileSync(join(dirname(binary),'sitecustomize.py'),'injected');
 expect(await engine.install()).toBe(binary);
 expect(readFileSync(binary,'utf8')).toBe('python.exe');
 expect(existsSync(join(dirname(binary),'sitecustomize.py'))).toBe(false);
 expect(existsSync(join(dirname(binary),'injected'))).toBe(false);
 expect(readFileSync(join(other,'preserve'),'utf8')).toBe('original');
});

it('uses a new digest on upgrade and rejects corrupted or linked repair inputs',async()=>{
 const {root,source,stage,plan}=fixture(),old=await plan().install();
 writeFileSync(join(source,'python.exe'),'new');stage();
 const engine=plan();
 expect(engine.python).not.toBe(old);
 writeFileSync(join(source,'python.exe'),'tampered');
 await expect(engine.install()).rejects.toThrow();
 expect(existsSync(engine.python)).toBe(false);
 writeFileSync(join(source,'python.exe'),'new');
 linkSync(join(source,'python314.dll'),join(root,'linked'));
 await expect(engine.install()).rejects.toThrow();
 expect(()=>stage()).toThrow();
 expect(readFileSync(old,'utf8')).toBe('python.exe');
});

it('rejects junctions at the source and cache boundaries and never publishes after cancellation',async()=>{
 const {root,source,data,plan}=fixture();
 const engine=plan(),other=join(root,'other');
 await expect(engine.install(AbortSignal.abort())).rejects.toThrow();
 renameSync(source,other);symlinkSync(other,source,directoryLink);
 await expect(engine.install()).rejects.toThrow();
 rmSync(source);renameSync(other,source);
 mkdirSync(data,{recursive:true});mkdirSync(other);
 rmSync(join(data,'document-engines'),{recursive:true,force:true});
 symlinkSync(other,join(data,'document-engines'),directoryLink);
 await expect(async()=>plan().install()).rejects.toThrow();
 expect(existsSync(engine.python)).toBe(false);
});

it('fails closed for an external search path, malformed metadata and out-of-tree names',()=>{
 const {assets,source,stage,plan}=fixture();
 const file=join(assets,'windows-engine.json'),meta=JSON.parse(readFileSync(file,'utf8'));
 writeFileSync(join(source,'Lib/site-packages/evil.pth'),'import injected');
 expect(()=>stage()).toThrow();
 rmSync(join(source,'Lib/site-packages/evil.pth'));
 writeFileSync(join(source,'python314._pth'),'..\\outside\n');
 expect(()=>stage()).toThrow();
 for(const name of ['../python.exe','C:/python.exe','Lib\\bad.py','con.txt','bad.','Lib/x:ads']){
  const files={...meta.files,[name]:meta.files['python.exe']};
  const sha256=createHash('sha256').update(JSON.stringify(files)).digest('hex');
  writeFileSync(file,JSON.stringify({...meta,files,sha256}));
  expect(plan).toThrow();
 }
 writeFileSync(file,JSON.stringify({...meta,target:'linux-x64'}));
 expect(plan).toThrow();
 rmSync(file);expect(plan).toThrow();
});

it.runIf(process.platform==='win32'&&process.arch==='x64'&&existsSync('.local/windows-python/python.exe'))('loads PDF and image support from a repaired Windows cache under a Unicode path',async()=>{
 const root=mkdtempSync(join(tmpdir(),'文档 engine '));roots.push(root);
 const assets=join(root,'workers'),data=join(root,'用户');
 mkdirSync(assets);
 stageDocumentEngine(assets,'development');
 const plan=planWindowsDocumentEngine(process.cwd(),data,assets);
 const python=await plan.install();
 const site=join(dirname(python),'Lib/site-packages');
 rmSync(join(site,'PIL/Image.py'));
 expect(await plan.install()).toBe(python);
 // A worker directory and inherited Python path must not override the managed imports.
 writeFileSync(join(assets,'pymupdf.py'),'raise RuntimeError("unexpected worker import")');
 const script=join(assets,'check.py');
 writeFileSync(script,`import io, pathlib, sys, pymupdf
from PIL import Image
root=pathlib.Path(sys.executable).resolve().parent
for module in (pymupdf, Image):
    assert pathlib.Path(module.__file__).resolve().is_relative_to(root)
doc=pymupdf.open()
page=doc.new_page(width=32,height=24)
assert doc.tobytes().startswith(b'%PDF')
image=Image.open(io.BytesIO(page.get_pixmap().tobytes('png')))
image.load()
assert image.size==(32,24)`);
 const result=spawnSync(python,['-I','-B',script],{
  cwd:assets,env:{...process.env,PYTHONPATH:assets},windowsHide:true,timeout:20000,encoding:'utf8'
 });
 expect(result.status,result.stderr).toBe(0);
 expect(existsSync(join(site,'PIL/__pycache__'))).toBe(false);
},60000);
