import {afterEach,expect,test,vi} from 'vitest';
import {chmod,link,mkdir,mkdtemp,readFile,readdir,realpath,rename,rm,stat,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
// @ts-ignore The historical installer writes into an isolated fixture only.
import {installConnection,renderLauncher} from '../scripts/codex-connection-install.mjs';
import {migrateLegacyCodexLauncher} from '../src/server/mac-codex-migration.js';

// Never look up a real desktop when verifying historical installer output.
vi.mock('../scripts/codex-discovery.mjs',async importOriginal=>({...await importOriginal<object>(),discoverCodex:()=>({})}));

const it=test.skipIf(process.platform==='win32'); // POSIX ownership and mode fixtures
const roots:string[]=[];
afterEach(async()=>{for(const root of roots.splice(0))await rm(root,{recursive:true,force:true});});
async function fixture() {
  const home=await mkdtemp(join(tmpdir(),'codex-migration-'));roots.push(home);
  const shared=join(home,'Library/Application Support/Mac Butler/codex-bridge');
  const agent=join(home,'Library/LaunchAgents/com.macbutler.codex-connection.plist');
  const kernel=join(home,"O'Neil's Tools/bin/codex");
  const env=new Map<string,string>();
  const launchctl=vi.fn(async([action,key]:string[])=>{
    if(action==='getenv')return env.get(key)??'';
    if(action==='unsetenv')env.delete(key);
    else if(action!=='bootout')throw Error('Unexpected launchctl command');
    return '';
  });
  const options={home,platform:'darwin',launchctl};
  async function install(dir=shared,previousLauncher?:string) {
    const launcher=join(dir,'codex-launch/codex'),marker=join(dir,'codex-connection.json');
    await mkdir(dirname(launcher),{recursive:true,mode:0o700});
    const runtime=join(dir,'runtime/example');
    const script=join(runtime,'codex-desktop-sidecar.mjs');
    const original=renderLauncher({node:'/usr/local/bin/node',dataDir:dir,script,codexExecutable:kernel});
    await writeFile(launcher,original,{mode:0o700});
    await writeFile(marker,JSON.stringify({version:1,mode:'desktop-relay',transportVersion:4,runtime,previousLauncher}),{mode:0o600});
    await mkdir(dirname(agent),{recursive:true});
    const plist=`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>Label</key><string>com.macbutler.codex-connection</string><key>ProgramArguments</key><array><string>/bin/launchctl</string><string>setenv</string><string>CODEX_CLI_PATH</string><string>${launcher.replaceAll('&','&amp;')}</string></array><key>RunAtLoad</key><true/></dict></plist>
`;
    await writeFile(agent,plist,{mode:0o600});
    env.set('CODEX_CLI_PATH',launcher);
    return {launcher,marker,original,plist};
  }
  return {home,shared,agent,env,options,install,launchctl,writes:()=>launchctl.mock.calls.filter(([[cmd]])=>cmd!=='getenv')};
}

it('backs up the exact installation, retires only its login hook and leaves a direct fallback once',async()=>{
  const f=await fixture(),p=await f.install();
  const socketRecord=join(f.shared,'codex-bridge.json');
  await writeFile(socketRecord,'live desktop');
  expect(await migrateLegacyCodexLauncher(f.options)).toBe('migrated');
  expect(f.writes()).toEqual([[['bootout',`gui/${process.getuid!()}`,f.agent]],[['unsetenv','CODEX_CLI_PATH']]]);
  expect(f.env.size).toBe(0);
  expect(await readFile(socketRecord,'utf8')).toBe('live desktop');
  for(const path of [p.marker,f.agent])await expect(stat(path)).rejects.toMatchObject({code:'ENOENT'});
  const direct=await readFile(p.launcher,'utf8');
  expect(direct).toContain('CODEX_APP_SERVER_USE_LOCAL_DAEMON=1');
  expect(direct).toContain(p.original.slice(p.original.lastIndexOf('\nexec ')));
  expect(direct).not.toMatch(/sidecar|relay|--listen/);
  expect((await stat(p.launcher)).mode&0o777).toBe(0o700);
  const entries=await readdir(f.shared);
  const folder=join(f.shared,entries.find(name=>name.startsWith('retired-codex-'))!);
  expect((await stat(folder)).mode&0o777).toBe(0o700);
  for(const [name,expected] of [['codex',p.original],['com.macbutler.codex-connection.plist',p.plist]]){
    expect(await readFile(join(folder,name),'utf8')).toBe(expected);
    expect((await stat(join(folder,name))).mode&0o777).toBe(0o600);
  }
  expect(JSON.parse(await readFile(join(folder,'codex-connection.json'),'utf8')).mode).toBe('desktop-relay');
  expect(await migrateLegacyCodexLauncher(f.options)).toBe('absent');
  expect(await readdir(f.shared)).toEqual(entries);
  expect(f.writes()).toHaveLength(2);
});

it('also neutralizes the previous checkout relay without needing an active launchctl value',async()=>{
  const f=await fixture(),dir=join(f.home,'old & moved/.local'),old=await f.install(dir);
  await writeFile(old.marker,JSON.stringify({version:1,mode:'desktop-relay'}));
  await writeFile(old.launcher,`#!/bin/sh
if [ -x '/usr/local/bin/node' ] && [ -f '/old/scripts/codex-desktop-relay.mjs' ] && [ -f '/old/node_modules/ws/wrapper.mjs' ]; then
  exec '/usr/local/bin/node' '/old/scripts/codex-desktop-relay.mjs' --data-dir '${dir}' -- "$@"
fi
exec '/Applications/Codex.app/Contents/Resources/codex' "$@"
`);
  const current=await f.install(f.shared,old.launcher);f.env.clear();
  expect(await migrateLegacyCodexLauncher(f.options)).toBe('migrated');
  expect(f.writes()).toHaveLength(1);
  for(const file of [old.launcher,current.launcher])expect(await readFile(file,'utf8')).not.toMatch(/codex-desktop-/);
});

it('can identify a checkout by the exact private login item alone when the environment was cleared',async()=>{
  const f=await fixture(),p=await f.install(join(f.home,'old & moved/.local'));f.env.clear();
  expect(await migrateLegacyCodexLauncher(f.options)).toBe('migrated');
  expect(await readFile(p.launcher,'utf8')).not.toContain('sidecar');
});

it.each(['custom launcher','custom plist','missing marker','foreign marker','symlink','parent symlink','hardlink','permissions','CODEX_CLI_PATH','CODEX_APP_SERVER_FORCE_CLI','CODEX_APP_SERVER_WS_URL'])('preserves ambiguous installations (%s)',async issue=>{
  const f=await fixture(),p=await f.install();
  if(issue==='custom launcher')await writeFile(p.launcher,p.original+'# custom\n');
  if(issue==='custom plist')await writeFile(f.agent,p.plist.replace('<true/>','<false/>'));
  if(issue==='missing marker')await rm(p.marker);
  if(issue==='foreign marker')await writeFile(p.marker,JSON.stringify({version:2,mode:'desktop-relay'}));
  if(issue==='permissions')await chmod(p.marker,0o644);
  if(issue==='hardlink')await link(p.launcher,p.launcher+'.extra');
  if(issue.includes('symlink')){
    const file=issue==='symlink'?p.launcher:dirname(p.launcher);
    await rename(file,file+'.saved');await symlink(file+'.saved',file);
  }
  if(issue.startsWith('CODEX_'))f.env.set(issue,'custom');
  const before=await readFile(p.launcher,'utf8');
  expect(await migrateLegacyCodexLauncher(f.options)).toBe('manual');
  expect(await readFile(p.launcher,'utf8')).toBe(before);
  expect(await stat(f.agent)).toBeTruthy();
  expect(f.writes()).toEqual([]);
});

it('does not unset a replacement selected during bootout',async()=>{
  const f=await fixture();await f.install();
  f.launchctl.mockImplementation(async([action,key])=>{
    if(action==='bootout')f.env.set('CODEX_CLI_PATH','/custom/codex');
    return action==='getenv'?f.env.get(key)??'':'';
  });
  expect(await migrateLegacyCodexLauncher(f.options)).toBe('manual');
  expect(f.writes().flat(2)).not.toContain('unsetenv');
});

test.each(['win32','linux'])('never invokes launchctl on %s',async platform=>{
  const launchctl=vi.fn(async()=>'');
  expect(await migrateLegacyCodexLauncher({platform,launchctl})).toBe('absent');
  expect(launchctl).not.toHaveBeenCalled();
});

it('reuses the backup across launchd failures and resumes when available',async()=>{
  const f=await fixture(),p=await f.install();
  const original=f.launchctl.getMockImplementation()!;
  f.launchctl.mockImplementation(async args=>{
    if(args[0]==='bootout')throw Error('permission denied');
    return original(args);
  });
  for(let attempt=0;attempt<2;attempt++)expect(await migrateLegacyCodexLauncher(f.options)).toBe('manual');
  expect(await readFile(p.launcher,'utf8')).toBe(p.original);
  expect(await readFile(f.agent,'utf8')).toBe(p.plist);
  expect(f.env.get('CODEX_CLI_PATH')).toBe(p.launcher);
  f.launchctl.mockImplementation(original);
  expect(await migrateLegacyCodexLauncher(f.options)).toBe('migrated');
  expect((await readdir(f.shared)).filter(name=>name.startsWith('retired-codex-'))).toHaveLength(1);
});

it('detects a concurrent replacement before writing to a relinked parent',async()=>{
  const f=await fixture(),p=await f.install(),parent=dirname(p.launcher);
  const original=f.launchctl.getMockImplementation()!;
  f.launchctl.mockImplementation(async args=>{
    if(args[0]==='bootout'){
      await rename(parent,parent+'.saved');
      await symlink(parent+'.saved',parent);
    }
    return original(args);
  });
  expect(await migrateLegacyCodexLauncher(f.options)).toBe('manual');
  expect(await readFile(p.launcher,'utf8')).toBe(p.original);
  expect(f.writes().flat(2)).not.toContain('unsetenv');
});

it('finds an isolated checkout by its data directory without any login hook',async()=>{
  const f=await fixture(),dataDir=join(f.home,'checkout/.local/development'),p=await f.install(dataDir);
  await rm(f.agent);f.env.clear();
  expect(await migrateLegacyCodexLauncher({...f.options,dataDir})).toBe('migrated');
  expect(await readFile(p.launcher,'utf8')).not.toContain('sidecar');
  expect(f.writes()).toEqual([]);
});

it('accepts unmodified XML emitted by the historical installer with escaped paths',async()=>{
  const f=await fixture(),kernel=join(f.home,'bin/codex'),dataDir=join(f.home,'path "&<>/.local');
  await mkdir(dirname(kernel));
  await writeFile(kernel,'fixture only',{mode:0o700});
  // No live launchctl, desktop discovery or execution of the staged files.
  const installed=await installConnection({
    home:f.home,dataDir,root:resolve('.'),env:{MAC_BUTLER_CODEX_CLI:kernel},fallback:null,
    readAgentLauncher:()=>'',launchctl:async([action,key,value]:string[])=>{
      if(action==='setenv')f.env.set(key,value);
      return '';
    },
  });
  expect(installed.agent).toBe(f.agent);
  expect(await readFile(f.agent,'utf8')).toContain('&quot;&amp;&lt;&gt;');
  expect(await migrateLegacyCodexLauncher(f.options)).toBe('migrated');
  expect(await readFile(installed.launcher,'utf8')).toContain(`exec '${await realpath(kernel)}' "$@"`);
});

it('accepts group-writable descendants shielded by a private ancestor',async()=>{
  const f=await fixture();await f.install();
  await chmod(join(f.home,'Library'),0o700);
  await chmod(dirname(f.agent),0o775);
  await chmod(dirname(f.shared),0o775);
  expect(await migrateLegacyCodexLauncher(f.options)).toBe('migrated');
  expect(await migrateLegacyCodexLauncher(f.options)).toBe('absent');
});

it('does not trust an exposed group-writable path or warn about already absent files',async()=>{
  const f=await fixture(),p=await f.install();
  await chmod(f.home,0o755);await chmod(join(f.home,'Library'),0o775);
  expect(await migrateLegacyCodexLauncher(f.options)).toBe('manual');
  expect(f.writes()).toEqual([]);
  await rm(f.agent);await rm(p.marker);f.env.clear();
  expect(await migrateLegacyCodexLauncher(f.options)).toBe('absent');
});

it('retires only the exact private login hook if the old checkout was deleted',async()=>{
  const f=await fixture(),dir=join(f.home,'removed/.local'),p=await f.install(dir);
  await rm(dir,{recursive:true});
  expect(await migrateLegacyCodexLauncher(f.options)).toBe('migrated');
  expect(await migrateLegacyCodexLauncher(f.options)).toBe('absent');
  expect(f.env.size).toBe(0);
  await expect(stat(dir)).rejects.toMatchObject({code:'ENOENT'});
  const library=join(f.home,'Library'),backup=(await readdir(library)).find(x=>x.startsWith('retired-codex-'))!;
  expect(await readFile(join(library,backup,'com.macbutler.codex-connection.plist'),'utf8')).toBe(p.plist);
});

it('ignores a stale previous marker after its launcher was deleted',async()=>{
  const f=await fixture(),old=await f.install(join(f.home,'removed/.local'));
  const current=await f.install(f.shared,old.launcher);
  await rm(old.launcher);
  expect(await migrateLegacyCodexLauncher(f.options)).toBe('migrated');
  expect(await readFile(current.launcher,'utf8')).not.toContain('sidecar');
  expect(await migrateLegacyCodexLauncher({...f.options,dataDir:dirname(old.marker)})).toBe('absent');
});

it('leaves unrelated custom CLI settings alone without reporting a failed migration',async()=>{
  const f=await fixture();
  f.env.set('CODEX_CLI_PATH','/opt/users/custom/codex');
  f.env.set('CODEX_APP_SERVER_WS_URL','ws+unix://localhost/custom.sock');
  expect(await migrateLegacyCodexLauncher(f.options)).toBe('absent');
  expect(f.env.size).toBe(2);
  expect(f.writes()).toEqual([]);
});
