import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,lstatSync,mkdirSync,mkdtempSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
export const pythonVersion='3.14.10';
export const pythonSHA256=Buffer.from('kJBeZKhAVX2MG8T1t02z1+6F4/+yF2EcrBx4E6zqQVk=','base64').toString('hex');
export const pythonRoot=join(root,'.local/windows-python');
const packages=['PyMuPDF==1.28.2','Pillow==12.3.0'];
const probe=['-I','-B','-c',`import importlib.metadata, pathlib, sys, pymupdf
from PIL import Image
assert sys.version.split()[0] == '${pythonVersion}'
for spec in ${JSON.stringify(packages)}:
    name, version = spec.split("==")
    assert importlib.metadata.version(name) == version
for module in (pymupdf, Image):
    assert pathlib.Path(module.__file__).resolve().is_relative_to(pathlib.Path(sys.executable).resolve().parent)
d=pymupdf.open(); d.new_page(); assert d.tobytes().startswith(b"%PDF")
assert Image.new("RGBA",(1,1)).size == (1,1)`];
function run(command,args){const r=spawnSync(command,args,{cwd:root,stdio:'inherit',windowsHide:true});if(r.error)throw r.error;if(r.status!==0)throw Error('Windows runtime setup failed');}
async function download(url,path,sha256){
 const valid=file=>lstatSync(file,{throwIfNoEntry:false})?.isFile()&&createHash('sha256').update(readFileSync(file)).digest('hex')===sha256;
 if(valid(path))return;
 const temporary=mkdtempSync(join(dirname(path),'download-')),part=join(temporary,'payload');
 try{
  run('curl.exe',['--fail','--location','--proto','=https','--proto-redir','=https','--retry','2','--connect-timeout','15','--max-time','180','--silent','--show-error','--output',part,url]);
  if(!valid(part))throw Error('Runtime download checksum mismatch');
  renameSync(part,path);
 }finally{rmSync(temporary,{recursive:true,force:true});}
}
export async function bootstrapWindows(){
 if(process.platform!=='win32'||process.arch!=='x64')throw Error('Windows 10/11 x64 build required');
 if(!existsSync(join(root,'native/windows/node_modules/ssh2/package.json')))run(process.execPath,[process.env.npm_execpath??process.argv.find(v=>v.startsWith('--npm-cli='))?.slice(10)??join(dirname(process.execPath),'node_modules/npm/bin/npm-cli.js'),'ci','--prefix',join(root,'native/windows'),'--omit=optional','--ignore-scripts','--no-audit','--no-fund']);
 return ensureWindowsDocuments({tests:process.argv.includes('--tests')});
}
// Source builds only need the document engine. Do not install SSH or test dependencies here.
export async function ensureWindowsDocuments({tests=false,project=root}={}){
 if(process.platform!=='win32'||process.arch!=='x64')throw Error('Windows 10/11 x64 build required');
 const local=join(project,'.local'),destination=join(local,'windows-python'),cache=join(local,'windows-downloads');
 for(const dir of [local,destination,cache]){
  const stat=lstatSync(dir,{throwIfNoEntry:false});
  if(stat&&!stat.isDirectory())throw Error('Expected a Windows build directory: '+dir);
 }
 const current=join(destination,'python.exe');
 if(!tests&&lstatSync(current,{throwIfNoEntry:false})?.isFile()
    &&spawnSync(current,probe,{windowsHide:true,stdio:'ignore',timeout:30000}).status===0)return destination;
 mkdirSync(cache,{recursive:true});
 const archive=join(cache,`python-${pythonVersion}.zip`);
 await download(`https://www.python.org/ftp/python/${pythonVersion}/python-${pythonVersion}-embed-amd64.zip`,archive,pythonSHA256);
 // Avoid mixed versions from pip --target and keep the old installation on failed downloads or probes.
 const stage=mkdtempSync(join(local,'windows-python-stage-'));
 try{
  run('tar.exe',['-xf',archive,'-C',stage]);
  mkdirSync(join(stage,'Lib/site-packages'),{recursive:true});
  writeFileSync(join(stage,'python314._pth'),'python314.zip\n.\nLib/site-packages\nimport site\n');
  const python=join(stage,'python.exe');
  const response=await fetch('https://pypi.org/pypi/pip/json');if(!response.ok)throw Error('Cannot retrieve pip metadata');const metadata=await response.json();
  const wheel=metadata.urls.find(file=>/^pip-[\w.+-]+\.whl$/.test(file.filename));if(!wheel)throw Error('pip wheel missing');
  const pip=join(cache,wheel.filename);await download(wheel.url,pip,wheel.digests.sha256);
  run(python,['-I','-B','-c','import sys,runpy;sys.path.insert(0,sys.argv.pop(1));runpy.run_module("pip",run_name="__main__")',pip,'install','--disable-pip-version-check','--only-binary=:all:','--target',join(stage,'Lib/site-packages'),...packages,...(tests?['-r',join(project,'scripts/test-requirements.txt')]:[])]);
  run(python,probe);
  const previous=existsSync(destination)?stage+'-previous':undefined;
  if(previous)renameSync(destination,previous);
  try{renameSync(stage,destination);}
  catch(error){if(previous)renameSync(previous,destination);throw error;}
  if(previous)rmSync(previous,{recursive:true,force:true});
  return destination;
 }finally{rmSync(stage,{recursive:true,force:true});}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))bootstrapWindows().catch(error=>{console.error(error.message);process.exitCode=1;});
