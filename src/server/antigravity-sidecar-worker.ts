import {homedir} from 'node:os';
import {agentApiAvailable,runAgentApi} from './antigravity-agentapi.js';
import {listenSidecar} from './antigravity-sidecar.js';

// Only the official host launches this entry point. The selected folder URI
// is supplied by the Antigravity Automations workspace picker.
async function main(){
  if(process.argv[2]!=='--workspace'||!process.argv[3]||!agentApiAvailable())throw Error();
  const close=await listenSidecar(homedir(),process.argv[3],runAgentApi,agentApiAvailable);
  process.once('SIGTERM',close);
  process.once('SIGINT',close);
}
main().catch(()=>{process.exitCode=1;});
