import {afterEach,describe,expect,it} from 'vitest';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,rmSync,statSync,renameSync,existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {randomUUID,createHmac} from 'node:crypto';
import {connect} from 'node:net';
import {spawn,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {performance} from 'node:perf_hooks';
import {primePrivatePaths,privatePath,secureDirectory,windowsScript} from '../src/shared/private-files.mjs';
import {WindowsCredentialVault,knownWindowsHost} from '../src/server/credential-vault/windows.js';
import {startSessionBridge,callSessionBridge} from '../src/server/session-mcp/transport.js';
import {startBrowserControl,requestBrowserControl} from '../src/server/browser/standalone/runtime.js';
import {windowsBrowser} from '../src/server/browser/executable.js';
import {renderPdf} from '../src/server/uw/pdf-renderer.js';
import {WindowsCodexRpcBridge} from '../src/server/windows-codex-bridge.js';
import {clipboardCommand} from '../src/server/clipboard.js';
import {prepareWindowsCodexHome,observeWindowsCodexAuth} from '../src/server/agent-workbench/windows-auth-reference.js';
import {CodexServerConnection} from '../src/server/agent-workbench/connection.js';
import {DirectTransferStore} from '../src/server/direct-transfer-store.js';
// @ts-ignore Installed application tooling is exercised as a real Node module.
import {runtimeEnvironment} from '../scripts/release-lib.mjs';
const roots:string[]=[];
function fixture(){const parent=resolve('.local/windows-tests');mkdirSync(parent,{recursive:true});const path=mkdtempSync(join(parent,'路径 with spaces-'));roots.push(path);secureDirectory(path);return path;}
afterEach(()=>{for(const root of roots.splice(0)){if(!root.startsWith(resolve('.local/windows-tests')+'\\')&&!root.startsWith(resolve('.local/windows-tests')+'/'))throw Error('Invalid test cleanup path');rmSync(root,{recursive:true,force:true});}});

it('checks exact and hashed OpenSSH known_hosts entries without trusting a changed key',()=>{
 const key=Buffer.from('test-host-key'),line='server.example ssh-ed25519 '+key.toString('base64');
 expect(knownWindowsHost(line,'server.example',22,key)).toBe(true);
 expect(knownWindowsHost(line,'other.example',22,key)).toBe(false);
 expect(knownWindowsHost(line,'server.example',22,Buffer.from('changed'))).toBe(false);
 expect(knownWindowsHost(line+'\n@revoked * ssh-ed25519 '+key.toString('base64'),'server.example',22,key)).toBe(false);
 const salt=Buffer.from('test-salt'),hash=createHmac('sha1',salt).update('[server.example]:2222').digest('base64');
 expect(knownWindowsHost(`|1|${salt.toString('base64')}|${hash} ssh-ed25519 ${key.toString('base64')}`,'server.example',2222,key)).toBe(true);
});
it('discovers installed Chrome and Edge on Windows without changing Mac browser selection',()=>{
 const env={ProgramFiles:'C:\\Apps','ProgramFiles(x86)':'C:\\Apps32',LOCALAPPDATA:'C:\\User'};
 const edge=join(env['ProgramFiles(x86)'],'Microsoft/Edge/Application/msedge.exe');
 expect(windowsBrowser(env,'win32',path=>path===edge)).toBe(edge);
 expect(windowsBrowser(env,'darwin',()=>true)).toBeUndefined();
});

describe.skipIf(process.platform!=='win32')('Windows 10/11 native runtime',()=>{
 it('starts an installed host with or without bundled Git while retaining its external data directory',()=>{
  const root=fixture(),appRoot=join(root,'app'),data=join(root,'data');mkdirSync(appRoot);
  writeFileSync(join(appRoot,'installation.json'),JSON.stringify({format:1,application:'mac-butler',channel:'development',buildId:'fixture'}));
  const release={channel:'development',buildId:'fixture'},env={HOME:root,LOCALAPPDATA:join(root,'local'),BUTLER_DEV_DATA_DIR:data};
  expect(runtimeEnvironment(appRoot,release,env).MAC_BUTLER_GIT_BINARY).toBeUndefined();
  const git=join(appRoot,'runtime/git/cmd/git.exe');mkdirSync(join(git,'..'),{recursive:true});writeFileSync(git,'fixture');
  expect(runtimeEnvironment(appRoot,release,env)).toMatchObject({MAC_BUTLER_DATA_DIR:data,MAC_BUTLER_GIT_BINARY:git});
 });
 it('ends an auth reference on host logout while allowing in-place refreshes',async()=>{
  const root=fixture(),authHome=join(root,'auth');secureDirectory(authHome);const source=join(authHome,'auth.json');writeFileSync(source,'fixture');
  const home=prepareWindowsCodexHome(join(root,'server'),authHome);let changed=false;const stop=observeWindowsCodexAuth(authHome,home,()=>{changed=true;});
  try{writeFileSync(source,'refreshed');await new Promise(done=>setTimeout(done,650));expect(changed).toBe(false);rmSync(source);for(let i=0;i<15&&!changed;i++)await new Promise(done=>setTimeout(done,100));expect(changed).toBe(true);expect(existsSync(join(home,'auth.json'))).toBe(false);}finally{stop();}
 },15000);
 it('releases only its auth alias on disconnect and retains the canonical host login',()=>{
  const root=fixture(),authHome=join(root,'auth');secureDirectory(authHome);const source=join(authHome,'auth.json');writeFileSync(source,'fixture');
  const home=prepareWindowsCodexHome(join(root,'server'),authHome),stop=observeWindowsCodexAuth(authHome,home,()=>{});stop();expect(readFileSync(source,'utf8')).toBe('fixture');expect(existsSync(join(home,'auth.json'))).toBe(false);
 });
 it('persists a direct transfer block without opening a Windows directory as a file',async()=>{
  const root=fixture(),store=new DirectTransferStore(root,Date.now),id=randomUUID();
  try{void store.db;await store.createFile(id);const file=await store.file(id,true);try{await file.write(Buffer.from('Windows transfer 中文'));await file.sync();}finally{await file.close();}expect(readFileSync(store.path(id),'utf8')).toBe('Windows transfer 中文');await store.removeBytes(id);expect(existsSync(store.path(id))).toBe(false);}finally{store.close();}
 });
 it.skipIf(!process.env.BUTLER_WINDOWS_CODEX_TEST_BIN)('reports a missing shared service without leaking a raw Windows filesystem error',async()=>{
  const root=fixture(),bridge=new WindowsCodexRpcBridge({expectedCodexHome:root,socketPath:join(root,'not-started/control.sock'),executable:process.env.BUTLER_WINDOWS_CODEX_TEST_BIN});
  try{const status=await bridge.status();expect(status.canSend).toBe(false);expect(status.reason).toContain('Codex Server');expect(status.reason).not.toMatch(/ENOENT|realpath|windows-tests/);}finally{bridge.close();}
 });
 it('references the host auth file without symlink privileges and follows a later canonical login replacement',()=>{
  const root=fixture(),authHome=join(root,'auth'),requested=join(root,'separate-data/server-home');secureDirectory(authHome);
  const source=join(authHome,'auth.json');writeFileSync(source,'fixture-one');
  const home=prepareWindowsCodexHome(requested,authHome),reference=join(home,'auth.json');
  expect(home.startsWith(authHome)).toBe(true);expect(existsSync(requested)).toBe(false);
  expect(statSync(source).ino).toBe(statSync(reference).ino);writeFileSync(source,'fixture-two');expect(readFileSync(reference,'utf8')).toBe('fixture-two');
  writeFileSync(join(authHome,'replacement'),'fixture-three');renameSync(join(authHome,'replacement'),source);
  expect(prepareWindowsCodexHome(requested,authHome)).toBe(home);expect(statSync(source).ino).toBe(statSync(reference).ino);expect(readFileSync(reference,'utf8')).toBe('fixture-three');
 },20000);
 it.skipIf(!process.env.BUTLER_WINDOWS_CODEX_TEST_BIN)('lets the native independent Codex server reuse and update the original fixture auth store',async()=>{
  const root=fixture(),authHome=join(root,'auth');secureDirectory(authHome);const source=join(authHome,'auth.json');writeFileSync(source,JSON.stringify({OPENAI_API_KEY:'sk-fixture-not-a-real-key'}));
  const requested=join(root,'independent'),rpc=new CodexServerConnection({executable:()=>process.env.BUTLER_WINDOWS_CODEX_TEST_BIN!,home:requested,env:{...process.env,CODEX_HOME:authHome},timeoutMs:10000});
  try{const account=await rpc.request<{account:{type:string}}>('account/read',{refreshToken:false});expect(account.account.type).toBe('apiKey');await rpc.request('account/login/start',{type:'apiKey',apiKey:'sk-fixture-replacement-not-a-real-key'});const home=prepareWindowsCodexHome(requested,authHome);expect(statSync(source).ino).toBe(statSync(join(home,'auth.json')).ino);expect(readFileSync(source,'utf8')).toContain('sk-fixture-replacement-not-a-real-key');}
  finally{rpc.close();await new Promise(done=>setTimeout(done,200));}
 },25000);
 it('reads Windows clipboard text without invoking a shell with user text',async()=>{
  const value=await clipboardCommand('read');expect(typeof value).toBe('string');
 },10000);
 it.skipIf(!process.env.BUTLER_WINDOWS_CODEX_TEST_BIN)('connects the native Codex byte proxy to a private Windows AF_UNIX protocol fixture',async()=>{
  const root=fixture(),home=join(root,'home'),socketPath=join(root,'socket');mkdirSync(home);
  const daemon=spawn(resolve('.local/windows-python/python.exe'),['tests/fixtures/windows-codex-daemon.py',socketPath,home],{windowsHide:true,stdio:['ignore','pipe','pipe']});
  const exited=once(daemon,'exit');const bridge=new WindowsCodexRpcBridge({expectedCodexHome:home,socketPath,executable:process.env.BUTLER_WINDOWS_CODEX_TEST_BIN,requestTimeoutMs:5000});
  try{await Promise.race([once(daemon.stdout!,'data'),exited.then(()=>{throw Error('Windows protocol fixture failed');})]);expect((await bridge.status()).canSend).toBe(true);}
  finally{bridge.close();await Promise.race([exited,new Promise(done=>setTimeout(done,1000))]);if(daemon.exitCode===null)daemon.kill();windowsScript('if([IO.File]::Exists($env:BUTLER_ACL_TARGET)){[IO.File]::Delete($env:BUTLER_ACL_TARGET)}',{env:{BUTLER_ACL_TARGET:socketPath}});}
 },20000);
 it('uses real private DACLs and rejects a later grant to other users',()=>{
  const root=fixture();secureDirectory(root);expect(privatePath(root)).toBe(true);
  const file=join(root,'secret.json'),other=join(root,'第二个 [文件].json');
  writeFileSync(file,'{}');writeFileSync(other,'{}');
  primePrivatePaths([file,other]);expect(privatePath(file)).toBe(true);expect(privatePath(other)).toBe(true);
  windowsScript('$acl=Get-Acl -LiteralPath $env:BUTLER_ACL_TARGET;$rule=New-Object System.Security.AccessControl.FileSystemAccessRule([System.Security.Principal.SecurityIdentifier]"S-1-5-32-545","Read","Allow");$acl.AddAccessRule($rule);Set-Acl -LiteralPath $env:BUTLER_ACL_TARGET -AclObject $acl',{env:{BUTLER_ACL_TARGET:file}});
  expect(privatePath(file)).toBe(false);
 },20000);
 it('stores credentials with DPAPI and never includes the password in catalog results',async()=>{
  const root=fixture(),vault=new WindowsCredentialVault(root),password='fixture-'+randomUUID();
  const record={id:randomUUID(),kind:'ssh' as const,name:'Fixture',purpose:'test',host:'example.invalid',port:22,account:'fixture',agentEnabled:false,updatedAt:new Date().toISOString(),password};
  await vault.put(record);expect(readFileSync(join(root,'windows-credentials.dpapi')).includes(Buffer.from(password))).toBe(false);
  const records=await new WindowsCredentialVault(root).list();expect(records).toEqual([expect.objectContaining({id:record.id,agentEnabled:false})]);expect(records[0]).not.toHaveProperty('password');
  await vault.setEnabled(record.id,true);expect((await vault.list())[0].agentEnabled).toBe(true);await vault.remove(record.id);expect(await vault.list()).toEqual([]);
 },20000);
 it('authenticates Session MCP over loopback and rejects an invalid capability before invoking tools',async()=>{
  const root=fixture();let calls=0;const bridge=await startSessionBridge(root,async(name,args)=>{calls++;return {name,args};});
  try{
   const config=JSON.parse(readFileSync(join(root,'session-mcp.json'),'utf8'));
   await new Promise<void>((done,reject)=>{const socket=connect(config.port,'127.0.0.1');socket.once('error',reject);socket.once('close',()=>done());socket.once('connect',()=>socket.write(JSON.stringify({token:'f'.repeat(64),name:'fixture',args:{}})+'\n'));});
   expect(calls).toBe(0);expect(await callSessionBridge(root,'fixture',{text:'中文'})).toEqual({name:'fixture',args:{text:'中文'}});expect(calls).toBe(1);
  }finally{await bridge.close();}
 },20000);
 it('starts and stops a browser through authenticated Windows control without a Unix socket',async()=>{
  const root=fixture();let running=false;
  const source={async start(){running=true;},async close(){running=false;},status(){return {running,engine:'chromium',transport:'pipe',tabs:0};}};
  const control=await startBrowserControl(root,source as any);
  try{expect((await requestBrowserControl(root,'start')).running).toBe(true);expect((await requestBrowserControl(root,'stop')).running).toBe(false);}finally{await control.close();}
 },20000);
 it('renders a PDF with bundled Python under a Unicode path without Poppler or a system Python',async()=>{
  const root=fixture(),python=resolve('.local/windows-python/python.exe'),file=join(root,'文档.pdf'),pages=join(root,'pages');mkdirSync(pages);
  const generated=spawnSync(python,['-c','import pymupdf,sys;d=pymupdf.open();d.new_page().insert_text((30,30),"Windows document");d.save(sys.argv[1])',file],{windowsHide:true});expect(generated.status).toBe(0);
  const previous={renderer:process.env.BUTLER_PDF_RENDERER,python:process.env.UW_PDF_PYTHON};process.env.BUTLER_PDF_RENDERER='python';process.env.UW_PDF_PYTHON=python;
  try{expect(await renderPdf({snapshot:file,directory:pages,deadline:performance.now()+20000,timeoutMs:20000,signal:new AbortController().signal})).toBe(1);expect(readFileSync(join(pages,'page-1.png')).subarray(1,4).toString()).toBe('PNG');}
  finally{if(previous.renderer===undefined)delete process.env.BUTLER_PDF_RENDERER;else process.env.BUTLER_PDF_RENDERER=previous.renderer;if(previous.python===undefined)delete process.env.UW_PDF_PYTHON;else process.env.UW_PDF_PYTHON=previous.python;}
 },30000);
});
