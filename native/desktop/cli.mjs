#!/usr/bin/env node
import {connect} from 'node:net';
import {readFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join} from 'node:path';
const [command='status',id]=process.argv.slice(2);
if(!['status','tabs','read'].includes(command)||command==='read'&&!id){console.error('Usage: butler-browser status | tabs | read <tab-id>');process.exit(2);}
try{
 const appData=process.platform==='win32'?process.env.APPDATA||join(homedir(),'AppData','Roaming'):
  process.platform==='darwin'?join(homedir(),'Library','Application Support'):process.env.XDG_CONFIG_HOME||join(homedir(),'.config');
 const directory=process.env.BUTLER_BROWSER_PROFILE??join(appData,process.platform==='win32'?(await import('./windows-product.mjs')).windowsProduct('development').name:'Butler Browser Dev');
 const config=JSON.parse(await readFile(join(directory,'control.json'),'utf8'));
 const socket=connect(config.path);socket.setTimeout(10000,()=>socket.destroy(Error('读取超时')));
 socket.on('connect',()=>socket.write(JSON.stringify({token:config.token,command,id})+'\n'));
 let data='';socket.on('data',part=>{data+=part;if(data.length>1024*1024)socket.destroy(Error('Response too large'));});
 socket.on('error',e=>{console.error(e.message);process.exitCode=1;});
 socket.on('end',()=>{try{const value=JSON.parse(data);console.log(JSON.stringify(value,null,2));if(value.error)process.exitCode=1;}catch{console.error('Invalid response');process.exitCode=1;}});
}catch{console.error('请先打开云舱浏览器桌面版。');process.exitCode=1;}
