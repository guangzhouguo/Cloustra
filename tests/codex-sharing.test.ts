import {afterEach,expect,it,vi} from 'vitest';
import {mkdtempSync,writeFileSync,readFileSync,existsSync,mkdirSync,rmSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {CodexSharing} from '../src/server/codex-sharing.js';
import {LinuxChatGPTMenu,socketPeers} from '../src/server/linux-codex-sharing.js';

const roots:string[]=[];
afterEach(()=>{vi.useRealTimers();for(const dir of roots.splice(0))rmSync(dir,{recursive:true,force:true});});
function fixture(){
 const base=mkdtempSync(join(tmpdir(),'分享 Codex % '));roots.push(base);
 const system=join(base,'system.desktop'),user=join(base,'applications/chatgpt.desktop'),script=join(base,'launch.mjs');
 mkdirSync(join(base,'applications'));writeFileSync(script,'');
 writeFileSync(system,'[Desktop Entry]\nType=Application\nName=ChatGPT\nExec=chatgpt %U\nIcon=chatgpt\nMimeType=x-scheme-handler/codex;\n');
 const menu=new LinuxChatGPTMenu({system,user,script,node:process.execPath});
 return {system,user,menu,base};
}
it('uses the original menu identity only after opt-in and restores it without modifying the system file',async()=>{
 const {system,user,menu}=fixture(),original=readFileSync(system,'utf8');
 expect(await menu.state()).toBe('available');expect(existsSync(user)).toBe(false);
 await menu.set(true);await menu.set(true);
 expect(await menu.state()).toBe('enabled');
 const text=readFileSync(user,'utf8');
 expect(text).toContain('Name=ChatGPT');expect(text).toContain('Icon=chatgpt');
 expect(text).toContain('--shared-codex %U');expect(text).toContain('%%');expect(text).toContain('x-scheme-handler/codex;');
 await menu.set(false);expect(existsSync(user)).toBe(false);expect(readFileSync(system,'utf8')).toBe(original);
});
it('never overwrites user shortcuts, links or a managed entry edited by the user',async()=>{
 const {system,user,menu}=fixture();
 symlinkSync(system,user);expect(await menu.state()).toBe('conflict');await expect(menu.set(true)).rejects.toThrow();rmSync(user);
 await menu.set(true);const edited=readFileSync(user,'utf8')+'# mine\n';writeFileSync(user,edited);
 await expect(menu.set(false)).rejects.toThrow();await expect(menu.set(true)).rejects.toThrow();
 expect(readFileSync(user,'utf8')).toBe(edited);
});
it('does not claim an ordinary ChatGPT is sharing just because it is running',()=>{
 const rows=['u_str ESTAB 0 0 /daemon 101 * 102 users:(("codex",pid=111,fd=1))','u_str ESTAB 0 0 * 102 * 101 users:(("ChatGPT",pid=123,fd=2))'].join('\n');
 expect(socketPeers(rows,'/daemon')).toEqual(new Set([123]));
 expect(socketPeers(rows,'/other').size).toBe(0);
 expect(socketPeers(rows.replace('* 102 * 101','* 102 * 201'),'/daemon').size).toBe(0);
});
function service(){
 const ready={state:'ready' as const,canSend:true,reason:'ok'},missing={state:'unavailable' as const,canSend:false,reason:'down'};
 const status=vi.fn(async():Promise<typeof ready|typeof missing>=>ready);
 const ensure=vi.fn(async()=>{}),recovered=vi.fn();
 const sharing=new CodexSharing({status,ensure,recovered,blocked:()=>false});
 return {sharing,status,ensure,recovered,ready,missing};
}
it('deduplicates manual and automatic connection attempts without restarting a working service',async()=>{
 const {sharing,status,ensure,missing,ready}=service();
 await sharing.connect();expect(ensure).not.toHaveBeenCalled();
 status.mockResolvedValueOnce(missing);
 await Promise.all([sharing.connect(),sharing.connect()]);expect(status).toHaveBeenCalledTimes(3);
 expect(ensure).toHaveBeenCalledOnce();expect(await sharing.connect()).toEqual(ready);sharing.close();
});
it('rechecks after loss, backs off when unavailable and stops polling after recovery or shutdown',async()=>{
 vi.useFakeTimers();
 const {sharing,status,ensure,missing,recovered}=service();
 status.mockResolvedValueOnce(missing).mockResolvedValueOnce(missing);
 sharing.lost();sharing.lost();expect(status).not.toHaveBeenCalled();
 await vi.advanceTimersByTimeAsync(1500);expect(ensure).toHaveBeenCalledOnce();expect(recovered).not.toHaveBeenCalled();
 await vi.advanceTimersByTimeAsync(8000);expect(recovered).toHaveBeenCalledOnce();
 const calls=status.mock.calls.length;sharing.lost();sharing.close();
 await vi.advanceTimersByTimeAsync(120000);expect(status).toHaveBeenCalledTimes(calls);
});
