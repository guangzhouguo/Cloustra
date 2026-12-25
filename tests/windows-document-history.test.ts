import {afterEach,beforeEach,describe,expect,it} from 'vitest';
import {spawn} from 'node:child_process';
import {chmod,mkdir,mkdtemp,readFile,readdir,rename,rm,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,toNamespacedPath} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {atomicHistoryJson,historyJson} from '../src/server/uw/document-history';
import {secureDirectory} from '../src/shared/private-files.mjs';
import {fixturePython} from './helpers/python';

describe.runIf(process.platform==='win32')('Windows history index replacement',()=>{
 let home:string,folder:string,path:string;const releases:Array<()=>Promise<void>>=[];
 beforeEach(async()=>{
  home=await mkdtemp(join(tmpdir(),'history-rename-'));secureDirectory(home);
  folder=join(home,'office-documents','.history','11111111-1111-4111-8111-111111111111','a'.repeat(64),'long-path-'.repeat(8));await mkdir(folder,{recursive:true});
  path=join(folder,'index.json');expect(path.length).toBeGreaterThan(260);await atomicHistoryJson(path,{revision:1});
 });
 afterEach(async()=>{for(const release of releases.splice(0))await release();await chmod(path,0o600);await rm(home,{recursive:true,force:true,maxRetries:3});});
 async function holdWithoutDeleteSharing(){
  // A real Win32 reader that allows reading/writing but not deletion, like a
  // short-lived indexer/scanner handle. Node's normal readers share deletion.
  const script='import ctypes,sys\nfrom ctypes import wintypes\nk=ctypes.WinDLL("kernel32",use_last_error=True)\nk.CreateFileW.argtypes=[wintypes.LPCWSTR,wintypes.DWORD,wintypes.DWORD,ctypes.c_void_p,wintypes.DWORD,wintypes.DWORD,wintypes.HANDLE]\nk.CreateFileW.restype=wintypes.HANDLE\nk.CloseHandle.argtypes=[wintypes.HANDLE]\nh=k.CreateFileW(sys.argv[1],0x80000000,3,None,3,128,None)\nif h==ctypes.c_void_p(-1).value: raise ctypes.WinError(ctypes.get_last_error())\nprint("ready",flush=True)\ntry: sys.stdin.read(1)\nfinally: k.CloseHandle(h)';
  const child=spawn(fixturePython,['-u','-c',script,toNamespacedPath(path)],{windowsHide:true,stdio:['pipe','pipe','pipe']});
  let error='';child.stderr.on('data',chunk=>{error+=chunk;});const closed=new Promise<void>(done=>child.once('close',()=>done()));
  let released=false;const release=async()=>{if(!released){released=true;child.stdin.end('x');}await closed;};releases.push(release);
  await new Promise<void>((accept,reject)=>{const timer=setTimeout(()=>{child.kill();reject(Error('Lock helper timed out'));},10000);child.once('error',reject);child.once('close',code=>{clearTimeout(timer);reject(Error(`Lock helper exited ${code}: ${error}`));});child.stdout.once('data',chunk=>{clearTimeout(timer);String(chunk).trim()==='ready'?accept():reject(Error('Unexpected lock helper output'));});});
  return release;
 }
 it('replaces long indexes repeatedly while normal history readers are active',async()=>{
  for(let revision=2;revision<=15;revision++){
   await Promise.all([atomicHistoryJson(path,{revision}),...Array.from({length:5},()=>historyJson<{revision:number}>(path).then(value=>expect([revision-1,revision]).toContain(value.revision)))]);
  }
  expect(await historyJson(path)).toEqual({revision:15});
 });
 it('retains the old index until a real temporary Windows read handle releases it',async()=>{
  const release=await holdWithoutDeleteSharing(),probe=join(folder,'probe.tmp');await writeFile(probe,'probe');
  await expect(rename(probe,path)).rejects.toMatchObject({code:'EPERM'});await rm(probe);
  const replacement=atomicHistoryJson(path,{revision:2}).then(()=>({ok:true as const}),error=>({ok:false as const,error}));
  await delay(180);expect(await historyJson(path)).toEqual({revision:1});await release();
  expect(await replacement).toEqual({ok:true});expect(await historyJson(path)).toEqual({revision:2});
  expect((await readdir(folder)).filter(name=>name.endsWith('.tmp'))).toEqual([]);
 });
 it('fails a persistent Windows sharing denial without deleting the index or leaving a partial file',async()=>{
  await holdWithoutDeleteSharing();const started=Date.now();
  await expect(atomicHistoryJson(path,{revision:2})).rejects.toMatchObject({code:'EPERM'});
  expect(Date.now()-started).toBeLessThan(5000);expect(await readFile(path,'utf8')).toBe('{"revision":1}');
  expect((await readdir(folder)).filter(name=>name.endsWith('.tmp'))).toEqual([]);
 });
 it('does not clear a read-only target attribute to force replacement',async()=>{
  await chmod(path,0o400);await expect(atomicHistoryJson(path,{revision:2})).rejects.toMatchObject({code:'EPERM'});
  expect((await stat(path)).mode&0o222).toBe(0);expect(await historyJson(path)).toEqual({revision:1});
 });
});
