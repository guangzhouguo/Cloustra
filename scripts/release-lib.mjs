import {execFileSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {constants,openSync,closeSync,existsSync,fstatSync,lstatSync,realpathSync,readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {basename,dirname,isAbsolute,join,resolve} from 'node:path';
import {homedir} from 'node:os';
import {z} from 'zod';
import {macCodexTransport,bridgeDirectory} from './codex-connection-paths.mjs';

// POSIX launchers can run from a standalone update checkout without the Windows helpers.
export const privateRuntimePath=process.platform==='win32'
 ?(await import('../src/shared/private-files.mjs')).privatePath
 :(_path,info)=>!info.isSymbolicLink()&&!(info.mode&0o077)&&info.uid===process.getuid();

export const releaseSchema=z.object({
 format:z.literal(1),application:z.literal('mac-butler'),version:z.string().min(1).max(80),
 buildId:z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/),builtAt:z.string().datetime(),
 revision:z.string().regex(/^[a-f0-9]{40}$/).nullable(),apiVersion:z.literal(1),
 channel:z.enum(['stable','development']),tag:z.string().regex(/^v\d+\.\d+\.\d+$/).nullable(),
}).strict().refine(value=>value.channel==='stable' ? value.tag===`v${value.version}`&&value.revision!==null : value.tag===null);

export function createRelease(root,channel='development',tag=null) {
 if(!['stable','development'].includes(channel))throw Error('Unknown release channel');
 const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 const version=JSON.parse(readFileSync(join(root,'package.json'),'utf8')).version;
 let revision=null;try{revision=git('rev-parse','HEAD');}catch{}
 if(channel==='stable'){
  if(!/^v\d+\.\d+\.\d+$/.test(tag??'')||tag!==`v${version}`)throw Error('Stable tag 必须与 package.json 版本一致，例如 v1.2.3');
  if(!revision||git('rev-parse',`refs/tags/${tag}^{commit}`)!==revision)throw Error('Stable tag must point to HEAD');
  if(git('status','--porcelain','--untracked-files=normal'))throw Error('Stable build requires a clean 干净工作目录');
  try{git('merge-base','--is-ancestor',revision,'refs/remotes/origin/main');}catch{throw Error('Stable commit must belong to origin/main; fetch origin first');}
 }
 const builtAt=new Date().toISOString();
 return releaseSchema.parse({format:1,application:'mac-butler',version,buildId:`${channel}-${builtAt.replace(/\D/g,'')}-${randomUUID().slice(0,8)}`,builtAt,revision,apiVersion:1,channel,tag:channel==='stable'?tag:null});
}
export function legacyBuildInfo(release){const {channel,tag,...build}=release;return build;}
export function readRelease(directory){return releaseSchema.parse(JSON.parse(readFileSync(join(directory,'release-info.json'),'utf8')));}
export function assertDevelopmentWorkspace(root) {
 let release;try{release=readRelease(join(root,'dist/server'));}catch(error){if(error.code!=='ENOENT')throw error;}
 if(release?.channel==='stable')throw Error('请在独立开发 checkout 构建，不能覆盖稳定版 dist');
 let pid;try{pid=Number(readFileSync(join(root,'.local/server.pid'),'utf8').trim());}catch(error){if(error.code!=='ENOENT')throw error;}
 if(Number.isInteger(pid)&&pid>1){
  let alive=true;try{process.kill(pid,0);}catch(error){if(error.code==='ESRCH')alive=false;else throw error;}
  if(alive)throw Error('此目录有正在运行的安装版，请使用独立开发 checkout');
 }
}
function rejectSymlink(path){try{if(lstatSync(path).isSymbolicLink())throw Error(`Developer data cannot use a symbolic 符号链接: ${path}`);}catch(error){if(error.code!=='ENOENT')throw error;}}
// A per-workspace, owner-only opt-in; inherited production environment is never enough.
function developmentPublicEnabled(dataDir){
 const readPrivate=name=>{
  let fd;
  try{
   fd=openSync(join(dataDir,name),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
   const dir=lstatSync(dataDir),file=fstatSync(fd);
   if(!dir.isDirectory()||!privateRuntimePath(dataDir,dir)||!file.isFile()||file.nlink!==1||file.size>4096||!privateRuntimePath(join(dataDir,name),file))throw Error('开发版公网配置权限不正确');
   return JSON.parse(readFileSync(fd,'utf8'));
  }finally{if(fd!==undefined)closeSync(fd);}
 };
 let opt;
 try{opt=readPrivate('development-public.json');}catch(error){if(error.code==='ENOENT')return false;throw error;}
 const parsed=z.object({origin:z.string().url()}).strict().parse(opt),url=new URL(parsed.origin);
 if(url.protocol!=='https:'||url.origin!==parsed.origin||url.username||url.password)throw Error('开发版公网启用地址必须是 HTTPS origin');
 const saved=readPrivate('public-entry.json');
 if(saved.origin!==parsed.origin||saved.port!==4318)throw Error('开发版公网启用地址与本机登记不一致，或中继端口不是 4318');
 return true;
}
// Resolve existing ancestors too: a non-existent leaf under a symlinked parent
// must not disguise the stable data directory or the immutable application.
function canonicalDestination(path){
 let current=resolve(path);const missing=[];
 for(;;){try{return resolve(realpathSync(current),...missing.reverse()).replaceAll('\\','/');}catch(error){if(error.code!=='ENOENT')throw error;const parent=dirname(current);if(parent===current)throw error;missing.push(basename(current));current=parent;}}
}
function remotePreviewConfig(dataDir,localPort){
 let fd;
 try{fd=openSync(join(dataDir,'remote-preview.json'),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);}
 catch(error){if(error.code==='ENOENT')return null;throw error;}
 try{
  const directory=lstatSync(dataDir),stat=fstatSync(fd);
  if(!directory.isDirectory()||!privateRuntimePath(dataDir,directory)||!stat.isFile()||stat.nlink!==1||stat.size>4096||!privateRuntimePath(join(dataDir,'remote-preview.json'),stat))throw Error('开发预览连接配置必须由当前用户私有保存');
  const config=z.object({enabled:z.literal(true),publicPort:z.number().int().min(1024).max(65535),previewOrigin:z.string().max(300).refine(value=>{try{return value.startsWith('https://')&&new URL(value).origin===value;}catch{return false;}})}).strict().parse(JSON.parse(readFileSync(fd,'utf8')));
  if([4317,4318,localPort].includes(config.publicPort))throw Error('开发预览必须使用独立于本机管理与稳定版的端口');
  return config;
 }finally{closeSync(fd);}
}
// The control plane must survive a desktop proxy being stopped. Scope this to
// the launched host (and its children), keeping external/model proxy settings.
function controlPlaneNoProxy(env,dataDir){
 const entries=new Set([...(env.NO_PROXY??'').split(','),...(env.no_proxy??'').split(','),'localhost','127.0.0.1','::1','[::1]'].map(value=>value.trim()).filter(Boolean));
 let fd;
 try{
  fd=openSync(join(dataDir,'cloud-inbox.json'),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  const stat=fstatSync(fd);
  if(stat.isFile()&&stat.nlink===1&&stat.size<=4096&&!(stat.mode&0o077)&&(!process.getuid||stat.uid===process.getuid())){
   const {origin}=JSON.parse(readFileSync(fd,'utf8')),url=new URL(origin);
   if(url.protocol==='https:'&&url.origin===origin&&!url.username&&!url.password&&!/[*,\s%]/.test(url.hostname))entries.add(url.hostname);
  }
 }catch{/* Missing/invalid connection config is handled by the connector. */}
 finally{if(fd!==undefined)closeSync(fd);}
 return [...entries].join(',');
}
export function runtimeEnvironment(root,release,env=process.env,{platform=process.platform,desktop=false}={}){
 const next={...env,MAC_BUTLER_ROOT:resolve(root),MAC_BUTLER_RELEASE_CHANNEL:release.channel};
 const installed=readInstallation(root,release);
 if(platform==='win32'){
  next.BUTLER_PDF_RENDERER=env.BUTLER_PDF_RENDERER??'python';
  if(installed&&existsSync(join(root,'runtime/git/cmd/git.exe')))next.MAC_BUTLER_GIT_BINARY=join(root,'runtime/git/cmd/git.exe');
 }
 delete next.MAC_BUTLER_CODEX_BRIDGE_DIR;
 delete next.MAC_BUTLER_CODEX_LEGACY_BRIDGE_DIR;
 delete next.MAC_BUTLER_DEVELOPMENT_PREVIEW_ORIGIN;
 if(release.channel==='development'){
  if(!installed){rejectSymlink(join(root,'.local'));rejectSymlink(join(root,'.local/development'));}
  const port=Number(env.BUTLER_DEV_PORT??4327);
  if(!Number.isInteger(port)||port<1024||port>65535||[4317,4318].includes(port))throw Error('BUTLER_DEV_PORT must be 1024–65535, excluding stable ports 4317/4318');
  const userHome=env.HOME||homedir();
  if(!isAbsolute(userHome))throw Error('User home must be an absolute path');
  const windowsHome=env.LOCALAPPDATA||join(userHome,'AppData/Local');
  const stableData=platform==='win32'?join(windowsHome,'Cloustra'):platform==='darwin'?join(userHome,'Library/Application Support/Mac Butler'):join(env.XDG_DATA_HOME||join(userHome,'.local/share'),'mac-butler');
  const installedData=platform==='win32'?join(windowsHome,'Cloustra Development'):platform==='darwin'?join(userHome,'Library/Application Support/Mac Butler Dev'):join(env.XDG_DATA_HOME||join(userHome,'.local/share'),'mac-butler-development');
  // A trusted local manager can keep data stable across immutable application
  // snapshots. Ordinary source launches retain the established checkout default.
  const managed=env.MAC_BUTLER_MANAGED_HOST==='1';
  if(managed&&!env.BUTLER_DEV_DATA_DIR)throw Error('Managed development host requires an explicit data directory');
  const dataDir=installed||managed?(env.BUTLER_DEV_DATA_DIR||installedData):resolve(root,'.local/development');
  if(!isAbsolute(dataDir)||/[\r\n\0]/.test(dataDir)||resolve(dataDir)===resolve(stableData)||installed&&(resolve(dataDir)===resolve(root)||resolve(dataDir).startsWith(resolve(root)+'/')))throw Error('Development installation requires its own external data directory');
  rejectSymlink(dataDir);
  if(installed||managed){
   const actual=canonicalDestination(dataDir),payload=canonicalDestination(root);
   if(actual===canonicalDestination(stableData)||actual===payload||actual.startsWith(payload+'/'))throw Error('Development installation requires its own external data directory');
  }
  next.MAC_BUTLER_PORT=String(port);next.MAC_BUTLER_DATA_DIR=resolve(dataDir);
  next.BUTLER_PUBLIC_ORIGIN='';
  delete next.BUTLER_PUBLIC_PORT;
  const remote=remotePreviewConfig(next.MAC_BUTLER_DATA_DIR,port);
  const publicEnabled=developmentPublicEnabled(next.MAC_BUTLER_DATA_DIR);
  if(remote&&publicEnabled)throw Error('同一开发实例不能同时启用独立预览与原电脑公网连接');
  if(publicEnabled)delete next.BUTLER_PUBLIC_ORIGIN;
  if(remote){
   delete next.BUTLER_PUBLIC_ORIGIN;
   next.BUTLER_PUBLIC_PORT=String(remote.publicPort);
   next.MAC_BUTLER_DEVELOPMENT_PREVIEW_ORIGIN=remote.previewOrigin;
  }
  next.UW_PDF_PYTHON=env.UW_PDF_PYTHON??(platform==='win32'?join(root,installed?'runtime/python/python.exe':'.local/windows-python/python.exe'):resolve(installed?next.MAC_BUTLER_DATA_DIR:join(root,'.local'),'pdf-editor-venv/bin/python'));
 }
 if(platform==='darwin'){
  next.MAC_BUTLER_CODEX_TRANSPORT=macCodexTransport(next);
  if(bridgeDirectory(env.CODEX_CLI_PATH))delete next.CODEX_CLI_PATH;
 }
 if(installed){
  const userHome=env.HOME||homedir();
  if(!isAbsolute(userHome))throw Error('User home must be an absolute path');
  const fallback=platform==='win32'?join(env.LOCALAPPDATA||join(userHome,'AppData/Local'),'Cloustra'):platform==='darwin'?join(userHome,'Library/Application Support/Mac Butler'):join(env.XDG_DATA_HOME||join(userHome,'.local/share'),'mac-butler');
  const macDesktop=platform==='darwin'&&release.channel==='stable'&&desktop;
  // A desktop opened by another Cloustra host inherits that host's resolved
  // data path. A separately specified user directory still takes precedence.
  const inheritedDev=macDesktop&&env.MAC_BUTLER_RELEASE_CHANNEL==='development'&&env.MAC_BUTLER_ROOT&&
   [join(env.MAC_BUTLER_ROOT,'.local/development'),join(userHome,'Library/Application Support/Mac Butler Dev'),env.BUTLER_DEV_DATA_DIR].includes(env.MAC_BUTLER_DATA_DIR);
  const dataDir=inheritedDev?fallback:next.MAC_BUTLER_DATA_DIR||fallback;
  if(!isAbsolute(dataDir)||/[\r\n\0]/.test(dataDir))throw Error('Installed application requires an absolute external data directory');
  rejectSymlink(dataDir);
  const payload=canonicalDestination(root),actual=canonicalDestination(dataDir);
  const envelope=payload.endsWith('.app/Contents/Resources/app')?dirname(dirname(dirname(payload))):payload;
  if(actual===envelope||actual.startsWith(envelope+'/'))throw Error('Installed application requires an external data directory outside the application bundle');
  next.MAC_BUTLER_DATA_DIR=resolve(dataDir);
  if(macDesktop){
   // Retain the Swift installer's external state (including a custom location).
   // Only Electron sees the original caller's development settings. Older
   // Sparkle recovery scripts set both sets of variables to the same value.
   const support=join(userHome,'Library/Application Support');
   const reserved=['Mac Butler Dev','Butler Browser Dev','Cloustra'].map(name=>join(support,name));
   if(env.BUTLER_DEV_DATA_DIR)reserved.push(env.BUTLER_DEV_DATA_DIR);
   const path=actual.toLowerCase();
   if(path==='/'||envelope.toLowerCase().startsWith(path+'/')||/\/\.local\/development(?:\/|$)/.test(path)||reserved.some(name=>{
    const other=canonicalDestination(name).toLowerCase();
    return path===other||path.startsWith(other+'/')||other.startsWith(path+'/');
   }))throw Error('正式版需要独立的主机数据目录。 The Mac release requires its own host data directory.');
   next.MAC_BUTLER_PORT='4317';
   delete next.BUTLER_DEV_PORT;delete next.BUTLER_DEV_DATA_DIR;delete next.MAC_BUTLER_MANAGED_HOST;
  }
  if(platform==='win32'&&release.channel==='stable'){
   const developmentData=join(env.LOCALAPPDATA||join(userHome,'AppData/Local'),'Cloustra Development');
   if(actual.toLowerCase()===canonicalDestination(developmentData).toLowerCase()||env.BUTLER_DEV_DATA_DIR&&actual.toLowerCase()===canonicalDestination(env.BUTLER_DEV_DATA_DIR).toLowerCase())throw Error('Windows 稳定版需要独立的数据目录。');
   if(Number(next.MAC_BUTLER_PORT??4317)===Number(env.BUTLER_DEV_PORT??4327))throw Error('Windows 稳定版需要独立的本机端口。');
   next.UW_PDF_PYTHON=join(root,'runtime/python/python.exe');
  }
  const manifest=join(root,'runtime/documents.json');
  let metadata;try{metadata=lstatSync(manifest);}catch(error){if(error.code!=='ENOENT')throw error;}
  if(metadata){
   try{
    if(!metadata.isFile()||metadata.isSymbolicLink()||metadata.size>16384||JSON.parse(readFileSync(manifest,'utf8')).format!==1)throw Error('Invalid manifest');
    const canonical=realpathSync(root);
    const optionalOffice=JSON.parse(readFileSync(manifest,'utf8')).office===null;
    for(const [name,path] of Object.entries({UW_PDF_PYTHON:'runtime/python/bin/python3',BUTLER_SOFFICE_PATH:'runtime/office/LibreOffice.app/Contents/MacOS/soffice',BUTLER_NOTABILITY_CONVERTER:'runtime/notability/bin/notability-convert'})){
     if(optionalOffice&&name==='BUTLER_SOFFICE_PATH'){delete next[name];continue;}
     const file=join(root,path),actual=realpathSync(file),stat=lstatSync(actual);
     if(!actual.startsWith(canonical+'/runtime/')||!stat.isFile()||!(stat.mode&0o111))throw Error('Missing or external executable');
     next[name]=file;
    }
   }catch{throw Error('Bundled document runtime is incomplete or invalid. Reinstall the complete application.');}
   delete next.PYTHONHOME;delete next.PYTHONPATH;
   next.PYTHONNOUSERSITE='1';next.PYTHONDONTWRITEBYTECODE='1';next.BUTLER_PDF_RENDERER='python';
  }
 }
 // An update can be launched by a receiver's Codex tool. Its private thread
 // home and one-turn capability must not become the long-lived host identity.
 const agentHome=join(next.MAC_BUTLER_DATA_DIR||resolve(root,'.local'),'agent-workbench/codex-home');
 if(env.CLOUSTRA_SOURCE_AUTHORIZE_URL||env.CLOUSTRA_SOURCE_CAPABILITY||env.CODEX_HOME&&resolve(env.CODEX_HOME)===resolve(agentHome)){
  for(const key of ['CODEX_HOME','CODEX_THREAD_ID','CLOUSTRA_SOURCE_AUTHORIZE_URL','CLOUSTRA_SOURCE_CAPABILITY'])delete next[key];
 }
 next.NO_PROXY=next.no_proxy=controlPlaneNoProxy(next,next.MAC_BUTLER_DATA_DIR||resolve(root,'.local'));
 return next;
}
/** Packaging supplies this manifest; inherited environment cannot turn a source
 * checkout into an installed runtime. It binds the layout to this exact build. */
export function readInstallation(root,release){
 const file=join(root,'installation.json');
 let stat;try{stat=lstatSync(file);}catch(error){if(error.code==='ENOENT')return null;throw error;}
 if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size>4096)throw Error('Invalid installation manifest');
 const value=z.object({format:z.literal(1),application:z.literal('mac-butler'),channel:z.enum(['stable','development']),buildId:z.string().min(1).max(96)}).strict().parse(JSON.parse(readFileSync(file,'utf8')));
 if(value.channel!==release.channel||value.buildId!==release.buildId)throw Error('Installation manifest does not match this build');
 return value;
}
export function fileInventory(directory){
 const files=Object.create(null);
 function walk(path,prefix=''){
  for(const name of readdirSync(path).sort()){
   if(!prefix&&name==='release-files.json')continue;
   if(name.startsWith('.')||/[\\\0\r\n]/.test(name))throw Error('Invalid release filename');
   const file=join(path,name),stat=lstatSync(file),key=prefix+name;
   if(stat.isSymbolicLink())throw Error('Release symlink is not allowed');
   if(stat.isDirectory())walk(file,key+'/');
   else if(stat.isFile())files[key]=createHash('sha256').update(readFileSync(file)).digest('hex');
   else throw Error('Invalid release file');
  }
 }
 if(!lstatSync(directory).isDirectory()||lstatSync(directory).isSymbolicLink())throw Error('Release must be a real directory');
 walk(directory);return files;
}
export function sealDirectory(directory){writeFileSync(join(directory,'release-files.json'),JSON.stringify(fileInventory(directory),null,2)+'\n');}
export function verifyDirectory(directory){
 if(!lstatSync(join(directory,'release-files.json')).isFile())throw Error('Invalid release inventory');
 const actual=fileInventory(directory),expected=JSON.parse(readFileSync(join(directory,'release-files.json'),'utf8'));
 if(JSON.stringify(actual)!==JSON.stringify(expected))throw Error('Release integrity check failed');
 return actual;
}
// Frontend-only rollout is safe only when its build used these exact backend
// program/helper bytes. A matching API number alone is not enough evidence.
function serverProgramDigest(inventory){
 const files={...inventory};delete files['release-info.json'];
 return createHash('sha256').update(JSON.stringify(files)).digest('hex');
}
export function recordFrontendCompatibility(clientDirectory,serverDirectory){
 const client=readRelease(clientDirectory),server=readRelease(serverDirectory);
 if(JSON.stringify(client)!==JSON.stringify(server))throw Error('Compatibility receipt requires a matching completed build');
 writeFileSync(join(clientDirectory,'server-compatibility.json'),JSON.stringify({format:1,clientBuildId:client.buildId,serverProgramDigest:serverProgramDigest(fileInventory(serverDirectory))})+'\n');
}
export function assertRuntimeBuilds(root){
 const clientDirectory=join(root,'dist/client'),serverDirectory=join(root,'dist/server');
 const client=readRelease(clientDirectory),server=readRelease(serverDirectory);
 if(JSON.stringify(client)===JSON.stringify(server))return server;
 if(client.channel!=='development'||server.channel!=='development'||client.apiVersion!==server.apiVersion)throw Error('前后端构建通道或 API 不一致，请完成构建。');
 try{
  verifyDirectory(clientDirectory);const inventory=verifyDirectory(serverDirectory);
  const receipt=z.object({format:z.literal(1),clientBuildId:z.literal(client.buildId),serverProgramDigest:z.string().regex(/^[a-f0-9]{64}$/)}).strict().parse(JSON.parse(readFileSync(join(clientDirectory,'server-compatibility.json'),'utf8')));
  if(receipt.serverProgramDigest!==serverProgramDigest(inventory))throw Error('Backend changed');
 }catch{throw Error('前后端构建不一致，且无法确认后台程序相同，请完成构建。');}
 return server;
}
export function assertStableBuild(root){
 const client=readRelease(join(root,'dist/client')),server=readRelease(join(root,'dist/server'));
 if(client.channel!=='stable'||JSON.stringify(client)!==JSON.stringify(server))throw Error('Stable matching client/server build required');
 verifyDirectory(join(root,'dist/client'));verifyDirectory(join(root,'dist/server'));
 return client;
}
export function assertDevelopmentBuild(root){
 assertDevelopmentWorkspace(root);
 const client=readRelease(join(root,'dist/client')),server=readRelease(join(root,'dist/server'));
 if(client.channel!=='development'||JSON.stringify(client)!==JSON.stringify(server))throw Error('Development matching client/server build required');
 verifyDirectory(join(root,'dist/client'));verifyDirectory(join(root,'dist/server'));
 return client;
}
export function assertStablePackage(root){
 const built=assertStableBuild(root),source=createRelease(root,'stable',built.tag);
 if(source.revision!==built.revision)throw Error('Package source must match the stable build revision');
 return built;
}
