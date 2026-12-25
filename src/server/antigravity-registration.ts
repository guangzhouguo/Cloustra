import {randomUUID} from 'node:crypto';
import {accessSync,closeSync,constants,fstatSync,fsyncSync,linkSync,lstatSync,mkdirSync,openSync,readSync,realpathSync,renameSync,unlinkSync,writeFileSync,type BigIntStats} from 'node:fs';
import {homedir,tmpdir} from 'node:os';
import {isAbsolute,join,relative,sep} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import {openDesktopApp} from './desktop-apps.js';
import {agentBrowserToolNames} from './browser/human/agent-tools.js';
import {bundledGuideEntry} from './guide-runtime.js';

const picker='${workspace}';
const installedWorker=fileURLToPath(new URL('./antigravity-sidecar-worker.js',import.meta.url));
function trustedFile(file:string,mode:number){
 if(!isAbsolute(file)||!lstatSync(file).isFile())throw Error('Invalid Sidecar runtime');
 const canonical=realpathSync(file);
 if(canonical.includes('${')||/[\r\n]/.test(canonical))throw Error('Invalid Sidecar runtime');
 accessSync(canonical,mode);
 return canonical;
}

function privateDirectory(parent:string,name:string,create:boolean){
 const directory=join(parent,name);
 if(create&&!lstatSync(directory,{throwIfNoEntry:false}))mkdirSync(directory,{mode:0o700});
 const stat=lstatSync(directory);
 if(!stat.isDirectory()||realpathSync(directory)!==directory||
    (process.getuid&&(stat.uid!==process.getuid()||(stat.mode&0o022))))throw Error('Unsafe Sidecar directory');
 return directory;
}

// Prefer a single verified project directory. Never propose an entire home,
// drive, shared top-level folder, hidden tree, symlink or client-supplied path.
function roomUri(home:string,room?:string){
 if(!room||!isAbsolute(room)||/[\r\n]/.test(room))return;
 const rel=relative(home,room);
 if(isAbsolute(rel)||rel.split(sep).length<2||rel.split(sep).some(part=>part.startsWith('.')))return;
 try{
  if(realpathSync(room)!==room||!lstatSync(room).isDirectory())return;
  return pathToFileURL(room).href;
 }catch{return;}
}

const conflict=()=>Error('Conflicting Antigravity configuration');
const same=(a:BigIntStats,b:BigIntStats)=>a.ino===b.ino&&a.dev===b.dev;
function checkFile(stat:BigIntStats,expected?:BigIntStats){
 if(!stat.isFile()||stat.nlink!==1n||stat.size>64n*1024n||
    (process.getuid&&(stat.uid!==BigInt(process.getuid())||(stat.mode&0o022n)))||
    (expected&&(!same(stat,expected)||stat.size!==expected.size||
      stat.ctimeNs!==expected.ctimeNs||stat.mtimeNs!==expected.mtimeNs)))throw conflict();
}

function checkedBytes(path:string,expected:BigIntStats){
 checkFile(expected);
 const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{
  checkFile(fstatSync(fd,{bigint:true}),expected);
  const bytes=Buffer.alloc(Number(expected.size)+1);
  if(readSync(fd,bytes,0,bytes.length,0)!==bytes.length-1)throw conflict();
  checkFile(fstatSync(fd,{bigint:true}),expected);
  checkFile(lstatSync(path,{bigint:true}),expected);
  return bytes.subarray(0,-1);
 }finally{closeSync(fd);}
}

function configDirectory(home:string,subfolders:string[],create:boolean){
 const locate=(allowCreate:boolean)=>['.gemini','config',...subfolders]
  .reduce((parent,name)=>privateDirectory(parent,name,allowCreate),realpathSync(home));
 const directory=locate(create);
 const parent=lstatSync(directory,{bigint:true});
 const checkDirectory=()=>{
  if(locate(false)!==directory||!same(lstatSync(directory,{bigint:true}),parent))throw conflict();
 };
 return {directory,checkDirectory};
}

// Only these four entries from the global MCP tool list are declared for
// agents created by Cloustra's own Sidecar.
const browserGrants=['cloustra_help','cloustra_browser_clients','cloustra_browser_open','cloustra_browser_act']
 .map(tool=>'mcp(cloustra_browser/'+tool+')');
type BrowserReview={dataDir:string;worker?:string;bundle?:boolean};

