import {expect,it} from 'vitest';
import {GptDesktopModeService} from '../src/server/gpt-desktop-mode';
function fixture(options:{platform?:NodeJS.Platform;apply?:boolean;connected?:boolean;registered?:boolean}={}) {
  let native:string|null='work';const opened:string[]=[];
  const service=new GptDesktopModeService({platform:options.platform??'darwin',handlerAvailable:async platform=>options.registered??(platform==='darwin'),
    bridge:{nativeDesktopMode:async()=>{if(options.connected===false)throw Error('disconnected');return native as 'work'|'codex'|null;}},
    launch:async url=>{opened.push(url);if(options.apply!==false)native=url.endsWith('codex')?'codex':'work';},wait:async()=>{}});
  return {service,opened,setMode:(mode:string|null)=>{native=mode;}};
}
it('switches via the native external handler and confirms the host readback, without creating a conversation',async()=>{
 const f=fixture();const before=await f.service.read();expect(before).toMatchObject({mode:'work',canEdit:true,scope:'desktop'});
 const result=await f.service.update({mode:'codex',revision:before.revision});
 expect(result).toMatchObject({status:'updated',view:{mode:'codex',scope:'desktop'}});
 expect(f.opened).toEqual(['codex://new?mode=codex']);
 const restored=await f.service.update({mode:'work',revision:result.view!.revision});
 expect(restored).toMatchObject({status:'updated',view:{mode:'work'}});
});
it('reads desktop-originated changes and rejects a stale mobile choice',async()=>{
 const f=fixture();const before=await f.service.read();f.setMode('codex');
 expect((await f.service.read()).mode).toBe('codex');
 await expect(f.service.update({mode:'work',revision:before.revision})).rejects.toMatchObject({status:409});expect(f.opened).toEqual([]);
});
it('does not claim success or retry when opening is accepted but native mode does not change',async()=>{
 const f=fixture({apply:false});const before=await f.service.read();
 expect(await f.service.update({mode:'codex',revision:before.revision})).toMatchObject({status:'unknown',view:{mode:'work'}});
 expect(f.opened).toHaveLength(1);
});
it('rejects extra fields, arbitrary URLs, unavailable platforms and unknown native states',async()=>{
 const f=fixture();const before=await f.service.read();
 for(const body of [{mode:'chat',revision:before.revision},{mode:'codex',revision:before.revision,url:'https://example.com'}, {mode:'codex'}])await expect(f.service.update(body)).rejects.toThrow();
 expect(f.opened).toEqual([]);
 f.setMode(null);expect(await f.service.read()).toMatchObject({mode:null,canEdit:false});
 await expect(f.service.update({mode:'codex',revision:(await f.service.read()).revision})).rejects.toThrow();
 const linux=fixture({platform:'linux'});expect(await linux.service.read()).toMatchObject({mode:null,canEdit:false});expect(linux.opened).toEqual([]);
 expect(await fixture({connected:false}).service.read()).toMatchObject({mode:null,canEdit:false});
});
it('serializes desktop changes across sessions',async()=>{
 let release!:()=>void;let mode:'work'|'codex'='work';
 const service=new GptDesktopModeService({platform:'darwin',bridge:{nativeDesktopMode:async()=>mode},launch:async()=>{await new Promise<void>(r=>{release=r;});mode='codex';},wait:async()=>{}});
 const before=await service.read();const pending=service.update({mode:'codex',revision:before.revision});
 await expect(service.update({mode:'codex',revision:before.revision})).rejects.toMatchObject({status:409});
 await new Promise(r=>setTimeout(r,0));release();expect(await pending).toMatchObject({status:'updated'});
});
it.each(['linux','win32'] as const)('requires the %s handler and verifies the new mode through the bridge',async platform=>{
 const f=fixture({platform,registered:true});
 const before=await f.service.read();
 expect(before.canEdit).toBe(true);
 expect(await f.service.update({mode:'codex',revision:before.revision})).toMatchObject({status:'updated',view:{mode:'codex'}});
 const disconnected=fixture({platform,registered:true,connected:false});
 expect(await disconnected.service.read()).toMatchObject({mode:null,canEdit:false});
 expect(disconnected.opened).toEqual([]);
});
