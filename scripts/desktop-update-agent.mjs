import {existsSync,mkdirSync,lstatSync,writeFileSync,readFileSync,chmodSync,unlinkSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {homedir} from 'node:os';
import {execFileSync,spawnSync} from 'node:child_process';
export function recoveryAgentDefinition(tx,userHome=homedir()){
 if(!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(tx.id)||resolve(tx.directory)!==tx.directory||resolve(tx.dataDir)!==tx.dataDir)throw Error('Invalid recovery agent identity');
 return {Label:'local.mac-butler.update-recovery.'+tx.id,ProgramArguments:[join(tx.directory,'runner/node'),join(tx.directory,'runner/desktop-update.mjs'),'watch',tx.dataDir],RunAtLoad:true,StartInterval:60,ProcessType:'Background',EnvironmentVariables:{HOME:userHome,PATH:'/usr/bin:/bin:/usr/sbin:/sbin'}};
}
function agentPath(tx,userHome){return join(userHome,'Library/LaunchAgents',recoveryAgentDefinition(tx,userHome).Label+'.plist');}
export function installRecoveryAgent(tx,userHome=homedir()){
 const directory=join(userHome,'Library/LaunchAgents');mkdirSync(directory,{recursive:true,mode:0o700});const stat=lstatSync(directory);
 if(!stat.isDirectory()||stat.isSymbolicLink()||stat.mode&0o022||stat.uid!==process.getuid())throw Error('Recovery agent directory is not trusted');
 const file=agentPath(tx,userHome);writeFileSync(file,JSON.stringify(recoveryAgentDefinition(tx,userHome)),{mode:0o600,flag:'wx'});
 try{execFileSync('/usr/bin/plutil',['-convert','xml1',file],{stdio:'ignore'});chmodSync(file,0o600);execFileSync('/bin/launchctl',['bootstrap','gui/'+process.getuid(),file],{stdio:'ignore'});}catch{if(existsSync(file))unlinkSync(file);throw Error('未能启用安装恢复保护，原版本已保留。');}
}
export function removeRecoveryAgent(tx,userHome=homedir()){
 const file=agentPath(tx,userHome);if(!existsSync(file))return;const stat=lstatSync(file);
 if(!stat.isFile()||stat.isSymbolicLink()||stat.uid!==process.getuid()||stat.mode&0o077||stat.size>16384)return;
 const parsed=JSON.parse(execFileSync('/usr/bin/plutil',['-convert','json','-o','-',file],{encoding:'utf8'}));
 const expected=recoveryAgentDefinition(tx,userHome);if(parsed.Label!==expected.Label||JSON.stringify(parsed.ProgramArguments)!==JSON.stringify(expected.ProgramArguments))return;
 unlinkSync(file);spawnSync('/bin/launchctl',['bootout',`gui/${process.getuid()}/${expected.Label}`],{stdio:'ignore'});
}
