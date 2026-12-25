import {it,expect} from 'vitest';
import {spawnSync} from 'node:child_process';
import {writeFileSync,mkdirSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {privateTemp} from './helpers/private-temp';
import {windowsCodeSandbox} from '../src/server/orchestration/windows-code-sandbox.js';

it.skipIf(process.platform!=='win32')('runs exact code with network, undeclared files, writes and child processes denied by Windows',()=>{
 const directory=privateTemp(join(tmpdir(),'cloustra-sandbox-test-')),work=join(directory,'work');mkdirSync(work);
 const secret=join(directory,'private.txt');writeFileSync(secret,'PRIVATE-CANARY');
 writeFileSync(join(work,'check.mjs'),`import fs from 'node:fs';import {spawnSync} from 'node:child_process';import net from 'node:net';
const denied=(fn)=>{try{fn();return false;}catch{return true;}};
const read=denied(()=>fs.readFileSync(${JSON.stringify(secret)}));
const write=denied(()=>fs.writeFileSync('check.mjs','changed'));
const child=spawnSync(process.execPath,['-e','console.log("should-not-run")'],{timeout:1000,windowsHide:true,stdio:'ignore'});
const socket=net.connect({host:'1.1.1.1',port:443});
const network=await new Promise(resolve=>{socket.once('connect',()=>resolve(false));socket.once('error',()=>resolve(true));setTimeout(()=>resolve(false),2000).unref();});socket.destroy();
console.log(JSON.stringify({read,write,child:!!child.error,network}));`);
 const sandbox=windowsCodeSandbox(work,['check.mjs'],['check.mjs']);
 try{
  const result=spawnSync(sandbox.command,sandbox.args,{env:sandbox.env,windowsHide:true,encoding:'utf8',timeout:15000});
  expect(result.status,result.stderr+'\n'+result.stdout).toBe(0);
  expect(JSON.parse(result.stdout.trim())).toEqual({read:true,write:true,child:true,network:true});
  expect(readFileSync(secret,'utf8')).toBe('PRIVATE-CANARY');expect(readFileSync(join(work,'check.mjs'),'utf8')).not.toBe('changed');
 }finally{sandbox.cleanup();rmSync(directory,{recursive:true,force:true});}
},30000);
