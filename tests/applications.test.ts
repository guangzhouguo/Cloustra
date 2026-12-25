import { afterEach, describe, expect, it, vi } from 'vitest';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {MacCodexDesktop} from '../src/server/mac-codex-desktop.js';
import { Applications, type SessionSource } from '../src/server/applications.js';
import type { SessionDetail } from '../src/shared/types.js';

function sharedDesktop(){return {codexDesktopBundle:()=>'/Applications/ChatGPT.app',macDesktop:new MacCodexDesktop({inspect:async()=>'shared'})};}
function fixture(transport?:string) {
  const source = (provider:'codex'|'zcode'): SessionSource => ({
    available:()=>true,
    list:vi.fn(async()=>({items:[],total:provider==='codex'?3:5,offset:0,limit:30,scope:provider,observedAt:'now'})),
    read:vi.fn(async id=>({session:{id,provider,title:provider,cwd:'/project'},items:[],coverage:'partial',coverageNote:'fixture',usage:{},observedAt:'now'} as unknown as SessionDetail)),
  });
  const codex=source('codex');const zcode=source('zcode');const launch=vi.fn(async()=>{});
  const apps=new Applications({projectRoot:'/project',platform:'darwin',environment:{HOME:'/nonexistent-test-user',MAC_BUTLER_CODEX_TRANSPORT:transport},sources:{codex,zcode},
    ...sharedDesktop(),codexDesktopArguments:async()=>['--env','CODEX_CLI_PATH=','--env','CODEX_APP_SERVER_USE_LOCAL_DAEMON=1'],launch,exists:()=>true});
  return {apps,codex,zcode,launch};
}
describe('application identity and original session navigation',()=>{
  it('refuses to reveal the retired launcher even with a stale transport setting',async()=>{
    const {apps,launch}=fixture('sidecar');
    await expect(apps.revealCodexLauncher()).rejects.toMatchObject({status:409});
    expect(launch).not.toHaveBeenCalled();
  });
  it('keeps same-named session ids isolated between providers',async()=>{
    const {apps,codex,zcode}=fixture();
    expect((await apps.sessions('zcode',{})).total).toBe(5);
    expect((await apps.session('zcode','same-id')).session.provider).toBe('zcode');
    expect(zcode.read).toHaveBeenCalledWith('same-id',undefined);
    expect(codex.read).not.toHaveBeenCalled();
  });
  it('never substitutes local Codex or DeepSeek for ChatGPT cloud history',async()=>{
    const {apps,codex,zcode}=fixture();
    await expect(apps.sessions('chatgpt',{})).rejects.toThrow(/官方/);
    expect(codex.list).not.toHaveBeenCalled();expect(zcode.list).not.toHaveBeenCalled();
  });
  it('opens a verified Codex UUID with its native route and no prompt',async()=>{
    const {apps,launch}=fixture();const id='01a12024-5c7c-7f71-acc6-6c3019bc917c';
    const result=await apps.openOriginal('codex',id);
    expect(launch).toHaveBeenCalledWith('/usr/bin/open',['-a','/Applications/ChatGPT.app','--env','CODEX_CLI_PATH=','--env','CODEX_APP_SERVER_USE_LOCAL_DAEMON=1',`codex://threads/${id}`]);
    expect(result.exactSession).toBe(true);
    await expect(apps.openOriginal('codex','other?prompt=unwanted')).rejects.toThrow();
    expect(launch).toHaveBeenCalledTimes(1);
  });
  it('launches only the selected fixed native workspace deep-link',async()=>{
    const {apps,launch}=fixture();
    await apps.openDesktop('chatgpt');
    expect(launch).toHaveBeenCalledWith('/usr/bin/open',['-a','/project/.local/Mac Butler.app','macbutler://app/chatgpt']);
    await expect(apps.openDesktop('evil' as never)).rejects.toThrow();
    expect(launch).toHaveBeenCalledTimes(1);
  });
});

