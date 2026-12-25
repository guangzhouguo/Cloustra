import {execFile} from 'node:child_process';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {planDocumentEngine} from './document-engine.js';
import {planBundledMacDocumentEngine} from './mac-bundled-document-engine.js';
import {planWindowsDocumentEngine} from './windows-document-engine.js';

const run=promisify(execFile);
type Tools={documents:boolean;layeredImages:boolean};
type Plan={python:string;install:(signal?:AbortSignal)=>Promise<string>};
const checking=new Map<string,Promise<Tools & {python:string}>>();

// A valid hash alone cannot tell whether this host will load a native library.
// Use the final interpreter and exercise both formats without touching user files.
const probe=`
import io, json, sys
from pathlib import Path
def local(module):
    return Path(module.__file__).resolve().is_relative_to(Path(sys.prefix).resolve())

def pdf():
    import pymupdf
    if not local(pymupdf): return False
    with pymupdf.open() as doc:
        page = doc.new_page(width=32, height=32)
        page.add_text_annot((5,5), "Cloustra")
        data = doc.tobytes()
    with pymupdf.open(stream=data, filetype="pdf") as doc:
        page = doc[0]
        return page.first_annot.info["content"] == "Cloustra" and page.get_pixmap().width == 32

def image():
    from PIL import Image
    if not local(Image): return False
    stream = io.BytesIO()
    pixel = (3, 7, 11, 255)
    Image.new("RGBA", (2,2), pixel).save(stream, format="PNG")
    stream.seek(0)
    with Image.open(stream) as decoded:
        return decoded.getpixel((1,1)) == pixel

def check(fn):
    try:
        return bool(fn())
    except Exception:
        return False
print(json.dumps(dict(documents=check(pdf),layeredImages=check(image))))
`;

export async function verifyDocumentTools(python:string,signal?:AbortSignal):Promise<Tools>{
 try{
  const {stdout}=await run(python,['-I','-B','-c',probe],{
   windowsHide:true,timeout:10000,signal,maxBuffer:8192,encoding:'utf8'
  });
  const result=JSON.parse(stdout);
  return {documents:result.documents===true,layeredImages:result.layeredImages===true};
 }catch{
  signal?.throwIfAborted();
  return {documents:false,layeredImages:false};
 }
}

export async function checkedDocuments(plan:Plan,signal?:AbortSignal,verify=verifyDocumentTools){
 signal?.throwIfAborted();
 const active=checking.get(plan.python);
 if(active)return active;
 const task=(async()=>{
  const python=await plan.install(signal);
  signal?.throwIfAborted();
  if(python!==plan.python)throw Error('Unexpected document runtime path');
  return {python,...await verify(python,signal)};
 })().finally(()=>checking.delete(plan.python));
 checking.set(plan.python,task);
 return task;
}

export function planDesktopDocuments(projectRoot:string,dataDir:string,assets=import.meta.url.endsWith('.ts')
 ?join(projectRoot,'dist/server/document-workers'):fileURLToPath(new URL('../document-workers/',import.meta.url))):Plan{
 if(process.platform==='win32')return planWindowsDocumentEngine(projectRoot,dataDir,assets);
 if(process.platform==='darwin'&&process.env.MAC_BUTLER_RELEASE_CHANNEL==='stable'){
  const bundled=planBundledMacDocumentEngine(projectRoot,dataDir);
  if(bundled)return bundled;
  // A pre-migration signed Mac installation pins the embedded executable in release-lib.
  const python=join(projectRoot,'runtime/python/bin/python3');
  if(process.env.UW_PDF_PYTHON===python)return {python,install:async()=>python};
 }
 const plan=planDocumentEngine(dataDir,assets);
 if(!plan)throw Error('缺少文档组件清单，请安装完整更新。Missing document manifest. Install the complete update.');
 return plan;
}

export async function checkDesktopDocuments(projectRoot:string,dataDir:string,assets?:string,signal?:AbortSignal){
 return checkedDocuments(planDesktopDocuments(projectRoot,dataDir,assets),signal);
}

// A transactional update needs a health response before it can release its
// write barrier. Once released, start exactly once, even if setup fails.
export function createDocumentStartup(check:()=>Promise<Tools>){
 let initial:Promise<Tools>|undefined;
 const recheck=async():Promise<Tools>=>{
  try{
   const {documents,layeredImages}=await check();
   return {documents,layeredImages};
  }catch{return {documents:false,layeredImages:false};}
 };
 return {
  start(blocked:boolean){if(!blocked)return initial??=recheck();},
  recheck
 };
}
