import {expect,it,vi} from 'vitest';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openConnectedDesktop} from './codex-desktop-autostart.mjs';
import {sharedBridgeDirectory} from './codex-connection-paths.mjs';

it('opens the configured original app once using the user relay and leaves an open app alone',()=>{
 const home=mkdtempSync(join(tmpdir(),'cloustra-launch-'));
 try{
  const dir=sharedBridgeDirectory(home),launcher=join(dir,'codex-launch/codex'),bundle=join(home,'ChatGPT.app'),desktop=join(bundle,'Contents/MacOS/ChatGPT');
  mkdirSync(join(dir,'codex-launch'),{recursive:true});mkdirSync(join(bundle,'Contents/MacOS'),{recursive:true});
  writeFileSync(desktop,'fixture',{mode:0o700});writeFileSync(launcher,'fixture',{mode:0o700});
  let effective=launcher,running='';
  const run=vi.fn((cmd,_args)=>cmd==='/bin/launchctl'?effective:cmd==='/bin/ps'?running:'');
  const launch=()=>openConnectedDesktop({home,run,desktops:[{desktop,bundle}]});
  const opens=()=>run.mock.calls.filter(([cmd])=>cmd==='/usr/bin/open');
  launch();expect(opens()).toHaveLength(0);
  writeFileSync(join(dir,'codex-connection.json'),JSON.stringify({version:1,mode:'desktop-relay'}),{mode:0o600});
  effective='/another/launcher';launch();expect(opens()).toHaveLength(0);
  effective=launcher;running=desktop+'\n';launch();expect(opens()).toHaveLength(0);
  running='';launch();expect(opens()).toHaveLength(1);
  expect(opens()[0][1]).toEqual(['-g','-a',bundle,'--env','CODEX_CLI_PATH='+launcher]);
 }finally{rmSync(home,{recursive:true,force:true});}
});
