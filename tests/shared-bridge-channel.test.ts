import {expect,it} from 'vitest';
// @ts-ignore Build tooling is exercised as a real Node module.
import {runtimeEnvironment} from '../scripts/release-lib.mjs';
it('explicit Sidecar discards inherited primary and legacy bridge overrides on every platform',()=>{
 for(const platform of ['darwin','linux']){
  const env=runtimeEnvironment('/fixture/source',{channel:'stable'},{HOME:'/fixture/user',MAC_BUTLER_CODEX_TRANSPORT:'sidecar',MAC_BUTLER_CODEX_BRIDGE_DIR:'/untrusted',MAC_BUTLER_CODEX_LEGACY_BRIDGE_DIR:'/untrusted'},{platform,readCodexLauncher:()=>''});
  expect(env.MAC_BUTLER_CODEX_LEGACY_BRIDGE_DIR).toBeUndefined();
  expect(env.MAC_BUTLER_CODEX_BRIDGE_DIR).toBeUndefined();
 }
});
it('ignores the configured legacy launcher when a desktop shell inherits the real kernel path',()=>{
 const env=runtimeEnvironment('/fixture/source',{channel:'stable'},{HOME:'/fixture/user',MAC_BUTLER_CODEX_TRANSPORT:'sidecar',CODEX_CLI_PATH:'/real/codex',MAC_BUTLER_CODEX_LEGACY_BRIDGE_DIR:'/untrusted'},{platform:'darwin',readCodexLauncher:()=>'/verified/legacy/codex-launch/codex'});
 expect(env.MAC_BUTLER_CODEX_LEGACY_BRIDGE_DIR).toBeUndefined();
 expect(env.CODEX_CLI_PATH).toBe('/real/codex');
});
