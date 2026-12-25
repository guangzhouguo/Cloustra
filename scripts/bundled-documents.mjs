import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {accessSync,constants,cpSync,existsSync,lstatSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,readlinkSync,realpathSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename,dirname,isAbsolute,join,relative,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const pythonVersion='3.12.15',pythonRelease='20261013';
const pythonArchive=`cpython-${pythonVersion}+${pythonRelease}-aarch64-apple-darwin-install_only_stripped.tar.gz`;
const pythonURL=`https://github.com/astral-sh/python-build-standalone/releases/download/${pythonRelease}/${pythonArchive}`;
const pythonSHA256='9866e11cf2ae9caa1e671383786f248859a52dd8bfb702fb4c0dc2c65f1d36de';
const packages=['PyMuPDF==1.28.2','Pillow==12.3.0'];
function target(platform,arch){
 if(platform!=='darwin'||arch!=='arm64')throw Error('Bundled documents currently require the supported darwin-arm64 target');
}
function run(command,args,options={}){
 const result=spawnSync(command,args,{encoding:'utf8',stdio:['ignore','pipe','pipe'],...options});
 if(result.error)throw result.error;
 if(result.status!==0)throw Error(`${command} failed (${result.status}): ${(result.stderr??'').toString().trim().slice(-4000)}`);
 return (result.stdout??'').toString().trim();
}
function architecture(file,arch){
 try{accessSync(file,constants.X_OK);run('/usr/bin/lipo',[file,'-verify_arch',arch]);}
 catch{throw Error(`Runtime executable has no usable ${arch} CPU architecture: ${file}`);}
}
/** Keep relative framework links, but never copy anything outside the runtime. */
function runtimeTree(directory){
 const canonical=realpathSync(directory);
 const walk=path=>{
  const entry=lstatSync(path);
  if(entry.isSymbolicLink()){
   const destination=relative(canonical,realpathSync(path));
   if(isAbsolute(readlinkSync(path))||destination==='..'||destination.startsWith('../')||isAbsolute(destination))throw Error(`Runtime link is escaping outside its bundle: ${path}`);
  }else if(entry.isDirectory())for(const name of readdirSync(path))walk(join(path,name));
  else if(!entry.isFile())throw Error(`Unsupported runtime file: ${path}`);
 };
 walk(directory);
}
export function verifyPythonArchive(file,platform,arch){
 target(platform,arch);
 if(!lstatSync(file).isFile()||createHash('sha256').update(readFileSync(file)).digest('hex')!==pythonSHA256)throw Error('Python archive checksum mismatch');
 return pythonSHA256;
}
function isolatedPythonEnv(){
 const env={...process.env,PYTHONNOUSERSITE:'1',PYTHONDONTWRITEBYTECODE:'1'};
 for(const name of ['PYTHONHOME','PYTHONPATH','VIRTUAL_ENV','CONDA_PREFIX'])delete env[name];
 return env;
}
export function pythonPackageArguments(proxy){
 if(proxy){let url;try{url=new URL(proxy);}catch{throw Error('Invalid build proxy');}if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.hash)throw Error('Invalid build proxy');}
 return ['-I','-m','pip','--isolated','install',...(proxy?['--proxy',proxy]:[]),'--index-url','https://pypi.org/simple','--disable-pip-version-check','--no-cache-dir','--only-binary=:all:','--no-compile',...packages];
}
// The document engine and the DMG use the same pinned wheels. Validate bytes
// before invoking pip, and prevent any index access during a cached build.
export function cachedWheelArguments(cache,wheels){
 const files=Object.entries(wheels).map(([url,expected])=>[join(cache,basename(new URL(url).pathname)),expected]);
 if(!files.length||files.some(([file])=>!existsSync(file)))return;
 for(const [file,expected] of files){
  if(!lstatSync(file).isFile()||createHash('sha256').update(readFileSync(file)).digest('hex')!==expected)
   throw Error('Cached document wheel checksum mismatch: '+basename(file));
 }
 return ['-I','-m','pip','--isolated','install','--no-index','--no-deps','--no-cache-dir','--disable-pip-version-check','--no-compile',...files.map(([file])=>file)];
}
function stagePython(payload,cache,platform,arch,proxy){
 mkdirSync(cache,{recursive:true});
 const archive=join(cache,pythonArchive);
 if(!existsSync(archive)){
  const partial=archive+`.${process.pid}.part`;
  try{
   run('curl',['--fail','--location','--proto','=https','--proto-redir','=https','--tlsv1.2','--retry','2','--output',partial,pythonURL]);
   verifyPythonArchive(partial,platform,arch);renameSync(partial,archive);
  }finally{rmSync(partial,{force:true});}
 }
 verifyPythonArchive(archive,platform,arch);
 const temporary=mkdtempSync(join(tmpdir(),'butler-python-'));
 const destination=join(payload,'runtime/python');
 if(existsSync(destination))throw Error('Python runtime destination already exists');
 try{
  run('tar',['-xzf',archive,'-C',temporary]);
  const extracted=join(temporary,'python');runtimeTree(extracted);
  mkdirSync(dirname(destination),{recursive:true});
  cpSync(extracted,destination,{recursive:true,verbatimSymlinks:true});
 }finally{rmSync(temporary,{recursive:true,force:true});}
 const python=join(destination,'bin/python3'),env=isolatedPythonEnv();architecture(python,arch);
 const spec=JSON.parse(readFileSync(join(root,'scripts/document-packages.json'),'utf8'))[platform+'-'+arch];
 run(python,cachedWheelArguments(cache,spec.wheels)??pythonPackageArguments(proxy),{env});
 run(python,['-I','-c',`import importlib.metadata,pathlib,sys,pymupdf,PIL
assert sys.version_info[:3] == (3,12,15)
assert importlib.metadata.version('PyMuPDF') == '1.28.2'
assert importlib.metadata.version('Pillow') == '12.3.0'
for module in (pymupdf,PIL): assert pathlib.Path(module.__file__).resolve().is_relative_to(pathlib.Path(sys.prefix).resolve())
d=pymupdf.open();d.new_page();assert d.tobytes().startswith(b'%PDF')
from PIL import Image
assert Image.new('RGBA',(1,1)).size == (1,1)`],{env});
 // Retain the complete CPython license tree and installed wheel dist-info/licenses.
 runtimeTree(destination);
 return {version:pythonVersion,release:pythonRelease,url:pythonURL,sha256:pythonSHA256,path:'runtime/python/bin/python3',packages};
}
function stageNotability(payload,arch){
 const source=join(root,'vendor/notability-to-pdf'),temporary=mkdtempSync(join(tmpdir(),'butler-notability-build-'));
 const destination=join(payload,'runtime/notability');
 if(existsSync(destination))throw Error('Notability runtime destination already exists');
 try{
  run('/usr/bin/xcrun',['swift','build','--configuration','release','--arch',arch,'--package-path',source,'--scratch-path',temporary]);
  const binary=join(temporary,'release/notability-convert');architecture(binary,arch);
  mkdirSync(join(destination,'bin'),{recursive:true});
  cpSync(binary,join(destination,'bin/notability-convert'));
  for(const name of ['LICENSE','UPSTREAM.md'])cpSync(join(source,name),join(destination,name));
 }finally{rmSync(temporary,{recursive:true,force:true});}
 return {path:'runtime/notability/bin/notability-convert',license:'runtime/notability/LICENSE'};
}
// Seal a relocatable subset alongside the existing, read-only standalone Python.
// Preserve Python and wheel licenses. Omit pip's scripts, caches and interpreter aliases.
export function stageMacDocumentEngine(payload){
 const source=join(payload,'runtime/python'),files={};
 const visit=(folder='')=>{
  const dir=join(source,folder);
  if(!lstatSync(dir).isDirectory())throw Error('Invalid bundled document directory');
  for(const part of readdirSync(dir).sort()){
   const name=folder?folder+'/'+part:part,file=join(dir,part),entry=lstatSync(file);
   if(entry.isSymbolicLink()||part==='__pycache__'||part.endsWith('.pyc'))continue;
   if(entry.isDirectory()){
    if(!folder&&!['bin','lib','licenses'].includes(part))continue;
    if(folder==='bin'||(folder==='lib'&&part!=='python3.12'))continue;
    if(folder==='lib/python3.12'&&/^(ensurepip|venv|idlelib|tkinter|turtledemo|config-.*)$/.test(part))continue;
    if(folder==='lib/python3.12/site-packages'&&!/^(fitz|PIL|pymupdf|(pillow|pymupdf)(\.libs|-[\d.]+\.dist-info))$/i.test(part))continue;
    visit(name);
    continue;
   }
   if(!folder&&!/^LICENSE/.test(name))continue;
   if(folder==='bin'&&name!=='bin/python3.12')continue;
   if(folder==='lib'&&!/^libpython3\.12\..*dylib$/.test(part))continue;
   if(folder==='lib/python3.12/site-packages')continue;
   if(!entry.isFile()||entry.nlink!==1)throw Error('Invalid bundled document source');
   files[name]=createHash('sha256').update(readFileSync(file)).digest('hex');
  }
 };
 visit();
 for(const path of ['bin/python3.12','lib/python3.12/encodings/__init__.py','lib/python3.12/site-packages/pymupdf/__init__.py','lib/python3.12/site-packages/PIL/Image.py']){
  if(!files[path])throw Error('Incomplete bundled document engine: '+path);
 }
 const sha256=createHash('sha256').update(JSON.stringify(files)).digest('hex');
 const manifest={format:1,target:'darwin-arm64',sha256,files};
 writeFileSync(join(payload,'runtime/mac-document-engine.json'),JSON.stringify(manifest)+'\n',{flag:'wx'});
 return manifest;
}
/** Build-time only; installed apps use these runtimes without downloads or user venvs. */
export async function stageBundledDocuments(payload,{platform,arch,cache,officeApp,proxy}){
 target(platform,arch);
 if(process.platform!==platform||process.arch!==arch)throw Error('Bundled documents must be built on native darwin-arm64');
 if(!cache)throw Error('A build cache directory is required for bundled documents');
 if(officeApp!==undefined)throw Error('Bundling a full Office app is no longer supported.');
 if(existsSync(join(payload,'runtime/office')))throw Error('Refusing a stale full Office runtime in the package.');
 const python=stagePython(payload,cache,platform,arch,proxy);
 stageMacDocumentEngine(payload);
 const notability=stageNotability(payload,arch);
 const metadata={format:1,python,notability,office:null};
 writeFileSync(join(payload,'runtime/documents.json'),JSON.stringify(metadata,null,2)+'\n',{flag:'wx'});
 return metadata;
}
