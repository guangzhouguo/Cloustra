import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

// The compiled entry ships with the host. No writes to Codex settings, user
// projects or global tool lists. Missing components do not block a session.
const entry=fileURLToPath(new URL('./guide-stdio.js',import.meta.url));
export const bundledGuideEntry=existsSync(entry)?entry:undefined;

export function codexGuideConfig(path:string){
 return {
  'mcp_servers.cloustra_guide.command':process.execPath,
  'mcp_servers.cloustra_guide.args':[path],
  'mcp_servers.cloustra_guide.enabled':true,
  'mcp_servers.cloustra_guide.required':false,
  'mcp_servers.cloustra_guide.enabled_tools':['cloustra_help'],
  // Keep the glossary description in the direct tool list. The native
  // submission queue has no separate field for per-turn application context.
  'mcp_servers.cloustra_guide.omit_tools_from':['deferred','code_mode'],
  'mcp_servers.cloustra_guide.startup_timeout_sec':3,
  'mcp_servers.cloustra_guide.tool_timeout_sec':5,
 };
}
