import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {prepareMacPackages,type MacPackages} from './mac-document-packages.js';

const workers=import.meta.url.endsWith('.ts')
 ? resolve(process.env.MAC_BUTLER_ROOT??process.cwd(),'dist/server/document-workers')
 : fileURLToPath(new URL('../document-workers/',import.meta.url));
const digest=(bytes:Buffer|string)=>createHash('sha256').update(bytes).digest('hex');
const sha256=/^[a-f0-9]{64}$/;
type Engine={target:string;sha256:string;files?:Record<string,string>;packages?:MacPackages};
const pending=new Map<string,Promise<string>>();
export const documentEnginePending=(python:string)=>pending.has(python);

function privateDirectory(path:string){
 const stat=lstatSync(path);
 return stat.isDirectory()&&stat.uid===process.getuid?.()&&(stat.mode&0o022)===0;
}

// Include every import in the checksum. Never execute the interpreter to check a cache.
function intact(root:string,engine:Pick<Engine,'sha256'|'files'>){
 const entries:[string,string][]=[];
 function visit(folder:string):boolean{
  const path=join(root,folder);
  if(!privateDirectory(path))return false;
  for(const entry of readdirSync(path,{withFileTypes:true})){
   const name=folder?folder+'/'+entry.name:entry.name;
   if(entry.isDirectory()){
    if(!visit(name))return false;
    continue;
   }
   if(!entry.isFile())return false;
   const file=join(root,name),stat=lstatSync(file);
   if(!stat.isFile()||stat.nlink!==1||stat.uid!==process.getuid?.()||(stat.mode&0o022)
    ||(name.startsWith('bin/')&&!(stat.mode&0o100)))return false;
   const hash=digest(readFileSync(file));
   if(engine.files&&engine.files[name]!==hash)return false;
   entries.push([name,hash]);
  }
  return true;
 }
 try{
  if(!visit(''))return false;
  if(engine.files)return entries.length===Object.keys(engine.files).length;
  // The small macOS recipe pins the sorted output inventory as well as each download.
  entries.sort(([a],[b])=>a<b?-1:a>b?1:0);
  return digest(JSON.stringify(entries))===engine.sha256;
 }catch{return false;}
}

function unpack(archive:string,stage:string,engine:Engine){
 if(digest(readFileSync(archive))!==engine.sha256)throw Error('Document engine archive checksum mismatch');
 const names=Object.keys(engine.files!);
 // GNU tar may otherwise create group-writable parent directories with umask 002.
 for(const dir of new Set(names.map(name=>dirname(name))))mkdirSync(join(stage,dir),{recursive:true,mode:0o700});
 execFileSync('/usr/bin/tar',['-xf',archive,'-C',stage,'--',...names],{
  timeout:30000,env:{PATH:'/usr/bin:/bin',COPYFILE_DISABLE:'1'},stdio:'pipe'
 });
}

// Resolve the fixed path before worker construction. An upgrade must not wait for
// the network to bring up unrelated host services, or trigger a desktop rollback.
export function planDocumentEngine(dataDir:string,assets=workers,fetchRuntime=prepareMacPackages){
 const meta=join(assets,'engine.json'),archive=join(assets,'engine.tar.xz');
 const metadata=lstatSync(meta,{throwIfNoEntry:false}),payload=lstatSync(archive,{throwIfNoEntry:false});
 if(!metadata&&!payload)return undefined;
 if(!metadata?.isFile())throw Error('Incomplete document engine package');
 const engine:Engine=JSON.parse(readFileSync(meta,'utf8'));
 const {target,sha256:version,files,packages}=engine;
 if(target!==process.platform+'-'+process.arch||typeof version!=='string'||!sha256.test(version))
  throw Error('Invalid document engine manifest');
 if(packages){
  if(payload||files)throw Error('Ambiguous document engine package');
 }else{
  if(!payload?.isFile())throw Error('Incomplete document engine package');
  if(!files?.['bin/python']||Object.entries(files).some(([name,hash])=>typeof hash!=='string'||!sha256.test(hash)
    ||name.startsWith('-')||name.includes('\0')||name.split('/').some(part=>!part||part==='.'||part==='..'||part.includes('\\'))))
   throw Error('Invalid document engine inventory');
 }
 const plan=planManagedDocumentEngine(dataDir,version,async (stage,signal)=>{
  if(packages)await fetchRuntime(packages,assets,stage,signal);
  else unpack(archive,stage,engine);
 },files);
 return {...plan,download:!!packages};
}

// An offline package and a downloaded runtime use the same private staging
// directory. Publish a tree only after all files match the trusted inventory.
export function planManagedDocumentEngine(dataDir:string,version:string,
 prepare:(stage:string,signal?:AbortSignal)=>Promise<void>,files?:Record<string,string>){
 if(!sha256.test(version))throw Error('Invalid document engine version');
 const engine={sha256:version,files};
 const base=resolve(dataDir,'document-engines');
 mkdirSync(base,{recursive:true,mode:0o700});
 if(!privateDirectory(base))throw Error('Unsafe document engine directory');
 const root=join(base,version),python=join(root,'bin/python');
 async function restore(signal?:AbortSignal){
  if(intact(root,engine))return python;
  const work=mkdtempSync(join(base,'.install-')),stage=join(work,'new');
  try{
   // Move invalid executables out of the lookup path before any async work.
   if(lstatSync(root,{throwIfNoEntry:false}))renameSync(root,join(work,'invalid'));
   mkdirSync(stage,{mode:0o700});
   await prepare(stage,signal);
   signal?.throwIfAborted();
   if(!intact(stage,engine))throw Error('Document engine installation failed verification');
   try{renameSync(stage,root);}catch(error){if(!intact(root,engine))throw error;}
   return python;
  }finally{rmSync(work,{recursive:true,force:true});}
 }
 function install(signal?:AbortSignal){
  const active=pending.get(python);
  if(active)return active;
  const result=restore(signal).finally(()=>pending.delete(python));
  pending.set(python,result);
  return result;
 }
 return {python,install};
}

export async function installDocumentEngine(dataDir:string,assets=workers){
 return planDocumentEngine(dataDir,assets)?.install();
}

export async function prepareDocumentEnvironment(dataDir:string,assets=workers,env:NodeJS.ProcessEnv=process.env){
 const python=await installDocumentEngine(dataDir,assets);
 if(python)return python;
 if(process.platform==='linux'||(process.platform==='darwin'&&env.MAC_BUTLER_RELEASE_CHANNEL==='development'))
  throw Error('缺少文档组件安装信息，请重新构建或安装完整更新。Missing bundled document setup. Rebuild or install the complete update.');
 return env.UW_PDF_PYTHON;
}
