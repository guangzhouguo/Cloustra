#!/usr/bin/env node
import {privatePath,primePrivatePaths,secureDirectory,windowsScript} from '../src/shared/private-files.mjs';
import {execFile} from 'node:child_process';
import {constants,realpathSync} from 'node:fs';
import {lstat,mkdir,open,readFile,readdir,rename} from 'node:fs/promises';
import {homedir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash,randomUUID} from 'node:crypto';
import {promisify} from 'node:util';
import {discoverCodex} from './codex-discovery.mjs';
import {macCodexTransport} from './codex-connection-paths.mjs';
const run=promisify(execFile);
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const codexRecords=['codex-bridge.json','codex-bridge.legacy-20261014.json','codex-shared-plan.json','codex-activation-progress.json','codex-connection.json'];
const cloudRecords=['computer-enrollment.json','computer-enrollment-pending.json','computer-tunnel.json','computer-known-hosts','cloud-inbox.json','cloud-inbox-login.json','public-entry.json','public-access.json','mobile-access.json'];
async function readPrivate(path){
 let file;
 try{file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);const s=await file.stat();if(!s.isFile()||s.size>65536||!privatePath(path,s))throw Error('连接配置权限不正确');return JSON.parse(await file.readFile('utf8'));}
 catch(e){if(e.code==='ENOENT')return null;throw e;}finally{await file?.close();}
}
async function writePrivate(path,value){const tmp=path+'.'+randomUUID()+'.tmp';const f=await open(tmp,'wx',0o600);try{await f.writeFile(JSON.stringify(value,null,2));await f.sync();}finally{await f.close();}await rename(tmp,path);}
async function machineIdentity(platform){
 try{
  if(platform==='darwin')return (await run('/usr/sbin/ioreg',['-rd1','-c','IOPlatformExpertDevice'],{windowsHide:true,timeout:3000,maxBuffer:65536})).stdout.match(/"IOPlatformUUID"\s*=\s*"([^"]+)"/)?.[1]||null;
  if(platform==='linux')return (await readFile('/etc/machine-id','utf8')).trim();
  if(platform==='win32')return windowsScript('(Get-CimInstance Win32_ComputerSystemProduct).UUID');
 }catch{}
 return null;
}
/** Quarantine only host-bound connection state. Never touch account credentials, conversations or cloud grants adopted on this host. */
export async function prepareHost(input={}){
 const o={root,home:homedir(),platform:process.platform,dataDir:resolve(process.env.MAC_BUTLER_DATA_DIR||join(root,'.local')),env:process.env,discover:discoverCodex,...input};
 secureDirectory(o.dataDir);
 const dir=await lstat(o.dataDir);if(!dir.isDirectory()||dir.isSymbolicLink()||!privatePath(o.dataDir,dir))throw Error('本机数据目录必须仅当前用户可访问');
 const python=o.env.UW_PDF_PYTHON||(o.platform==='win32'?join(o.root,'.local/windows-python/python.exe'):join(o.dataDir,'pdf-editor-venv/bin/python'));
 const probe=async code=>{try{await run(python,['-c',code],{windowsHide:true,timeout:3000,maxBuffer:2048,env:{...o.env,PYTHONNOUSERSITE:'1'}});return true;}catch{return false;}};
 // Host discovery and its heartbeat never probe native extensions. Desktop
 // startup and recheck use the managed runtime. Keep the standalone CLI probe.
 const deferred=!o.checkDocuments;
 const probing=deferred?null:Promise.all([probe('import pymupdf; d=pymupdf.open(); d.new_page(); assert d.tobytes().startswith(b"%PDF")'),probe('from PIL import Image; assert Image.new("RGBA",(1,1)).size==(1,1)')]);
 if(process.platform==='win32')primePrivatePaths(['host-identity.json','codex-bridge.json','codex-shared-plan.json','host-setup.json'].map(name=>join(o.dataDir,name)));
 const hardware=o.machineId??await machineIdentity(o.platform);
 const fingerprint=hardware?createHash('sha256').update(JSON.stringify([o.platform,o.home,process.getuid?.()??process.env.USERNAME,hardware])).digest('hex'):null;
 const old=await readPrivate(join(o.dataDir,'host-identity.json'));
 const changed=!!old&&((!!old.home&&(old.home!==o.home||old.platform!==o.platform))||(!!fingerprint&&!!old.fingerprint&&old.fingerprint!==fingerprint));
 const expectedHome=resolve(o.env.CODEX_HOME||join(o.home,'.codex'));
 const bridge=await readPrivate(join(o.dataDir,'codex-bridge.json'));
 const plan=await readPrivate(join(o.dataDir,'codex-shared-plan.json'));
 const foreign=[bridge,plan].some(v=>typeof v?.codexHome==='string'&&resolve(v.codexHome)!==expectedHome);
 let archived=0;
 if(changed||foreign){
  const names=changed?[...codexRecords,...cloudRecords,...(await readdir(o.dataDir)).filter(n=>/^computer-key-[a-f0-9-]{36}(?:\.pub)?$/i.test(n))]:codexRecords;
  const archive=join(o.dataDir,'retired-connections',randomUUID());
  await mkdir(archive,{recursive:true,mode:0o700});
  for(const name of names){
   const path=join(o.dataDir,name);
   try{const stat=await lstat(path);if(!stat.isFile()||stat.isSymbolicLink())throw Error('连接记录类型不正确');await rename(path,join(archive,name));archived++;}
   catch(e){if(e.code!=='ENOENT')throw e;}
  }
 }
 const identity={version:2,home:o.home,platform:o.platform,fingerprint:fingerprint??old?.fingerprint??null};
 if(JSON.stringify(old)!==JSON.stringify(identity))await writePrivate(join(o.dataDir,'host-identity.json'),identity);
 // A signed server update may run under an older source launcher. Resolve
 // the same choice here when the outer launcher did not supply it.
 const macTransport=o.platform==='darwin'?macCodexTransport(o.env):undefined;
 const installation=o.discover({home:o.home,env:o.env,dataDir:o.dataDir});
 let automatic={state:'not-installed',message:'未发现本机 Codex。'};
 if(o.platform==='linux'||o.platform==='win32')automatic={state:'manual',message:'启动已登录的 Codex 共享守护进程后，云舱会自动连接。'};
 else if(macTransport==='daemon'){
  if(installation.executable)automatic={state:'manual',message:'云舱直连本机 Codex 守护进程。请从云舱打开 ChatGPT 以共享原生会话。'};
 }
 else if(installation.executable||installation.desktop)automatic={state:'partial',message:'已发现 Codex，但缺少桌面程序或可用内核，暂不能共享桌面会话。'};
 const prior=await readPrivate(join(o.dataDir,'host-setup.json'));
 const [documents,layeredImages]=probing?await probing:[false,false];
 const dependencies=deferred?{documents:false,layeredImages:false,deferred:true}:{documents,layeredImages};
 const result={version:1,...(macTransport?{macTransport}:{}),observedAt:new Date().toISOString(),archived:archived+(prior?.archived??0),installation,automatic,dependencies};
 // The live report carries the fresh timestamp. Persist a snapshot only
 // when its contents change, or when the user explicitly runs diagnostics.
 if(!deferred||JSON.stringify({...prior,observedAt:result.observedAt})!==JSON.stringify(result)){
  await writePrivate(join(o.dataDir,'host-setup.json'),result);
 }
 return result;
}
if(process.argv[1]&&realpathSync(process.argv[1])===fileURLToPath(import.meta.url))prepareHost({checkDocuments:process.argv.includes('--check-documents')}).then(r=>console.log(JSON.stringify(r))).catch(()=>{console.error('本机功能准备未完成，请检查本机连接配置和目录权限。');process.exitCode=1;});
