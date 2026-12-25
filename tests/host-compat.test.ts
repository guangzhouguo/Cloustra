import {it,expect,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import {LinuxHostScreen} from '../src/server/host-screen/linux';
import {hostScreenNative} from '../src/server/host-screen/platform';
import {SystemMailVault} from '../src/server/mail/secrets';
import {Applications} from '../src/server/applications';
import {launchCodexLink} from '../src/server/codex-desktop-links';
import {tailscaleExecutable} from '../src/server/mobile-network';
import {openDesktopApp} from '../src/server/desktop-apps';

it('targets the current graphical session and confirms Linux locking by reading back the state',async()=>{
 let locked=false;
 const query=vi.fn(async(args:string[])=>{
  if(args[0]==='show-user')return 'c2';
  if(args[0]==='lock-session'){locked=true;return '';}
  return 'User=1000\nType=wayland\nRemote=no\nActive=yes\nLockedHint='+(locked?'yes':'no');
 });
 const screen=new LinuxHostScreen(query,1000);
 expect(hostScreenNative('linux')).toBeInstanceOf(LinuxHostScreen);
 expect(await screen.inspect()).toMatchObject({platform:'linux',canLock:true,canUnlock:false});
 await expect(screen.run('lock')).resolves.toMatchObject({state:'locked',canLock:false});
 await screen.run('lock');
 expect(query.mock.calls.filter(([args])=>args[0]==='lock-session')).toEqual([[['lock-session','c2']]]);
 for(const action of ['unlock','quick-unlock','remember','wake'] as const)await expect(screen.run(action)).rejects.toThrow();
 await expect(hostScreenNative('win32').run('wake')).rejects.toThrow(/Windows/);
});
it.each(['User=2000','Type=tty','Remote=yes','Active=no','LockedHint=unknown'])('does not lock another or unverified login (%s)',async invalid=>{
 const query=vi.fn(async(args:string[])=>args[0]==='show-user'?'3':'User=1000\nType=x11\nRemote=no\nActive=yes\nLockedHint=no\n'+invalid);
 const screen=new LinuxHostScreen(query,1000);
 expect(await screen.inspect()).toMatchObject({state:'unavailable',canLock:false,canUnlock:false});
 await expect(screen.run('lock')).rejects.toThrow();
 expect(query.mock.calls.flat(2)).not.toContain('lock-session');
});
it('keeps mail credentials out of the catalog, validates records and distinguishes create and replace',async()=>{
 const entries=new Map<string,string>();
 const vault=new SystemMailVault({
  available:async()=>true,read:async id=>entries.get(id)??null,remove:async id=>{entries.delete(id);},
  write:async(id,value,action)=>{if(entries.has(id)!==(action==='replace'))throw Error('private detail');entries.set(id,value);}
 });
 const id=randomUUID(),mail={password:'test'},oauth={oauth:{provider:'google' as const,accessToken:'access',refreshToken:'refresh',expiresAt:100,scope:'email'}};
 await expect(vault.put('other',mail)).rejects.toMatchObject({status:503});
 await expect(vault.replace(id,mail)).rejects.toThrow();
 await vault.put(id,mail);
 await expect(vault.put(id,oauth)).rejects.toMatchObject({status:503});
 expect(await vault.get(id)).toEqual(mail);
 await vault.replace(id,oauth);
 expect(await vault.get(id)).toEqual(oauth);
 entries.set(id,'{"password":"demo","extra":true}');
 await expect(vault.get(id)).rejects.toMatchObject({status:503});
 await vault.remove(id);
 expect(entries.size).toBe(0);
});
it.each(['linux','win32'] as const)('launches only known Codex threads on %s',async platform=>{
 const id=randomUUID(),open=vi.fn(async()=>{}),read=vi.fn(async(key:string)=>{if(key!==id)throw Error('missing');return {} as never;});
 const apps=new Applications({platform,projectRoot:process.cwd(),sources:{codex:{available:()=>true,read,list:async()=>[] as never}},desktopLink:{available:()=>true,open}});
 await expect(apps.openOriginal('codex','not-a-uuid')).rejects.toThrow();
 await expect(apps.openOriginal('codex',randomUUID())).rejects.toThrow('missing');
 expect(open).not.toHaveBeenCalled();
 expect(await apps.openOriginal('codex',id)).toMatchObject({exactSession:true});
 expect(open).toHaveBeenCalledWith('codex://threads/'+id);
 await expect(apps.openOriginal('codex')).resolves.toMatchObject({exactSession:false});
 expect(open).toHaveBeenLastCalledWith('codex://new');
 await expect(launchCodexLink('codex://threads/'+id+'?query=1',platform)).rejects.toThrow();
});
it('selects only platform-specific Tailscale binaries and rejects command-like app names',async()=>{
 expect(tailscaleExecutable('linux',{},()=>true)).toBe('/usr/bin/tailscale');
 expect(tailscaleExecutable('linux',{},()=>false)).toBeUndefined();
 expect(tailscaleExecutable('darwin',{},()=>true)).toContain('/Applications/Tailscale.app/');
 expect(tailscaleExecutable('win32',{ProgramFiles:'D:\\Apps'},()=>true)).toBe('D:\\Apps\\Tailscale\\tailscale.exe');
 expect(tailscaleExecutable('win32',{ProgramFiles:'../invalid'},()=>true)).toBeUndefined();
 for(const value of ['--arg','/tmp/test','a & b','shell:test','a\nb'])await expect(openDesktopApp(value)).rejects.toThrow(/名称/);
});
it('uses paired Wayland or X11 clipboard tools without reading the clipboard during detection',async()=>{
 const {linuxClipboardTools}=await import('../src/server/clipboard');
 expect(linuxClipboardTools({WAYLAND_DISPLAY:'wayland-0'},()=>true)).toMatchObject({read:'/usr/bin/wl-paste',write:'/usr/bin/wl-copy'});
 expect(linuxClipboardTools({WAYLAND_DISPLAY:'wayland-0'},path=>path==='/usr/bin/wl-copy')).toBeUndefined();
 expect(linuxClipboardTools({DISPLAY:':0'},path=>path==='/usr/bin/xclip')).toMatchObject({read:'/usr/bin/xclip',write:'/usr/bin/xclip'});
 expect(linuxClipboardTools({},()=>true)).toBeUndefined();
});