const temporary:string[]=[];
afterEach(()=>{for(const dir of temporary.splice(0))rmSync(dir,{recursive:true,force:true});});
function temp(){const dir=mkdtempSync(join(tmpdir(),'butler-applications-'));temporary.push(dir);return dir;}
describe('portable application entrypoints',()=>{
  it('opens the development desktop and its own URL scheme without activating the stable app',async()=>{
    const launch=vi.fn(async()=>{});
    const apps=new Applications({projectRoot:'/developer',platform:'darwin',environment:{MAC_BUTLER_RELEASE_CHANNEL:'development'},sources:{},launch,exists:()=>true});
    await apps.openDesktop('codex');
    expect(launch).toHaveBeenCalledWith('/usr/bin/open',['-a','/developer/.local/云舱 Cloustra·开发版.app','macbutler-dev://app/codex']);
  });
  it('keeps the legacy development bundle usable until it is rebuilt',async()=>{
    const launch=vi.fn(async()=>{}),legacy='/developer/.local/Mac Butler Dev.app';
    const apps=new Applications({projectRoot:'/developer',platform:'darwin',environment:{MAC_BUTLER_RELEASE_CHANNEL:'development'},sources:{},launch,exists:path=>path===legacy});
    await apps.openDesktop('codex');
    expect(launch).toHaveBeenCalledWith('/usr/bin/open',['-a',legacy,'macbutler-dev://app/codex']);
  });
  it('opens the enclosing verified portable app after relocation instead of a nested development app',async()=>{
    const bundle='/Volumes/Work Apps/Renamed Butler.app',projectRoot=bundle+'/Contents/Resources/app';
    const existing=new Set([bundle,bundle+'/Contents/MacOS/MacButler',bundle+'/Contents/Info.plist',projectRoot+'/runtime/bin/node']);
    const launch=vi.fn(async()=>{}),apps=new Applications({projectRoot,platform:'darwin',sources:{},exists:path=>existing.has(path),launch});
    expect(await apps.openDesktop('codex')).toMatchObject({opened:true});
    expect(launch).toHaveBeenCalledWith('/usr/bin/open',['-a',bundle,'macbutler://app/codex']);
  });
  it('rejects an incomplete portable app without falling back to an unrelated parent or nested app',async()=>{
    const projectRoot='/Applications/Incomplete.app/Contents/Resources/app',launch=vi.fn(async()=>{});
    const apps=new Applications({projectRoot,platform:'darwin',sources:{},exists:path=>!path.endsWith('/runtime/bin/node'),launch});
    await expect(apps.openDesktop('codex')).rejects.toMatchObject({status:409});expect(launch).not.toHaveBeenCalled();
  });
  it('does not treat a lookalike resources directory outside an app bundle as a native app',async()=>{
    const projectRoot='/projects/unrelated/Contents/Resources/app',launch=vi.fn(async()=>{});
    const apps=new Applications({projectRoot,platform:'darwin',sources:{},exists:path=>path===projectRoot+'/runtime/bin/node'||path==='/projects/unrelated',launch});
    await expect(apps.openDesktop('codex')).rejects.toMatchObject({status:409});expect(launch).not.toHaveBeenCalled();
  });
  it('discovers an executable Linux Codex CLI without querying or starting it',()=>{
    const dir=temp(),cli=join(dir,'codex');writeFileSync(cli,'fixture, not executable code',{mode:0o700});
    const apps=new Applications({projectRoot:dir,platform:'linux',environment:{PATH:dir,CODEX_HOME:join(dir,'absent')},sources:{}});
    const codex=apps.list().find(app=>app.id==='codex');
    expect(codex).toMatchObject({installed:true,localHistory:false});
    expect(codex?.connectionNote).toContain('共享守护进程');expect(codex?.connectionNote).not.toContain('Codex App');
    expect(apps.list().find(app=>app.id==='zcode')?.installed).toBe(false);
    chmodSync(cli,0o600);expect(apps.list().find(app=>app.id==='codex')?.installed).toBe(false);
  });
  it('recognizes custom executable and readable Linux data directory evidence while ignoring Mac app paths',()=>{
    const dir=temp(),cli=join(dir,'my codex'),home=join(dir,'codex-home');
    writeFileSync(cli,'fixture',{mode:0o700});
    const options={projectRoot:dir,platform:'linux' as const,sources:{},exists:()=>true};
    const apps=new Applications({...options,environment:{PATH:'',CODEX_HOME:home,MAC_BUTLER_CODEX_BIN:cli}});
    expect(apps.list().find(app=>app.id==='codex')?.installed).toBe(true);
    const historyOnly=new Applications({...options,environment:{PATH:'',CODEX_HOME:home}});
    expect(historyOnly.list().find(app=>app.id==='codex')?.installed).toBe(false);
    mkdirSync(home,{mode:0o700});expect(historyOnly.list().find(app=>app.id==='codex')?.installed).toBe(true);
  });
  it('gives Linux terminal and browser instructions without starting any Mac app or extra Codex process',async()=>{
    const {codex,zcode}=fixture(),launch=vi.fn(async()=>{});
    const apps=new Applications({projectRoot:'/project',platform:'linux',environment:{PATH:'',CODEX_HOME:'/missing-fixture'},sources:{codex,zcode},exists:()=>true,launch});
    const id='01a12024-5c7c-7f71-acc6-6c3019bc917c';
    await expect(apps.openOriginal('codex',id)).rejects.toMatchObject({status:409,message:expect.stringContaining(`codex resume ${id}`)});
    expect(codex.read).toHaveBeenCalledWith(id,1);
    await expect(apps.openOriginal('codex','bad?prompt=run')).rejects.toThrow();
    await expect(apps.openOriginal('zcode')).rejects.toMatchObject({status:409});
    await expect(apps.openDesktop('codex')).rejects.toMatchObject({status:409});
    await expect(apps.revealCodexLauncher()).rejects.toMatchObject({status:409,message:expect.stringContaining('共享守护进程')});
    expect(launch).not.toHaveBeenCalled();
  });
});

