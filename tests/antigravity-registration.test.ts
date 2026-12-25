import {afterEach,expect,it,vi} from 'vitest';
import {chmodSync,existsSync,linkSync,lstatSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,realpathSync,renameSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {antigravityBundleConfigured,connectAntigravity,registerAntigravityBrowser,registerAntigravityGuide,registerAntigravitySidecar,requestAntigravityReadAccess} from '../src/server/antigravity-registration.js';

// Interleave a competing writer once the new file is on disk, before publication.
const afterFlush=vi.hoisted(()=>vi.fn());
vi.mock('node:fs',async original=>{
 const fs=await original<typeof import('node:fs')>();
 return {...fs,fsyncSync:(fd:number)=>{fs.fsyncSync(fd);afterFlush();}};
});

const homes:string[]=[];
afterEach(()=>{afterFlush.mockReset();for(const home of homes.splice(0))rmSync(home,{recursive:true,force:true});});
function fixture(){
 const home=realpathSync(mkdtempSync(join(tmpdir(),'cloustra sidecar ')));
 homes.push(home);
 const worker=join(home,'antigravity-sidecar-worker.js');
 writeFileSync(worker,"throw Error('registration must not run this file')");
 const config=join(home,'.gemini','config');
 const directory=join(config,'sidecars','cloustra');
 const file=join(directory,'sidecar.json');
 return {home,worker,config,directory,file,register:()=>registerAntigravitySidecar(home,worker),
  requestRead:()=>requestAntigravityReadAccess(home,worker)};
}

function guideFixture(){
 const {home,config,register,requestRead}=fixture();
 const script=join(home,'guide-stdio.js'),file=join(config,'mcp_config.json');
 writeFileSync(script,"throw Error('registration must not execute this file')");
 return {home,config,script,file,register,requestRead,add:()=>registerAntigravityGuide(home,script)};
}

it('adds only the eager read-only glossary on separate opt-in, without a host bridge or edits to the sidecar',()=>{
 const {config,script,file,register,requestRead,add}=guideFixture();
 register();
 requestRead();
 const sidecar=join(config,'sidecars','cloustra','sidecar.json'),before=readFileSync(sidecar);
 expect(existsSync(file)).toBe(false);
 expect(add()).toEqual({configured:true,changed:true});
 expect(JSON.parse(readFileSync(file,'utf8'))).toEqual({mcpServers:{cloustra_guide:{
  command:realpathSync(process.execPath),args:[script],enabledTools:['cloustra_help'],tools:{cloustra_help:{eager:true}}
 }}});
 const first=lstatSync(file,{bigint:true});
 if(process.getuid)expect(first.mode&0o077n).toBe(0n);
 expect(add()).toEqual({configured:true,changed:false});
 expect(lstatSync(file,{bigint:true})).toMatchObject({ino:first.ino,mtimeNs:first.mtimeNs});
 expect(readFileSync(sidecar)).toEqual(before);
});

it.each(['',' \t\r\n','{}','{"mcpServers":{}}'])('initializes an empty MCP configuration (%j)',text=>{
 const {config,file,add}=guideFixture();
 mkdirSync(config,{recursive:true});
 writeFileSync(file,text);
 expect(add().changed).toBe(true);
 expect(Object.keys(JSON.parse(readFileSync(file,'utf8')).mcpServers)).toEqual(['cloustra_guide']);
 expect(add().changed).toBe(false);
});

it('inserts into the real server map without normalizing any other server or extension settings',()=>{
 const {config,file,add}=guideFixture();
 mkdirSync(config,{recursive:true});
 const other='"other" : { "command":"example", "args":["{}","\\"mcpServers\\": {\\n","汉字"], "id":1234567890123456789012345 }';
 const original='{\n "nested": {"mcpServers":{"leave":"alone"}},\n "mcp\\u0053ervers": { '+other+' },\n "tail": true\n}\n';
 writeFileSync(file,original);
 expect(add().changed).toBe(true);
 const updated=readFileSync(file,'utf8');
 expect(updated).toContain(other);
 const parsed=JSON.parse(updated);
 expect(parsed.mcpServers.cloustra_guide.enabledTools).toEqual(['cloustra_help']);
 delete parsed.mcpServers.cloustra_guide;
 expect(parsed).toEqual(JSON.parse(original));
 expect(add().changed).toBe(false);
 expect(readdirSync(config)).toEqual(['mcp_config.json']);
});

it('declines malformed, ambiguous or conflicting MCP settings without exposing or changing their contents',()=>{
 const {config,file,script,add}=guideFixture();
 mkdirSync(config,{recursive:true});
 for(const text of [
  '\u0000','\u00a0','[]','null','{"other":true}','{"mcpServers":[]}','{"mcpServers":null}','{"mcpServers":{"a":null}}',
  '{"mcpServers":{},"mcp\\u0053ervers":{}}','{"mcpServers":{},"mcp_servers":{}}',
  '{"mcpServers":{"other":{"command":"one","comm\\u0061nd":"two"}}}',
  '{"mcpServers":{"cloustra_guide":{"command":"foreign"}}}',
  '{"mcpServers":{"Cloustra-Guide":{}}}',JSON.stringify({mcpServers:{another:{args:[script]}}}),
  '{"mcpServers":{"broken":{"command":fixture-private-setting}}}',Buffer.from([0x7b,0xff,0x7d]),
 ]){
  writeFileSync(file,text);
  expect(add).toThrow(/^Conflicting Antigravity configuration$/);
  expect(readFileSync(file)).toEqual(Buffer.from(text));
  expect(readdirSync(config)).toEqual(['mcp_config.json']);
 }
});

it.each(['create','edit','replace','remove','script'])('does not replace concurrent MCP changes (%s)',action=>{
 const {home,config,file,script,add}=guideFixture();
 mkdirSync(config,{recursive:true});
 const original='{"mcpServers":{}}',other='{"mcpServers":{"other":{}}}';
 if(action!=='create')writeFileSync(file,original);
 afterFlush.mockImplementationOnce(()=>{
  if(action==='replace'){renameSync(file,join(home,'original'));writeFileSync(file,original);}
  if(action==='edit'||action==='create')writeFileSync(file,other);
  if(action==='remove')rmSync(file);
  if(action==='script'){renameSync(script,join(home,'moved'));writeFileSync(script,'other');}
 });
 expect(add).toThrow();
 expect(afterFlush).toHaveBeenCalledOnce();
 expect(readdirSync(config)).toEqual(action==='remove'?[]:['mcp_config.json']);
 if(action!=='remove')expect(readFileSync(file,'utf8')).toBe(action==='edit'||action==='create'?other:original);
});

it('rejects linked, oversized or shared settings and an unavailable guide',()=>{
 const {home,config,file,script,add}=guideFixture();
 mkdirSync(config,{recursive:true});
 const external=join(home,'external.json');
 writeFileSync(external,'{}');
 if(process.platform!=='win32'){
  symlinkSync(external,file);
  expect(add).toThrow();
  rmSync(file);
 }
 linkSync(external,file);
 expect(add).toThrow();
 expect(readFileSync(external,'utf8')).toBe('{}');
 rmSync(file);
 writeFileSync(file,'{}'+' '.repeat(64*1024));
 expect(add).toThrow();
 if(process.getuid){
  writeFileSync(file,'{}');
  chmodSync(file,0o666);
  expect(add).toThrow();
 }
 rmSync(file);
 rmSync(script);
 expect(add).toThrow();
 expect(existsSync(file)).toBe(false);
});

it('only writes a workspace-scoped manifest and leaves approval to Antigravity',()=>{
 const {worker,config,directory,file,register}=fixture();
 mkdirSync(config,{recursive:true});
 const settings=join(config,'config.json');
 writeFileSync(settings,'{}');
 expect(register()).toEqual({registered:true,created:true});
 expect(readdirSync(directory)).toEqual(['sidecar.json']);
 expect(readFileSync(settings,'utf8')).toBe('{}');
 const original=lstatSync(file);
 if(process.getuid)expect(original.mode&0o077).toBe(0);
 expect(JSON.parse(readFileSync(file,'utf8'))).toEqual({
  display_name:'Cloustra',
  description:expect.any(String),
  command:realpathSync(process.execPath),
  args:[worker,'--workspace','${workspace}'],
  arguments:[{key:'workspace',description:expect.any(String),workspace_arg:{}}],
  agent_permissions:{workspace_uris:['${workspace}']},
 });
 expect(register()).toEqual({registered:true,created:false});
 expect(lstatSync(file).ino).toBe(original.ino);
});

it('never replaces a pre-existing file even if the product name matches',()=>{
 const {directory,file,register}=fixture();
 mkdirSync(directory,{recursive:true});
 const existing='{"display_name":"Cloustra","command":"another app"}';
 writeFileSync(file,existing);
 expect(register).toThrow();
 expect(readFileSync(file,'utf8')).toBe(existing);
});

it.each(['picker','room'])('requests read access only on explicit opt-in and preserves the entire %s manifest',async mode=>{
 const {home,worker,config,directory,file,register,requestRead}=fixture();
 const room=join(home,'Documents','实验 2026');
 mkdirSync(room,{recursive:true});
 mkdirSync(config,{recursive:true});
 const settings=join(config,'config.json');
 writeFileSync(settings,'external settings must remain untouched');
 const originalSettings=lstatSync(settings,{bigint:true});
 const open=vi.fn(async()=>{});
 if(mode==='picker')register();
 else await connectAntigravity({home,worker,room,open});
 open.mockClear();
 const before=JSON.parse(readFileSync(file,'utf8'));
 expect(before.agent_permissions).toEqual({workspace_uris:[mode==='picker'?'${workspace}':pathToFileURL(room).href]});
 const original=lstatSync(file,{bigint:true});
 expect(requestRead()).toEqual({requested:true,changed:true});
 const updated=lstatSync(file,{bigint:true});
 expect(updated.ino).not.toBe(original.ino);
 if(process.getuid)expect(updated.mode&0o077n).toBe(0n);
 const bytes=readFileSync(file,'utf8');
 expect(bytes).toBe(JSON.stringify({...before,agent_permissions:{...before.agent_permissions,access_grants:['read_file(*)']}},null,2)+'\n');
 expect(requestRead()).toEqual({requested:true,changed:false});
 expect(register()).toEqual({registered:true,created:false});
 expect(open).not.toHaveBeenCalled();
 expect(await connectAntigravity({home,worker,room,open})).toMatchObject({registered:true,created:false,opened:true,roomFolder:mode==='room'});
 expect(open).toHaveBeenCalledTimes(1);
 expect(readFileSync(file,'utf8')).toBe(bytes);
 expect(lstatSync(file,{bigint:true})).toMatchObject({ino:updated.ino,mtimeNs:updated.mtimeNs});
 expect(readdirSync(directory)).toEqual(['sidecar.json']);
 expect(readFileSync(settings,'utf8')).toBe('external settings must remain untouched');
 expect(lstatSync(settings,{bigint:true})).toMatchObject({ino:originalSettings.ino,mtimeNs:originalSettings.mtimeNs});
});

it('requires the existing canonical Cloustra configuration and its installed worker',()=>{
 const {home,worker,config,directory,file,register,requestRead}=fixture();
 expect(requestRead).toThrow();
 expect(existsSync(join(home,'.gemini'))).toBe(false);
 mkdirSync(directory,{recursive:true});
 expect(requestRead).toThrow();
 expect(readdirSync(directory)).toEqual([]);
 register();
 const original=readFileSync(file,'utf8'),body=JSON.parse(original);
 for(const modified of [
  '{',original+' ',JSON.stringify(body),original.replace('Cloustra','Another App'),original.replace('antigravity-sidecar-worker','different-worker'),
  JSON.stringify({...body,enabled:true},null,2)+'\n',
  ...[[],['write_file(*)'],['read_file(*)','run_command(*)'],['read_file(*)','read_file(*)']].map(access_grants=>
    JSON.stringify({...body,agent_permissions:{...body.agent_permissions,access_grants}},null,2)+'\n')
 ]){
  writeFileSync(file,modified);
  expect(requestRead).toThrow();
  expect(register).toThrow();
  expect(readFileSync(file,'utf8')).toBe(modified);
 }
 writeFileSync(file,original);
 rmSync(worker);
 expect(requestRead).toThrow();
 expect(readFileSync(file,'utf8')).toBe(original);
 expect(existsSync(join(config,'config.json'))).toBe(false);
});

it('rejects a removed workspace and never migrates a room to a different folder',async()=>{
 const {home,worker,file,requestRead}=fixture();
 const room=join(home,'Documents','Room');
 mkdirSync(room,{recursive:true});
 await connectAntigravity({home,worker,room,open:async()=>{}});
 const saved=readFileSync(file);
 rmSync(room,{recursive:true});
 expect(requestRead).toThrow();
 expect(readFileSync(file)).toEqual(saved);
});

it.skipIf(!process.getuid)('rejects a shared manifest or writable parent even if the bytes match',()=>{
 const {file,directory,register,requestRead}=fixture();
 register();
 const saved=readFileSync(file);
 chmodSync(file,0o666);
 expect(requestRead).toThrow();
 chmodSync(file,0o600);
 chmodSync(directory,0o777);
 expect(requestRead).toThrow();
 expect(readFileSync(file)).toEqual(saved);
});

it.each(['edit','replace','link','remove','write failure'])('does not overwrite a concurrent %s or leave its own temporary file',action=>{
 const {home,directory,file,register,requestRead}=fixture();
 register();
 const before=readFileSync(file,'utf8');
 const other=join(home,'other.json');
 afterFlush.mockClear(); // Count only the read request, after registration.
 afterFlush.mockImplementationOnce(()=>{
  if(action==='edit')writeFileSync(file,before.replace('Cloustra','Customer'));
  if(action==='replace'){renameSync(file,other);writeFileSync(file,before,{mode:0o600});}
  if(action==='link')linkSync(file,other);
  if(action==='remove')rmSync(file);
  if(action==='write failure')throw Error('failed to flush');
 });
 expect(requestRead).toThrow();
 expect(afterFlush).toHaveBeenCalledOnce();
 expect(readdirSync(directory)).toEqual(action==='remove'?[]:['sidecar.json']);
 if(action!=='remove')expect(readFileSync(file,'utf8')).toBe(action==='edit'?before.replace('Cloustra','Customer'):before);
 if(action==='link'||action==='replace')expect(readFileSync(other,'utf8')).toBe(before);
});

it.each(['worker','workspace'])('declines the update if the %s is replaced during staging',async target=>{
 const {home,worker,file,directory,requestRead}=fixture();
 const room=join(home,'Documents','Project');
 mkdirSync(room,{recursive:true});
 await connectAntigravity({home,worker,room,open:async()=>{}});
 const original=readFileSync(file);
 afterFlush.mockImplementationOnce(()=>{
  renameSync(target==='worker'?worker:room,join(home,'moved'));
  if(target==='worker')writeFileSync(worker,'different worker');
  else mkdirSync(room);
 });
 expect(requestRead).toThrow();
 expect(readFileSync(file)).toEqual(original);
 expect(readdirSync(directory)).toEqual(['sidecar.json']);
});

it.skipIf(process.platform==='win32')('never publishes into a replacement directory or cleans up foreign files there',()=>{
 const {home,directory,file,register,requestRead}=fixture();
 register();
 const original=readFileSync(file);
 const moved=join(home,'moved');
 let replacement='';
 afterFlush.mockImplementationOnce(()=>{
  const temp=readdirSync(directory).find(name=>name.endsWith('.tmp'))!;
  renameSync(directory,moved);
  mkdirSync(directory,{mode:0o700});
  replacement=join(directory,temp);
  writeFileSync(replacement,'another process');
  writeFileSync(file,original,{mode:0o600});
 });
 expect(requestRead).toThrow();
 expect(readFileSync(file)).toEqual(original);
 expect(readFileSync(replacement,'utf8')).toBe('another process');
 expect(readFileSync(join(moved,'sidecar.json'))).toEqual(original);
});

it('does not create settings if the packaged worker is unavailable',()=>{
 const {worker,config,register}=fixture();
 rmSync(worker);
 expect(register).toThrow();
 expect(existsSync(config)).toBe(false);
});

it('rejects linked sidecar directories and files',()=>{
 const {home,config,directory,file,register,requestRead}=fixture();
 mkdirSync(config,{recursive:true});
 const elsewhere=join(home,'other');
 mkdirSync(elsewhere);
 const sidecars=join(config,'sidecars');
 symlinkSync(elsewhere,sidecars,'junction');
 expect(register).toThrow();
 expect(requestRead).toThrow();
 expect(readdirSync(elsewhere)).toEqual([]);
 rmSync(sidecars);
 mkdirSync(directory,{recursive:true});
 const destination=join(elsewhere,'sidecar.json');
 writeFileSync(destination,'{}');
 if(process.platform!=='win32'){
  symlinkSync(destination,file);
  expect(register).toThrow();
  expect(requestRead).toThrow();
  rmSync(file);
 }
 linkSync(destination,file);
 expect(register).toThrow();
 expect(requestRead).toThrow();
 expect(readFileSync(destination,'utf8')).toBe('{}');
});

it('prepares the selected local room for native approval, opens the app and never rewrites a previous grant',async()=>{
 const {home,worker,file,config}=fixture();
 const room=join(home,'Documents','实验 2026');
 mkdirSync(room,{recursive:true});
 const launches:string[]=[];
 const open=async(name:string)=>{expect(existsSync(file)).toBe(true);launches.push(name);};
 const first=await connectAntigravity({home,worker,room,open});
 expect(first).toMatchObject({registered:true,created:true,opened:true,roomFolder:true});
 const raw=readFileSync(file,'utf8'),manifest=JSON.parse(raw);
 expect(manifest.arguments).toBeUndefined();
 expect(manifest.agent_permissions).toEqual({workspace_uris:[pathToFileURL(room).href]});
 expect(manifest.args).toEqual([worker,'--workspace',pathToFileURL(room).href]);
 const other=join(home,'Documents','Other');
 mkdirSync(other);
 expect(await connectAntigravity({home,worker,room:other,open})).toMatchObject({created:false,opened:true,roomFolder:false,existingFolder:true});
 expect(await connectAntigravity({home,worker,room,open})).toMatchObject({created:false,roomFolder:true});
 expect(readFileSync(file,'utf8')).toBe(raw);
 expect(existsSync(join(config,'config.json'))).toBe(false);
 expect(launches).toEqual(['Antigravity','Antigravity','Antigravity']);
});

it('defaults to the native folder picker for ambiguous or unsafe rooms and never starts a conflicting worker',async()=>{
 for(const name of ['', 'Documents', '.hidden/private','Documents/missing','..']){
  const {home,worker,file}=fixture();
  const room=join(home,name);
  if(!name.includes('missing'))mkdirSync(room,{recursive:true});
  let launches=0;
  const open=async()=>{launches++;throw Error('no desktop');};
  expect(await connectAntigravity({home,worker,room,open})).toMatchObject({registered:true,roomFolder:false,opened:false});
  expect(JSON.parse(readFileSync(file,'utf8')).arguments[0].workspace_arg).toEqual({});
  writeFileSync(file,'{"display_name":"Cloustra","command":"another app"}');
  await expect(connectAntigravity({home,worker,room,open})).rejects.toThrow();
  expect(launches).toBe(1);
 }
});

it('adds only ordinary browser tools and the glossary on explicit opt-in, preserving other settings',()=>{
 const {home,config,file,add}=guideFixture();
 const worker=join(home,'agent-stdio.js'),data=join(home,'test space');
 writeFileSync(worker,"throw Error('do not execute')");
 const browser=()=>registerAntigravityBrowser(data,home,worker);
 expect(()=>registerAntigravityBrowser('relative',home,worker)).toThrow();
 expect(()=>registerAntigravityBrowser(join(home,'${placeholder}'),home,worker)).toThrow();
 expect(existsSync(file)).toBe(false);
 mkdirSync(config,{recursive:true});
 writeFileSync(file,'');
 expect(browser()).toEqual({configured:true,changed:true});
 const settings=JSON.parse(readFileSync(file,'utf8'));
 expect(Object.keys(settings.mcpServers)).toEqual(['cloustra_browser']);
 const entry=settings.mcpServers.cloustra_browser;
 expect(entry.command).toBe(realpathSync(process.execPath));
 expect(entry.args).toEqual([worker,'--data-dir',data]);
 expect(entry.enabledTools).toEqual(['cloustra_help','cloustra_browser_clients','cloustra_browser_open','cloustra_browser_act',
  'cloustra_browser_request_human','cloustra_browser_status','cloustra_browser_close']);
 expect(entry.tools).toEqual(Object.fromEntries(entry.enabledTools.map((name:string)=>[name,{eager:true}])));
 expect(browser()).toEqual({configured:true,changed:false});
 add();
 const before=readFileSync(file,'utf8');
 expect(browser().changed).toBe(false);
 expect(()=>registerAntigravityBrowser(home,home,worker)).toThrow();
 expect(readFileSync(file,'utf8')).toEqual(before);
 writeFileSync(file,before.replace('cloustra_browser"','Cloustra Browser"'));
 expect(browser).toThrow();
});

const browserGrants=['cloustra_help','cloustra_browser_clients','cloustra_browser_open','cloustra_browser_act']
 .map(tool=>'mcp(cloustra_browser/'+tool+')');
function browserReviewFixture(){
 const f=fixture(),script=join(f.home,'agent-stdio.js');
 writeFileSync(script,"throw Error('MCP must be launched by Antigravity')");
 const browser={dataDir:join(f.home,'data'),worker:script};
 const mcp=join(f.config,'mcp_config.json');
 const open=vi.fn(async()=>{});
 const connect=(room?:string)=>connectAntigravity({home:f.home,worker:f.worker,room,open,browser});
 return {...f,browser,open,mcp,connect};
}

it.each(['picker','room'])('requests only the four browser tools on a fresh %s connection and preserves them on a later read request',async mode=>{
 const {home,file,requestRead,register,open,browser,mcp,connect}=browserReviewFixture();
 const room=mode==='picker'?undefined:join(home,'Documents','Lab');
 if(room)mkdirSync(room,{recursive:true});
 expect(await connect(room)).toMatchObject({registered:true,created:true,browserReview:'requested',opened:true});
 expect(open).toHaveBeenCalledExactlyOnceWith('Antigravity');
 const permissions=JSON.parse(readFileSync(file,'utf8')).agent_permissions;
 expect(permissions).toEqual({workspace_uris:[room?pathToFileURL(room).href:'${workspace}'],access_grants:browserGrants});
 expect(registerAntigravityBrowser(browser.dataDir,home,browser.worker).changed).toBe(false);
 const first=lstatSync(mcp,{bigint:true});
 expect(requestRead().changed).toBe(true);
 expect(JSON.parse(readFileSync(file,'utf8')).agent_permissions.access_grants).toEqual([...browserGrants,'read_file(*)']);
 expect(requestRead().changed).toBe(false);
 expect(register().created).toBe(false);
 const updated=lstatSync(file,{bigint:true});
 expect(await connect(room)).toMatchObject({created:false,browserReview:'existing-project'});
 expect(lstatSync(mcp,{bigint:true}).ino).toBe(first.ino);
 expect(lstatSync(file,{bigint:true}).ino).toBe(updated.ino);
});

it('leaves an existing sidecar and its approved scope untouched even with explicit browser setup',async()=>{
 const {register,requestRead,connect,file,mcp}=browserReviewFixture();
 register();
 requestRead();
 const original=readFileSync(file),before=lstatSync(file,{bigint:true});
 expect(existsSync(mcp)).toBe(false);
 expect(await connect()).toMatchObject({registered:true,created:false,browserReview:'existing-project'});
 expect(existsSync(mcp)).toBe(true);
 expect(readFileSync(file)).toEqual(original);
 expect(lstatSync(file,{bigint:true})).toMatchObject({ino:before.ino,mtimeNs:before.mtimeNs});
});

it('rejects partial, reordered or unrelated MCP permissions before the separate read request',async()=>{
 const {file,connect,requestRead,register}=browserReviewFixture();
 await connect();
 const manifest=JSON.parse(readFileSync(file,'utf8'));
 for(const grants of [browserGrants.slice(0,3),[...browserGrants].reverse(),[...browserGrants,'mcp(*)'],['mcp(cloustra_browser/*)']]){
  manifest.agent_permissions.access_grants=grants;
  const bytes=JSON.stringify(manifest,null,2)+'\n';
  writeFileSync(file,bytes);
  expect(requestRead).toThrow();
  expect(register).toThrow();
  expect(readFileSync(file,'utf8')).toBe(bytes);
 }
});

it.each(['sidecar','mcp','missing-worker','interleaved'])('does not open the app or publish a request on %s conflict',async conflict=>{
 const {file,directory,connect,mcp,open,browser}=browserReviewFixture();
 mkdirSync(directory,{recursive:true});
 if(conflict==='sidecar')writeFileSync(file,'{}');
 if(conflict==='mcp')writeFileSync(mcp,'{"mcpServers":{"cloustra_browser":{"command":"other"}}}');
 if(conflict==='missing-worker')rmSync(browser.worker);
 if(conflict==='interleaved')afterFlush.mockImplementationOnce(()=>writeFileSync(file,'{}'));
 await expect(connect()).rejects.toThrow();
 expect(open).not.toHaveBeenCalled();
 expect(existsSync(mcp)).toBe(conflict==='mcp');
 expect(readdirSync(directory)).toEqual(['sidecar','interleaved'].includes(conflict)?['sidecar.json']:[]);
 if(existsSync(file))expect(readFileSync(file,'utf8')).toBe('{}');
});

it('rechecks the sidecar worker after staging the separate MCP entry',async()=>{
 const {home,worker,connect,open,file}=browserReviewFixture();
 afterFlush.mockImplementationOnce(()=>{}).mockImplementationOnce(()=>{
  renameSync(worker,join(home,'previous-worker'));
  writeFileSync(worker,'replacement');
 });
 await expect(connect()).rejects.toThrow();
 expect(open).not.toHaveBeenCalled();
 expect(existsSync(file)).toBe(false);
});


it.each(['fresh','existing','read'] as const)('sets up the four declared tools in one local action (%s) and never changes activation',async kind=>{
 const {home,worker,browser,register,requestRead,open,config,file,mcp}=browserReviewFixture();
 const configured=()=>antigravityBundleConfigured(browser.dataDir,home,worker,browser.worker);
 expect(configured()).toBe(false);
 expect(existsSync(config)).toBe(false);
 const room=join(home,'Documents','Existing');
 mkdirSync(room,{recursive:true});
 if(kind!=='fresh')await connectAntigravity({home,worker,room,open:async()=>{}});
 if(kind==='read')requestRead();
 if(kind!=='fresh')expect(register().created).toBe(false);
 mkdirSync(config,{recursive:true});
 const settings=join(config,'config.json');
 const original='{"sidecars":{"cloustra":{"enabled":false}},"denied":["mcp(cloustra_browser/cloustra_browser_clients)"]}';
 writeFileSync(settings,original);
 const connect=()=>connectAntigravity({home,worker,browser:{...browser,bundle:true},open,background:kind!=='fresh'});
 expect(configured()).toBe(false);
 const result=await connect();
 expect(result).toMatchObject({registered:true,browserReview:'requested',created:kind==='fresh'});
 expect(open).toHaveBeenCalledTimes(kind==='fresh'?1:0);
 expect(configured()).toBe(true);
 const permissions=JSON.parse(readFileSync(file,'utf8')).agent_permissions;
 expect(permissions.workspace_uris).toEqual([kind==='fresh'?'${workspace}':pathToFileURL(room).href]);
 expect(permissions.access_grants).toEqual([...browserGrants,...(kind==='read'?['read_file(*)']:[])]);
 const before=[file,mcp].map(p=>lstatSync(p,{bigint:true}).ino);
 expect(await connect()).toMatchObject({registered:true,browserReview:'configured',created:false});
 expect([file,mcp].map(p=>lstatSync(p,{bigint:true}).ino)).toEqual(before);
 expect(readFileSync(settings,'utf8')).toBe(original);
 writeFileSync(mcp,'{}');
 expect(configured()).toBe(false);
 expect(readFileSync(mcp,'utf8')).toBe('{}');
});

it('refuses to change a sidecar if its browser entry conflicts or the manifest changes during registration',async()=>{
 const {home,worker,browser,register,open,file,mcp}=browserReviewFixture();
 register();
 const before=readFileSync(file);
 const connect=()=>connectAntigravity({home,worker,browser:{...browser,bundle:true},open});
 writeFileSync(mcp,'{"mcpServers":{"cloustra_browser":{"disabled":true}}}');
 await expect(connect()).rejects.toThrow();
 expect(readFileSync(file)).toEqual(before);
 writeFileSync(mcp,'{}');
 afterFlush.mockImplementationOnce(()=>writeFileSync(file,'user edit'));
 await expect(connect()).rejects.toThrow();
 expect(readFileSync(file,'utf8')).toBe('user edit');
 expect(readFileSync(mcp,'utf8')).toBe('{}');
 expect(open).not.toHaveBeenCalled();
});

function macInstallation(){
 const f=browserReviewFixture();
 const root=join(f.home,'Cloustra Development');
 const host=join(root,'dist','server','server');
 const worker=join(host,'antigravity-sidecar-worker.js');
 f.browser.worker=join(host,'browser','human','agent-stdio.js');
 const bundled=join(root,'runtime','bin','node');
 mkdirSync(join(host,'browser','human'),{recursive:true});
 mkdirSync(join(root,'runtime','bin'),{recursive:true});
 for(const path of [worker,f.browser.worker])writeFileSync(path,"throw Error('not a launch test')");
 writeFileSync(bundled,"throw Error('never run this command')",{mode:0o755});
 return {...f,worker,bundled};
}

it.skipIf(process.platform!=='darwin')('refuses to publish a Mac registration if the bundled Node is replaced during staging',async()=>{
 const {home,worker,file,bundled}=macInstallation();
 afterFlush.mockImplementationOnce(()=>{
  renameSync(bundled,bundled+'.previous');
  writeFileSync(bundled,'replaced',{mode:0o755});
 });
 expect(()=>registerAntigravitySidecar(home,worker)).toThrow();
 expect(existsSync(file)).toBe(false);
});

it.skipIf(process.platform!=='darwin')('keeps both registrations on the installation Node across a Mac updater restart',async()=>{
 const {home,worker,file,browser,mcp,open,bundled}=macInstallation();
 await connectAntigravity({home,worker,browser,open});
 requestAntigravityReadAccess(home,worker);
 expect(JSON.parse(readFileSync(file,'utf8')).command).toBe(bundled);
 expect(JSON.parse(readFileSync(mcp,'utf8')).mcpServers.cloustra_browser.command).toBe(bundled);
 const installed=[file,mcp].map(path=>lstatSync(path,{bigint:true}).ino);
 const check=()=>antigravityBundleConfigured(browser.dataDir,home,worker,browser.worker);
 const reconnect=()=>connectAntigravity({home,worker,browser:{...browser,bundle:true},open,background:true});
 open.mockClear();
 expect(check()).toBe(true);
 expect(await reconnect()).toMatchObject({registered:true,created:false,browserReview:'configured'});
 expect(open).not.toHaveBeenCalled();
 expect([file,mcp].map(path=>lstatSync(path,{bigint:true}).ino)).toEqual(installed);
 expect(antigravityBundleConfigured(join(home,'another'),home,worker,browser.worker)).toBe(false);
 const original=readFileSync(mcp,'utf8');
 for(const changed of [original.replace(JSON.stringify(bundled),JSON.stringify(realpathSync(process.execPath))),
   original.replace('"cloustra_browser": {','"cloustra_browser": {"disabled":true,')]){
  writeFileSync(mcp,changed);
  expect(check()).toBe(false);
  await expect(reconnect()).rejects.toThrow();
  expect(readFileSync(mcp,'utf8')).toBe(changed);
 }
 writeFileSync(mcp,original);
 chmodSync(bundled,0o777);
 expect(check()).toBe(false);
 rmSync(bundled);
 expect(check()).toBe(false);
 symlinkSync(process.execPath,bundled);
 expect(check()).toBe(false);
});

it.skipIf(process.platform!=='darwin')('does not persist the updater runtime when an installed Mac runtime is incomplete',()=>{
 const {home,worker,bundled,file}=macInstallation();
 rmSync(bundled);
 expect(()=>registerAntigravitySidecar(home,worker)).toThrow();
 expect(existsSync(file)).toBe(false);
});

it.skipIf(process.platform!=='darwin')('retains an existing complete pair using the host Node without relaxing the tools check',async()=>{
 const {home,worker,file,browser,mcp,bundled,open}=macInstallation();
 const reconnect=()=>connectAntigravity({home,worker,browser:{...browser,bundle:true},open,background:true});
 await reconnect();
 const bytes=[file,mcp].map(path=>{
  const text=readFileSync(path,'utf8').replace(JSON.stringify(bundled),JSON.stringify(realpathSync(process.execPath)));
  writeFileSync(path,text);
  return text;
 });
 const check=()=>antigravityBundleConfigured(browser.dataDir,home,worker,browser.worker);
 expect(check()).toBe(true);
 expect(await reconnect()).toMatchObject({created:false,browserReview:'configured'});
 expect([file,mcp].map(path=>readFileSync(path,'utf8'))).toEqual(bytes);
 writeFileSync(mcp,bytes[1].replace('"eager": true','"eager": false'));
 expect(check()).toBe(false);
 await expect(reconnect()).rejects.toThrow();
});