// During a Mac update the server can be running under the updater's copy
// of Node. Antigravity needs a persistent command from the same installation
// as its worker. Never derive the executable from the registration on disk.
function registrationNode(script:string,entry:string){
 const suffix='/dist/server/server/'+entry;
 if(process.platform!=='darwin'||!script.endsWith(suffix))return trustedFile(process.execPath,constants.X_OK);
 const root=script.slice(0,-suffix.length);
 const runtime=join(root,'runtime');
 if(!lstatSync(runtime,{throwIfNoEntry:false}))return trustedFile(process.execPath,constants.X_OK);
 const node=join(runtime,'bin','node');
 for(const path of [root,runtime,join(runtime,'bin'),node]){
  const stat=lstatSync(path);
  if((path===node?!stat.isFile():!stat.isDirectory())||(stat.mode&0o022)||
     (stat.uid!==0&&stat.uid!==process.getuid?.()))throw conflict();
 }
 if(trustedFile(node,constants.X_OK)!==node)throw conflict();
 return node;
}

function configuration(home:string,worker:string,mode:'register'|'inspect-bundle'|'read-access'){
 const script=trustedFile(worker,constants.R_OK);
 const command=registrationNode(script,'antigravity-sidecar-worker.js');
 const manifest=(workspace:string,read=false,browser=false,runtime=command)=>JSON.stringify({
  display_name:'Cloustra',
  description:'Connect Cloustra to Antigravity sessions in the selected folder.',
  command:runtime,
  args:[script,'--workspace',workspace],
  arguments:workspace===picker?[{key:'workspace',description:'Choose a folder to use with Cloustra.',workspace_arg:{}}]:undefined,
  agent_permissions:{workspace_uris:[workspace],access_grants:read||browser?
   [...(browser?browserGrants:[]),...(read?['read_file(*)']:[])]:undefined},
 },null,2)+'\n';
 const {directory,checkDirectory}=configDirectory(home,['sidecars','cloustra'],mode==='register');
 const file=join(directory,'sidecar.json');
 const stat=lstatSync(file,{bigint:true,throwIfNoEntry:false});
 const base={directory,file,manifest,checkDirectory,command};
 if(!stat)return {...base,current:undefined};
 const bytes=checkedBytes(file,stat);
 let saved;
 try{saved=JSON.parse(bytes.toString('utf8'));}catch{throw conflict();}
 const uri=saved?.args?.[2],grants=saved?.agent_permissions?.access_grants;
 const read=Array.isArray(grants)&&grants.includes('read_file(*)');
 const browser=Array.isArray(grants)&&grants.includes(browserGrants[0]);
 // Existing complete registrations using this running host remain valid.
 // Only accept that legacy pair for inspection, never for permission changes.
 const runtime=mode==='inspect-bundle'&&browser&&saved.command!==command?trustedFile(process.execPath,constants.X_OK):command;
 if(typeof uri!=='string'||!bytes.equals(Buffer.from(manifest(uri,read,browser,runtime))))throw conflict();
 if(uri!==picker&&(!uri.startsWith('file:///')||roomUri(home,fileURLToPath(uri))!==uri))throw conflict();
 return {...base,current:{uri,read,browser,stat,bytes,runtime}};
}

function register(home:string,worker:string,proposed?:string,browser?:BrowserReview){
 if(browser?.bundle){
  const uri=configuredWorkspace(browser.dataDir,home,worker,browser.worker);
  if(uri)return {registered:true,created:false,roomFolder:uri===proposed,existingFolder:uri!==picker&&uri!==proposed};
 }
 const config=configuration(home,worker,'register');
 const {file,manifest,current,checkDirectory}=config;
 const addBrowser=browser?()=>registerAntigravityBrowser(browser.dataDir,home,browser.worker):undefined;
 if(current){
  // Only the explicit one-click action upgrades a byte-matched Cloustra
  // manifest. Preserve the workspace, read scope, activation and project rules.
  if(browser?.bundle&&!current.browser){
   publishConfig(config,manifest(current.uri,current.read,true),
    [config.command,worker,...(current.uri===picker?[]:[fileURLToPath(current.uri)])],addBrowser);
   return {registered:true,created:false,upgraded:true,roomFolder:current.uri===proposed,existingFolder:current.uri!==picker&&current.uri!==proposed};
  }
  // The older room setup action only adds the server on an existing install.
  if(addBrowser){
   addBrowser();
   checkDirectory();
   checkedBytes(file,current.stat);
  }
  return {registered:true,created:false,roomFolder:current.uri===proposed,existingFolder:current.uri!==picker&&current.uri!==proposed};
 }
 // Stage and validate the sidecar first. Only publish its permission request
 // after the named MCP server was successfully installed or verified.
 publishConfig(config,manifest(proposed??picker,false,!!browser),
  [config.command,worker,...(proposed?[fileURLToPath(proposed)]:[])],addBrowser);
 return {registered:true,created:true,roomFolder:!!proposed,existingFolder:false};
}

// Keep the original registration API side-effect free apart from the manifest.
export function registerAntigravitySidecar(home=homedir(),worker=installedWorker){
 const {registered,created}=register(home,worker);
 return {registered,created};
}

