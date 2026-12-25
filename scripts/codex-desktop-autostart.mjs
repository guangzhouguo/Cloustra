import {execFileSync} from 'node:child_process';
import {accessSync,constants} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {configuredLauncher,privateFile,sharedBridgeDirectory} from './codex-connection-paths.mjs';
import {desktopCandidates,usableExecutable} from './codex-discovery.mjs';

export function openConnectedDesktop({home=homedir(),run=execFileSync,desktops=desktopCandidates(home)}={}){
 const directory=sharedBridgeDirectory(home),marker=privateFile(join(directory,'codex-connection.json'),4096);
 if(!marker)return;
 const config=JSON.parse(marker);
 if(config.version!==1||config.mode!=='desktop-relay')return;
 const launcher=join(directory,'codex-launch/codex');
 if(configuredLauncher({home,run})!==launcher||!privateFile(launcher))return;
 accessSync(launcher,constants.X_OK);
 const app=desktops.find(({desktop})=>usableExecutable(desktop));
 if(!app)return;
 const processes=run('/bin/ps',['-U',String(process.getuid()),'-x','-o','comm='],{encoding:'utf8',timeout:3000,maxBuffer:1024*1024}).split('\n').map(line=>line.trim());
 if(desktops.some(({desktop})=>processes.includes(desktop)))return;
 run('/usr/bin/open',['-g','-a',app.bundle,'--env','CODEX_CLI_PATH='+launcher],{timeout:10000,stdio:'ignore'});
}