it('refuses unverified desktop launches even with a legacy launcher installed',async()=>{
 const root=temp(),dataDir=join(root,'private');mkdirSync(join(dataDir,'codex-launch'),{recursive:true});
 writeFileSync(join(dataDir,'codex-connection.json'),JSON.stringify({version:1,mode:'desktop-relay'}),{mode:0o600});
 const launcher=join(dataDir,'codex-launch/codex');writeFileSync(launcher,'#!/bin/sh\nexit 0\n',{mode:0o700});
 const launch=vi.fn(async()=>{});
 const apps=new Applications({projectRoot:root,dataDir,platform:'darwin',environment:{HOME:root,MAC_BUTLER_CODEX_TRANSPORT:'sidecar',CODEX_CLI_PATH:'/old/bundled/codex'},sources:{},exists:()=>true,launch});
 await expect(apps.openOriginal('codex')).rejects.toMatchObject({status:409});
 expect(launch).not.toHaveBeenCalled();
 await apps.openOriginal('zcode');expect(launch).toHaveBeenLastCalledWith('/usr/bin/open',['-a','/Applications/ZCode.app']);
});

it('ignores shared and checkout-specific launchers when opening the verified daemon',async()=>{
 const root=temp(),shared=join(root,'Library/Application Support/Mac Butler/codex-bridge'),legacy=join(root,'legacy');
 for(const directory of [shared,legacy]){mkdirSync(join(directory,'codex-launch'),{recursive:true});writeFileSync(join(directory,'codex-connection.json'),JSON.stringify({version:1,mode:'desktop-relay'}),{mode:0o600});writeFileSync(join(directory,'codex-launch/codex'),'#!/bin/sh\nexit 0',{mode:0o700});}
 const args=['--env','CODEX_CLI_PATH=','--env','CODEX_APP_SERVER_USE_LOCAL_DAEMON=1','--env','CODEX_APP_SERVER_WS_URL=ws+unix://localhost/private/socket:/rpc'];
 const launch=vi.fn(async()=>{}),apps=new Applications({projectRoot:root,dataDir:legacy,platform:'darwin',environment:{HOME:root,MAC_BUTLER_CODEX_TRANSPORT:'sidecar'},sources:{},exists:()=>true,launch,...sharedDesktop(),codexDesktopArguments:async()=>args});
 await apps.openOriginal('codex');
 expect(launch).toHaveBeenCalledWith('/usr/bin/open',['-a','/Applications/ChatGPT.app',...args]);
 await expect(apps.revealCodexLauncher()).rejects.toMatchObject({status:409});
});

it('launches the Mac desktop and opens thread URLs using the same verified arguments', async()=>{
  const launch=vi.fn().mockResolvedValue(undefined);
  const args=['--env','CODEX_CLI_PATH=','--env','CODEX_APP_SERVER_USE_LOCAL_DAEMON=1','--env','CODEX_APP_SERVER_WS_URL=ws+unix://localhost/private/socket:/rpc'];
  const codexDesktopArguments=vi.fn().mockResolvedValue(args);
  const {codex}=fixture();
  const apps=new Applications({platform:'darwin',projectRoot:'/project',sources:{codex},exists:()=>true,launch,...sharedDesktop(),codexDesktopArguments});
  await apps.openOriginal('codex');
  expect(launch).toHaveBeenCalledWith('/usr/bin/open',['-a','/Applications/ChatGPT.app',...args]);
  const id='8dc6950c-28be-4a5a-842a-f8ea34a107a2';
  await apps.openOriginal('codex',id);
  expect(launch).toHaveBeenLastCalledWith('/usr/bin/open',['-a','/Applications/ChatGPT.app',...args,'codex://threads/'+id]);
  codexDesktopArguments.mockRejectedValueOnce(Error('socket changed'));
  await expect(apps.openOriginal('codex')).rejects.toThrow(/socket changed/);
  expect(launch).toHaveBeenCalledTimes(2);
});