// This is only a request for Antigravity's own review. Neither registration
// nor connection may opt a user in, grant approval or change activation.
export function requestAntigravityReadAccess(home=homedir(),worker=installedWorker){
 const {directory,file,manifest,current,checkDirectory,command}=configuration(home,worker,'read-access');
 if(!current)throw Error('Sidecar configuration not found');
 if(current.read)return {requested:true as const,changed:false};
 publishConfig({directory,file,checkDirectory,current},manifest(current.uri,true,current.browser),
  [command,worker,...(current.uri===picker?[]:[fileURLToPath(current.uri)])]);
 return {requested:true as const,changed:true};
}

function publishConfig({directory,file,checkDirectory,current}:{
 directory:string;file:string;checkDirectory:()=>void;current?:{stat:BigIntStats;bytes:Buffer};
},text:string,paths:string[],beforePublish?:()=>void){
 const targets=paths.map(path=>({path,canonical:realpathSync(path),stat:lstatSync(path,{bigint:true})}));
 const temp=join(directory,'.'+randomUUID()+'.tmp');
 checkDirectory();
 const fd=openSync(temp,'wx',0o600);
 let created:BigIntStats|undefined,published=false;
 try{
  try{
   created=fstatSync(fd,{bigint:true});
   writeFileSync(fd,text);
   fsyncSync(fd);
  }finally{closeSync(fd);}
  checkDirectory();
  const staged=lstatSync(temp,{bigint:true});
  if(!same(staged,created)||!checkedBytes(temp,staged).equals(Buffer.from(text)))throw conflict();
  // Recheck both names after staging. A concurrent edit or replacement,
  // even another byte-identical manifest, invalidates this request.
  if(current&&!checkedBytes(file,current.stat).equals(current.bytes))throw conflict();
  const recheck=()=>{
   for(const {path,canonical,stat} of targets){
    if(realpathSync(path)!==canonical||!same(lstatSync(path,{bigint:true}),stat))throw conflict();
   }
   checkDirectory();
   checkFile(lstatSync(temp,{bigint:true}),staged);
  };
  recheck();
  if(beforePublish){
   if(!current&&lstatSync(file,{throwIfNoEntry:false}))throw conflict();
   beforePublish();
   recheck();
  }
  if(current){
   checkFile(lstatSync(file,{bigint:true}),current.stat);
   renameSync(temp,file);
   published=true;
  }else{
   // No replacement if Antigravity has just created its own configuration.
   linkSync(temp,file);
  }
 }finally{
  if(!published&&created){
   try{
    checkDirectory();
    if(same(lstatSync(temp,{bigint:true}),created))unlinkSync(temp);
   }catch{/* Do not follow a replaced directory or remove someone else's file. */}
  }
 }
}

// JSON.parse accepts repeated keys. Check each object independently (including
// escaped spellings), and find the actual root-level mcpServers opening brace.
// Inserting there preserves every existing value, including large JSON numbers.
function serversOffset(text:string){
 const stack:(Set<string>|null)[]=[];
 let rootKey='',offset=-1;
 for(const match of text.matchAll(/"(?:\\.|[^"\\])*"(\s*:)?|[{}[\]]/gu)){
  const token=match[0];
  if(token==='{'){
   if(stack.length===1&&rootKey==='mcpServers')offset=match.index+1;
   stack.push(new Set());
  }else if(token==='[')stack.push(null);
  else if(token==='}'||token===']')stack.pop();
  else if(match[1]){
   const key=JSON.parse(token.slice(0,-1)) as string;
   const keys=stack.at(-1);
   if(!keys||keys.has(key))throw conflict();
   keys.add(key);
   if(stack.length===1)rootKey=key;
  }
 }
 return offset;
}

const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const normalized=(name:string)=>name.replace(/[\s_-]/gu,'').toLowerCase();
function addServer(bytes:Buffer,key:'cloustra_guide'|'cloustra_browser',entry:{command:string;args:string[]}){
 const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
 // Antigravity may have created an empty settings file on first use. Treat
 // only JSON whitespace as empty. All other input must parse unmodified.
 const root:unknown=/^[ \t\r\n]*$/u.test(text)?{}:JSON.parse(text);
 if(!object(root))throw conflict();
 if(!Object.keys(root).length)return JSON.stringify({mcpServers:{[key]:entry}},null,2)+'\n';
 const offset=serversOffset(text);
 if(offset<0||!object(root.mcpServers)||Object.keys(root).some(key=>key!=='mcpServers'&&normalized(key)==='mcpservers'))throw conflict();
 const servers=root.mcpServers;
 for(const [name,value] of Object.entries(servers)){
  if(!object(value)||!name.trim())throw conflict();
  if(name!==key&&(normalized(name)===normalized(key)||
     Array.isArray(value.args)&&value.args.includes(entry.args[0])))throw conflict();
 }
 if(Object.hasOwn(servers,key)){
  if(!isDeepStrictEqual(servers[key],entry))throw conflict();
  return;
 }
 const item=JSON.stringify({[key]:entry},null,2).slice(1,-2).replaceAll('\n','\n  ');
 return text.slice(0,offset)+item+(Object.keys(servers).length?',':'\n  ')+text.slice(offset);
}

