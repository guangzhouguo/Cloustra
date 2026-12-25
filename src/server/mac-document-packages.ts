import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {lstat, mkdir, mkdtemp, readFile, rename, rm} from 'node:fs/promises';
import {homedir} from 'node:os';
import {basename, dirname, join} from 'node:path';
import {promisify} from 'node:util';

const run=promisify(execFile);
export interface MacPackages {archive:string;sha256:string;wheels:Record<string,string>}

async function acquire(cache:string,url:string,sha256:string,signal?:AbortSignal){
 const target=join(cache,basename(url));
 const valid=async(file:string)=>{
  try{
   const stat=await lstat(file);
   return stat.isFile()&&stat.size<100*1024*1024&&createHash('sha256').update(await readFile(file)).digest('hex')===sha256;
  }catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return false;throw error;}
 };
 if(await valid(target))return target;
 const work=await mkdtemp(join(cache,'.download-')),part=join(work,'payload');
 try{
  await run('/usr/bin/curl',['-q','--fail','--silent','--show-error','--location','--proto','=https','--proto-redir','=https',
   '--connect-timeout','15','--max-time','150','--max-filesize','104857600','--output',part,url],{signal,timeout:155000});
  if(!await valid(part))throw Error('Invalid document package checksum');
  await rename(part,target);
  return target;
 }finally{await rm(work,{recursive:true,force:true});}
}

// Only signed, version-pinned input is accepted. No pip, system Python or shell profiles.
export async function prepareMacPackages(spec:MacPackages,assets:string,stage:string,signal?:AbortSignal){
 const cache=join(homedir(),'.cache/mac-butler-build/python');
 const wheels=Object.entries(spec.wheels);
 if(!/^cpython-[\w.+-]+\.tar\.gz$/.test(spec.archive)||wheels.length!==2||
   wheels.some(([url])=>!/^https:\/\/files\.pythonhosted\.org\/packages\/[a-f0-9/]+\/[\w.+-]+\.whl$/.test(url))||
   ![spec.sha256,...Object.values(spec.wheels)].every(hash=>/^[a-f0-9]{64}$/.test(hash)))
  throw Error('Invalid document package source');
 await mkdir(cache,{recursive:true,mode:0o700});
 const stat=await lstat(cache);
 if(!stat.isDirectory()||stat.uid!==process.getuid?.()||(stat.mode&0o022))throw Error('Unsafe document download cache');
 const archive=await acquire(cache,'https://github.com/astral-sh/python-build-standalone/releases/download/20261013/'+spec.archive,spec.sha256,signal);
 const libraries=[];
 for(const [url,hash] of wheels)libraries.push(await acquire(cache,url,hash,signal));
 const work=dirname(stage),env={PATH:'/usr/bin:/bin',COPYFILE_DISABLE:'1',LANG:'en_US.UTF-8'};
 await run('/usr/bin/tar',['-xzf',archive,'-C',work],{env,signal,timeout:30000});
 await run(join(work,'python/bin/python3.12'),['-I','-B',join(assets,'prepare-engine.py'),stage,'install',...libraries],{env,signal,timeout:60000});
}
