import {afterEach,expect,it} from 'vitest';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync,realpathSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {resolveCodexReceiver,receiverLaunch} from '../src/server/brain-inference/receiver';

const roots:string[]=[];
afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});
function fixture(edition:string){
 const root=mkdtempSync(join(tmpdir(),'receiver-edition-'));roots.push(root);
 const directory=join(root,'server'),home=join(root,'codex-home'),bin=join(home,'packages/app-server-daemon/current/bin');
 mkdirSync(directory);mkdirSync(bin,{recursive:true});
 writeFileSync(join(directory,'receiver-edition.json'),JSON.stringify({edition}));
 const program=(dir:string,name:string)=>{
  const path=join(dir,name+(process.platform==='win32'?'.exe':''));
  writeFileSync(path,'native executable fixture',{mode:0o755});
  return realpathSync(path);
 };
 const installed=program(root,'codex');
 return {directory,home,bin,program,installed,resolve:()=>resolveCodexReceiver(directory,home,installed,{})};
}
it('selects a managed CLI on Lite, honors explicit installation, and never searches the working directory',()=>{
 const f=fixture('lite');
 expect(f.resolve()).toEqual({kind:'cli',executable:f.installed});
 expect(resolveCodexReceiver(f.directory,f.home,'codex',{})).toBeNull();
 const managed=f.program(f.bin,'codex');
 f.program(f.bin,'codex-code-mode-host');
 expect(f.resolve()).toEqual({kind:'cli',executable:managed});
 expect(resolveCodexReceiver(f.directory,f.home,f.installed,{MAC_BUTLER_CODEX_CLI:f.installed})?.executable).toBe(f.installed);
 f.program(f.directory,'cloustra-codex-body');
 expect(f.resolve()).toBeNull();
});
it('full requires the bundled pair and does not substitute a personal engine on damage',()=>{
 const f=fixture('full');
 expect(f.resolve()).toBeNull();
 f.program(f.directory,'cloustra-codex-body');
 writeFileSync(join(f.directory,'body-build-info.json'),'{}');
 expect(f.resolve()).toBeNull();
 f.program(f.directory,'codex-code-mode-host');
 const engine=f.resolve()!;
 expect(engine.kind).toBe('app-server');
 expect(receiverLaunch(engine,['app-server','--listen','stdio://']).args).toEqual(['--listen','stdio://']);
});
it('refuses malformed or missing edition markers and missing Lite installations',()=>{
 const f=fixture('lite');
 expect(resolveCodexReceiver(f.directory,f.home,null,{})).toBeNull();
 const marker=join(f.directory,'receiver-edition.json');
 writeFileSync(marker,'{');
 expect(f.resolve()).toBeNull();
 rmSync(marker);
 expect(f.resolve()).toBeNull();
});