// Explicit, local, user-wide opt-in. The standalone guide has no host bridge,
// data-directory argument, per-session credentials or browser access.
export function registerAntigravityGuide(home=homedir(),guide=bundledGuideEntry){
 if(!guide)throw conflict();
 const script=trustedFile(guide,constants.R_OK);
 const command=registrationNode(script,'guide-stdio.js');
 const entry={command,args:[script],enabledTools:['cloustra_help'],tools:{cloustra_help:{eager:true}}};
 return registerServer(home,'cloustra_guide',entry);
}

// Unlike the guide, this opt-in can create and control ordinary task tabs.
// Never persist a session ID in global settings or expose the full host MCP.
const browserEntry=fileURLToPath(new URL('./browser/human/agent-stdio.js',import.meta.url));
function browserServer(dataDir:string,worker:string){
 const script=trustedFile(worker,constants.R_OK);
 const command=registrationNode(script,'browser/human/agent-stdio.js');
 const temp=tmpdir();
 if([dataDir,temp].some(path=>!isAbsolute(path)||path.includes('${')||/[\r\n]/u.test(path)))throw conflict();
 const entry={command,args:[script,'--data-dir',dataDir],
  ...(process.platform==='win32'?{}:{env:{TMPDIR:temp}}),
  enabledTools:agentBrowserToolNames,
  tools:Object.fromEntries(agentBrowserToolNames.map(name=>[name,{eager:true}]))};
 return entry;
}

export function registerAntigravityBrowser(dataDir:string,home=homedir(),worker=browserEntry){
 return registerServer(home,'cloustra_browser',browserServer(dataDir,worker));
}

// Static configuration only. Never start the app, create directories, or
// interpret a matching declaration as permission granted by a project.
function configuredWorkspace(dataDir:string,home:string,worker:string,tools=browserEntry):string|undefined{
 try{
  const {current,file,checkDirectory}=configuration(home,worker,'inspect-bundle');
  if(!current?.browser)return;
  const config=configDirectory(home,[],false);
  const path=join(config.directory,'mcp_config.json');
  const bytes=checkedBytes(path,lstatSync(path,{bigint:true}));
  config.checkDirectory();
  checkDirectory();
  checkedBytes(file,current.stat);
  const entry=browserServer(dataDir,tools);
  if(entry.command!==current.runtime){
   if(current.runtime!==trustedFile(process.execPath,constants.X_OK))return;
   entry.command=current.runtime;
  }
  if(addServer(bytes,'cloustra_browser',entry)===undefined)return current.uri;
 }catch{return;}
}

export function antigravityBundleConfigured(dataDir:string,home=homedir(),worker=installedWorker,tools=browserEntry){
 return configuredWorkspace(dataDir,home,worker,tools)!==undefined;
}

function registerServer(home:string,key:'cloustra_guide'|'cloustra_browser',entry:{command:string;args:string[]}){
 const {directory,checkDirectory}=configDirectory(home,[],true);
 const file=join(directory,'mcp_config.json');
 const stat=lstatSync(file,{bigint:true,throwIfNoEntry:false});
 const current=stat?{stat,bytes:checkedBytes(file,stat)}:undefined;
 let text:string|undefined;
 // A parser exception may contain a fragment of another server's config.
 try{text=addServer(current?.bytes??Buffer.alloc(0),key,entry);}catch{throw conflict();}
 if(text===undefined)return {configured:true as const,changed:false};
 publishConfig({directory,file,checkDirectory,current},text,[entry.command,entry.args[0]]);
 return {configured:true as const,changed:true};
}

// Only an explicit local Connect opens the application. The product owns
// permission review and activation. Registration is never a live handshake.
export async function connectAntigravity({home=homedir(),worker=installedWorker,room,browser,background=false,open=openDesktopApp}:{
 home?:string;worker?:string;room?:string;browser?:BrowserReview;background?:boolean;open?:(name:string)=>Promise<void>;
}={}){
 const registration=register(home,worker,roomUri(home,room),browser);
 const browserReview=registration.created||registration.upgraded?'requested':browser?.bundle?'configured':'existing-project';
 const result={...registration,...(browser?{browserReview}:{})};
 if(background)return {...result,opened:false};
 try{await open('Antigravity');return {...result,opened:true};}
 catch{return {...result,opened:false};}
}
