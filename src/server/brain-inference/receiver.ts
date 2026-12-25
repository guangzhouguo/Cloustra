import {accessSync,constants,existsSync,readFileSync,realpathSync,statSync} from 'node:fs';
import {dirname,isAbsolute,join} from 'node:path';

export type CodexReceiver={kind:'cli'|'app-server';executable:string};

function executable(path:string){
 if(!isAbsolute(path))return null;
 try{
  const resolved=realpathSync(path);
  accessSync(resolved,constants.X_OK);
  const stat=statSync(resolved);
  return stat.isFile()&&stat.size>0?resolved:null;
 }catch{return null;}
}

/** Resolve once per turn. An incomplete bundled install must not silently
 * switch to another engine. Only an explicitly sealed Lite build uses a CLI. */
export function resolveCodexReceiver(directory:string,home:string,installed:string|null,env=process.env):CodexReceiver|null{
 const suffix=process.platform==='win32'?'.exe':'';
 const body=join(directory,'cloustra-codex-body'+suffix),helper='codex-code-mode-host'+suffix;
 let edition:unknown;
 try{edition=JSON.parse(readFileSync(join(directory,'receiver-edition.json'),'utf8')).edition;}catch{return null;}
 if(edition==='full'){
  if(!existsSync(join(directory,'body-build-info.json'))||!executable(body)||!executable(join(directory,helper)))return null;
  return {kind:'app-server',executable:body};
 }
 if(edition!=='lite'||[body,join(directory,helper),join(directory,'body-build-info.json')].some(existsSync))return null;
 // Prefer the desktop-managed package. Use the host discovery result for
 // standalone, Windows Store and explicitly configured CLI installations.
 if(!env.MAC_BUTLER_CODEX_CLI&&!env.MAC_BUTLER_CODEX_BIN){
  const managed=executable(join(home,'packages/app-server-daemon/current/bin','codex'+suffix));
  if(managed&&executable(join(dirname(managed),helper)))return {kind:'cli',executable:managed};
 }
 const cli=installed&&executable(installed);
 return cli?{kind:'cli',executable:cli}:null;
}

export function receiverLaunch(receiver:CodexReceiver,args:string[]){
 if(args[0]!=='app-server')throw Error('Expected a controlled app-server launch.');
 return {executable:()=>receiver.executable,args:receiver.kind==='cli'?args:args.slice(1)};
}
