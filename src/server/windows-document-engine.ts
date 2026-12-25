import {createHash} from 'node:crypto';
import {lstatSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {primePrivatePaths,privatePath,secureDirectory} from '../shared/private-files.mjs';

const digest=(bytes:Buffer|string)=>createHash('sha256').update(bytes).digest('hex');
const sha256=/^[a-f0-9]{64}$/;
const invalid=()=>Error('Invalid Windows document engine inventory');

function inventory(assets:string){
 if(!lstatSync(assets).isDirectory())throw invalid();
 const path=join(assets,'windows-engine.json'),stat=lstatSync(path,{throwIfNoEntry:false});
 if(!stat?.isFile()||stat.nlink!==1||stat.size>4*1024*1024)throw invalid();
 const {target,sha256:version,files}=JSON.parse(readFileSync(path,'utf8')) as {
  target:string;sha256:string;files:Record<string,string>;
 };
 if(target!=='win32-x64'||typeof version!=='string'||!files?.['python.exe']||digest(JSON.stringify(files))!==version)throw invalid();
 const names=new Set<string>();
 for(const [name,hash] of Object.entries(files)){
  const key=name.toLowerCase();
  if(typeof hash!=='string'||!sha256.test(hash)||names.has(key)
   ||name.split('/').some(part=>!part||/[<>:"\\|?*\x00-\x1f]|[. ]$/.test(part)
    ||/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part)))throw invalid();
  names.add(key);
 }
 return {version,files};
}

// Existing Windows installations and source builds use distinct read-only seeds.
// Never discover an interpreter from PATH, an environment override or a previous build.
export function planWindowsDocumentEngine(projectRoot:string,dataDir:string,assets:string){
 const {version,files}=inventory(assets);
 const base=resolve(dataDir,'document-engines'),root=join(base,version),python=join(root,'python.exe');

 // Walk actual entries instead of resolving strings from the manifest. Check the complete
 // import tree, including DLLs and startup hooks. A junction never becomes a copy source.
 function verify(tree:string,signal?:AbortSignal,copyTo?:string){
  const paths:string[]=[];
  let count=0;
  function visit(folder:string){
   signal?.throwIfAborted();
   const path=join(tree,folder);
   if(!lstatSync(path).isDirectory())throw invalid();
   if(!copyTo)paths.push(path);
   for(const part of readdirSync(path)){
    const name=folder?folder+'/'+part:part,file=join(path,part),stat=lstatSync(file);
    if(stat.isDirectory()){
     if(copyTo&&part==='__pycache__')continue;
     if(copyTo)mkdirSync(join(copyTo,name),{mode:0o700});
     visit(name);
     continue;
    }
    if(!stat.isFile()||stat.nlink!==1||!Object.hasOwn(files,name))throw invalid();
    const bytes=readFileSync(file);
    if(digest(bytes)!==files[name])throw invalid();
    if(copyTo)writeFileSync(join(copyTo,name),bytes,{flag:'wx',mode:0o600});
    else paths.push(file);
    count++;
   }
  }
  visit('');
  if(count!==Object.keys(files).length)throw invalid();
  // The development host uses the native ACL helper. Batch the stable host fallback
  // within the private-path cache's capacity, including optional test dependencies.
  for(let i=0;i<paths.length;i+=256){
   const batch=paths.slice(i,i+256);
   primePrivatePaths(batch);
   // If the shared cache rolled over mid-batch, refill just the evicted prefix
   // together. Otherwise primePrivatePaths returns without a subprocess.
   if(i)primePrivatePaths(batch);
   if(!batch.every(file=>privatePath(file)))throw Error('Unsafe Windows document engine permissions');
  }
 }

 async function install(signal?:AbortSignal){
  signal?.throwIfAborted();
  const data=lstatSync(dataDir,{throwIfNoEntry:false});
  if(data&&!data.isDirectory())throw Error('Unsafe Windows document data directory');
  secureDirectory(base);
  if(!privatePath(base))throw Error('Unsafe Windows document cache');
  if(lstatSync(root,{throwIfNoEntry:false})){
   try{verify(root,signal);return python;}catch{signal?.throwIfAborted();}
  }
  const marker=lstatSync(join(projectRoot,'installation.json'),{throwIfNoEntry:false});
  const parent=join(projectRoot,marker?'runtime':'.local');
  if((marker&&!marker.isFile())||!lstatSync(parent).isDirectory())throw invalid();
  const seed=join(parent,marker?'python':'windows-python');
  const work=mkdtempSync(join(base,'.install-')),stage=join(work,'new');
  try{
   if(lstatSync(root,{throwIfNoEntry:false}))renameSync(root,join(work,'invalid'));
   mkdirSync(stage,{mode:0o700});
   verify(seed,signal,stage);
   verify(stage,signal);
   signal?.throwIfAborted();
   renameSync(stage,root);
   return python;
  }finally{rmSync(work,{force:true,recursive:true});}
 }
 return {python,install};
}
