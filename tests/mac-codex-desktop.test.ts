import {describe,expect,it,vi} from 'vitest';
import {MacCodexDesktop} from '../src/server/mac-codex-desktop.js';
import type {MacPeerState} from '../src/server/mac-codex-peers.js';
import {Applications} from '../src/server/applications.js';
import {capabilityReport} from '../src/server/host-capabilities.js';

function fixture(states:MacPeerState[]) {
  const inspect=vi.fn(async()=>states.length>1?states.shift()!:states[0]);
  const desktop=new MacCodexDesktop({inspect,pause:async()=>{}});
  const launch=vi.fn(async()=>{});
  const apps=new Applications({projectRoot:'/project',platform:'darwin',sources:{codex:{
    available:()=>true,list:vi.fn(),read:vi.fn()
  }},exists:()=>true,launch,codexDesktopBundle:()=>'/Users/test/Applications/ChatGPT.app',
    codexDesktopArguments:async()=>['--env','CODEX_APP_SERVER_USE_LOCAL_DAEMON=1'],macDesktop:desktop});
  return {desktop,apps,launch,inspect};
}
const path='/Applications/ChatGPT.app/Contents/MacOS/ChatGPT';
describe('Mac desktop and daemon identity',()=>{
  it('checks the existing desktop on startup without launching a second client',async()=>{
    const {apps,inspect,launch}=fixture(['shared']);
    await apps.openSharedDesktopIfClosed();
    expect(inspect).toHaveBeenCalledOnce();expect(launch).not.toHaveBeenCalled();
  });
  it.each(['sidecar','separate','unknown'] as const)('rejects %s without forwarding a thread URL or starting another process',async state=>{
    const {apps,launch}=fixture([state]);
    await expect(apps.openSharedDesktopIfClosed()).rejects.toMatchObject({status:409});
    await expect(apps.openOriginal('codex')).rejects.toMatchObject({status:409});
    expect(launch).not.toHaveBeenCalled();
  });
  it('waits for a new helper to attach and never retries open',async()=>{
    const {apps,inspect,launch}=fixture(['closed','closed','separate','shared']);
    await apps.openSharedDesktopIfClosed();
    expect(inspect).toHaveBeenCalledTimes(4);expect(launch).toHaveBeenCalledOnce();
  });
  it('does not report successful open on a mismatched post-launch socket',async()=>{
    const {apps,launch}=fixture(['closed','sidecar']);
    await expect(apps.openOriginal('codex')).rejects.toThrow(/Sidecar/);
    expect(launch).toHaveBeenCalledOnce();
  });
  const thread='01a12024-5c7c-7f71-acc6-6c3019bc917c';
  it('does not send the thread to a mismatched cold start',async()=>{
    const {apps,launch}=fixture(['closed','sidecar']);
    await expect(apps.openOriginal('codex',thread)).rejects.toMatchObject({status:409});
    expect(launch).toHaveBeenCalledOnce();
    expect(JSON.stringify(launch.mock.calls)).not.toContain(thread);
  });
  it('delivers a thread once to the discovered bundle after a successful cold start',async()=>{
    const {apps,launch}=fixture(['closed','separate','shared']);
    await apps.openOriginal('codex',thread);
    const args=['-a','/Users/test/Applications/ChatGPT.app','--env','CODEX_APP_SERVER_USE_LOCAL_DAEMON=1'];
    expect(launch.mock.calls).toEqual([['/usr/bin/open',args],['/usr/bin/open',[...args,'codex://threads/'+thread]]]);
  });
  it('keeps the host connection independent, never reports the split pair as ready',async()=>{
    const {desktop}=fixture(['sidecar']);
    const report=capabilityReport({setup:{observedAt:'',archived:0,installation:{desktop:path,bundle:null,executable:'/codex'},automatic:{state:'prepared',message:''}},
      bridge:{state:'ready',canSend:true,reason:'ok'},applications:[],credentialConfigured:true,cloud:'online',paint:false,connection:await desktop.info(true)});
    expect(report.codexConnection?.desktop).toBe('unconfirmed');
    expect(report.codexConnection?.mac?.hostConnected).toBe(true);
    expect(report.readiness?.steps[0]).toMatchObject({state:'pending',action:'open-codex'});
    expect(report.readiness?.steps[0].detail).toContain('Sidecar');
    expect(report.features.find(f=>f.id==='codex-send')?.state).toBe('partial');
  });
});
