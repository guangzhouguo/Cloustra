import {linuxCodexEnvironment} from './agent-workbench/runtime.js';
import {humanBrowserUpstream} from './browser/upstream.js';

/** A desktop launch can have GNOME proxy settings but no shell proxy variables.
 * Read them once for the child and connected browser without rerouting the host service. */
export async function desktopNetworkSettings(env=process.env,platform=process.platform,setting?:Parameters<typeof linuxCodexEnvironment>[2]){
  const codexEnv=await linuxCodexEnvironment(env,platform,setting);
  return {codexEnv,browserUpstream:humanBrowserUpstream({env:codexEnv,platform})};
}
