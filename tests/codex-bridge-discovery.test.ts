import {afterEach,expect,it,vi} from 'vitest';
import {mkdtempSync,rmSync,mkdirSync,writeFileSync,chmodSync,symlinkSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
// @ts-ignore JS launch tooling is exercised without starting a service.
import {runtimeEnvironment} from '../scripts/release-lib.mjs';

const roots:string[]=[];
function fixture(){const root=mkdtempSync(join(tmpdir(),'butler-bridge-discovery-'));roots.push(root);return root;}
afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});
const launcher='/fixture/user/Library/Application Support/Mac Butler/codex-launch/codex';
const base={HOME:'/fixture/user',MAC_BUTLER_CODEX_TRANSPORT:'sidecar'};
it.each(['stable','development'])('uses daemon on %s without discovering the legacy relay',channel=>{
 const readCodexLauncher=vi.fn(()=>launcher);
 const env=runtimeEnvironment(fixture(),{channel},{HOME:'/fixture/user',CODEX_CLI_PATH:launcher,MAC_BUTLER_CODEX_LEGACY_BRIDGE_DIR:'/stale'},{platform:'darwin',readCodexLauncher});
 expect(env.MAC_BUTLER_CODEX_TRANSPORT).toBe('daemon');
 expect(env.MAC_BUTLER_CODEX_LEGACY_BRIDGE_DIR).toBeUndefined();
 expect(env.CODEX_CLI_PATH).toBeUndefined();
 expect(readCodexLauncher).not.toHaveBeenCalled();
});

it.each([undefined,launcher,'/usr/local/bin/codex'])('retiring Sidecar only clears managed launchers (%s)',inherited=>{
 const readCodexLauncher=vi.fn(()=>launcher);
 const env=runtimeEnvironment(fixture(),{channel:'development'},{...base,CODEX_CLI_PATH:inherited},{platform:'darwin',readCodexLauncher});
 expect(env.MAC_BUTLER_CODEX_TRANSPORT).toBe('daemon');
 expect(env.MAC_BUTLER_CODEX_BRIDGE_DIR).toBeUndefined();
 expect(env.MAC_BUTLER_CODEX_LEGACY_BRIDGE_DIR).toBeUndefined();
 expect(env.CODEX_CLI_PATH).toBe(inherited===launcher?undefined:inherited);
 expect(readCodexLauncher).not.toHaveBeenCalled();
});
// @ts-ignore native launch tooling
import {configuredLauncher,connectionAgent} from '../scripts/codex-connection-paths.mjs';
it('falls back to a private LaunchAgent when launchctl getenv is empty',()=>{
 const home=fixture(),file=connectionAgent(home);mkdirSync(join(home,'Library/LaunchAgents'),{recursive:true});writeFileSync(file,'private plist',{mode:0o600});
 const run=vi.fn((command:string)=>command==='/bin/launchctl'?'':JSON.stringify({Label:'com.macbutler.codex-connection',ProgramArguments:['/bin/launchctl','setenv','CODEX_CLI_PATH',launcher]}));
 expect(configuredLauncher({home,run})).toBe(launcher);expect(run).toHaveBeenCalledTimes(2);
 chmodSync(file,0o644);expect(()=>configuredLauncher({home,run})).toThrow(/私有/);
 rmSync(file);symlinkSync(join(home,'absent'),file);expect(()=>configuredLauncher({home,run})).toThrow();
});
it('ignores the previous live directory after the global launcher has migrated',()=>{
 const home=fixture(),directory=join(home,'Library/Application Support/Mac Butler/codex-bridge');mkdirSync(directory,{recursive:true});
 writeFileSync(join(directory,'codex-connection.json'),JSON.stringify({version:1,mode:'desktop-relay',previousLauncher:launcher}),{mode:0o600});
 const env=runtimeEnvironment(fixture(),{channel:'development'},{...base,HOME:home,CODEX_CLI_PATH:join(directory,'codex-launch/codex')},{platform:'darwin'});
 expect(env.MAC_BUTLER_CODEX_LEGACY_BRIDGE_DIR).toBeUndefined();
});
