import {spawn} from 'node:child_process';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {assertRuntimeBuilds,runtimeEnvironment} from './release-lib.mjs';
const root=dirname(dirname(fileURLToPath(import.meta.url)));
try{
 const action=process.argv[2]??'start';
 if(!['start','dev'].includes(action))throw Error('Usage: run-channel.mjs start|dev');
 const release=assertRuntimeBuilds(root);
 if(action==='dev'&&release.channel!=='development')throw Error('请先 npm run build，开发模式不能运行稳定构建');
 const env=runtimeEnvironment(root,release);
 const child=action==='dev'?spawn(process.execPath,[join(root,'node_modules/tsx/dist/cli.mjs'),'watch','src/server/index.ts'],{cwd:root,env,stdio:'inherit'}):spawn(process.execPath,[join(root,'dist/server/server/index.js')],{cwd:root,env,stdio:'inherit'});
 for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>child.kill(signal));
 child.on('error',error=>{console.error(error.message);process.exitCode=1;});
 child.on('exit',(code,signal)=>{process.exitCode=code??(signal==='SIGINT'?130:1);});
 console.log(`${release.channel==='development'?'开发版':'稳定版'} · http://127.0.0.1:${env.MAC_BUTLER_PORT??4317}`);
}catch(error){console.error(error.message);process.exitCode=1;}
