import {execFileSync} from 'node:child_process';
import {constants,openSync,closeSync,fstatSync,readFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {basename,dirname,isAbsolute,join} from 'node:path';

export const connectionAgent=home=>join(home,'Library/LaunchAgents/com.macbutler.codex-connection.plist');
export const sharedBridgeDirectory=(home=homedir())=>join(home,'Library/Application Support/Mac Butler/codex-bridge');
export function bridgeDirectory(launcher){
 return typeof launcher==='string'&&isAbsolute(launcher)&&!/[\r\n\0]/.test(launcher)&&basename(launcher)==='codex'&&basename(dirname(launcher))==='codex-launch'?dirname(dirname(launcher)):undefined;
}
export function privateFile(path,max=65536){
 let fd;
 try{
  fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  const info=fstatSync(fd);
  if(!info.isFile()||info.nlink!==1||info.size>max||(info.mode&0o077)!==0||info.uid!==process.getuid())throw Error('Codex 连接配置必须是当前用户的私有普通文件。');
  const bytes=readFileSync(fd);if(bytes.length>max)throw Error('Codex 连接配置过大。');return bytes;
 }catch(error){if(error.code==='ENOENT')return null;throw error;}finally{if(fd!==undefined)closeSync(fd);}
}
export function agentLauncher(home=homedir(),run=execFileSync){
 const bytes=privateFile(connectionAgent(home));if(!bytes)return '';
 const value=JSON.parse(run('/usr/bin/plutil',['-convert','json','-o','-','-'],{input:bytes,encoding:'utf8',timeout:2000,maxBuffer:65536,stdio:['pipe','pipe','pipe']}));
 const args=value.ProgramArguments;
 if(value.Label!=='com.macbutler.codex-connection'||!Array.isArray(args)||args.length!==4||args[0]!=='/bin/launchctl'||args[1]!=='setenv'||args[2]!=='CODEX_CLI_PATH'||!bridgeDirectory(args[3]))throw Error('已有其他 Codex 登录启动配置，未覆盖。');
 return args[3];
}
export function configuredLauncher({home=homedir(),run=execFileSync}={}){
 try{const value=run('/bin/launchctl',['getenv','CODEX_CLI_PATH'],{encoding:'utf8',timeout:2000,maxBuffer:8192,stdio:['ignore','pipe','pipe']}).trim();if(value)return value;}catch{}
 return agentLauncher(home,run);
}
export function previousBridgeDirectory(shared){
 const bytes=privateFile(join(shared,'codex-connection.json'),4096);if(!bytes)return undefined;
 const value=JSON.parse(bytes);return value.version===1&&value.mode==='desktop-relay'?bridgeDirectory(value.previousLauncher):undefined;
}
export function managedLauncher(launcher,agent){
 if(!bridgeDirectory(launcher))return false;
 if(launcher===agent)return true; // Validated per-user Mac Butler LaunchAgent, including a moved checkout.
 const bytes=privateFile(launcher);return !!bytes&&/codex-desktop-(?:relay|sidecar)\.mjs/.test(bytes.toString('utf8'));
}

// Normalize old installations without allowing a transport switch on retry.
export function macCodexTransport(env){
 const requested=env.MAC_BUTLER_CODEX_TRANSPORT;
 if(!requested||requested==='daemon'||requested==='sidecar')return 'daemon';
 throw Error('MAC_BUTLER_CODEX_TRANSPORT 仅支持 daemon。');
}
