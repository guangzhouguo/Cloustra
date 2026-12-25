import {expect,it} from 'vitest';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {createServer} from 'node:net';
import {codeTestSandboxCommand} from '../src/server/orchestration/code-sandbox';

it.skipIf(process.platform!=='linux')('runs exact-file checks while denying host files, writes, child processes and host loopback',async()=>{
 const directory=realpathSync(mkdtempSync(join(tmpdir(),'code-linux-'))),root=join(directory,'task'),privateFile=join(directory,'private.txt');
 mkdirSync(root);writeFileSync(privateFile,'synthetic private value');writeFileSync(join(root,'undeclared.txt'),'not in contract');
 const server=createServer(socket=>socket.end());await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 try{
  const port=(server.address() as {port:number}).port;
  writeFileSync(join(root,'check.mjs'),`
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {createConnection} from 'node:net';
for(const file of ${JSON.stringify([privateFile,join(root,'undeclared.txt')])})assert.throws(()=>readFileSync(file));
assert.throws(()=>writeFileSync('check.mjs','changed'));
assert.throws(()=>spawnSync(process.execPath,['-e','process.exit(0)']));
const outcome=await new Promise(resolve=>{const socket=createConnection({host:'127.0.0.1',port:${port}});socket.once('connect',()=>{socket.destroy();resolve('connected');});socket.once('error',()=>resolve('denied'));socket.setTimeout(2000,()=>{socket.destroy();resolve('timeout');});});
assert.equal(outcome,'denied');console.log('isolated');
`);
  const command=codeTestSandboxCommand(root,['check.mjs'],['check.mjs'],'');
  const result=spawnSync(command.command,command.args,{env:{PATH:'/usr/bin:/bin',HOME:'/nonexistent'},encoding:'utf8',timeout:10000});
  expect(result.status,result.stderr).toBe(0);expect(result.stdout).toContain('isolated');
  expect(readFileSync(privateFile,'utf8')).toBe('synthetic private value');
 }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));rmSync(directory,{recursive:true,force:true});}
});

it.skipIf(process.platform!=='linux')('runs real TypeScript and threaded Vitest against read-only project files and dependencies',()=>{
 const root=realpathSync(mkdtempSync(join(tmpdir(),'code-linux-project-'))),temp=join(root,'.butler-check');
 const dependencies=realpathSync(resolve('node_modules'));
 const files={
  'package.json':'{"type":"module"}',
  'tsconfig.json':'{"compilerOptions":{"target":"ES2022","module":"NodeNext","moduleResolution":"NodeNext","types":[]},"include":["src"]}',
  'src/value.ts':'export const add=(a:number,b:number)=>a+b;',
  'tests/value.test.ts':"import {expect,it} from 'vitest';import {add} from '../src/value';it('adds',()=>expect(add(2,3)).toBe(5));",
  'vitest.config.ts':"export default {cacheDir:'.local/test-vite-cache',test:{pool:'threads',maxWorkers:2}};",
 };
 try{
  for(const [file,text] of Object.entries(files)){mkdirSync(join(root,file,'..'),{recursive:true});writeFileSync(join(root,file),text);}
  mkdirSync(temp);mkdirSync(join(root,'.local/test-vite-cache'),{recursive:true});
  for(const args of [[join(dependencies,'typescript/bin/tsc'),'--noEmit','--project','tsconfig.json'],[join(dependencies,'vitest/vitest.mjs'),'run','--configLoader','runner','tests/value.test.ts']]){
   const command=codeTestSandboxCommand(root,Object.keys(files),args,'',{dependencies,temp});
   const result=spawnSync(command.command,command.args,{env:{PATH:'/usr/bin:/bin',HOME:temp,TMPDIR:temp,CI:'1'},encoding:'utf8',timeout:30000});
   expect(result.status,result.stdout+result.stderr).toBe(0);
  }
  for(const [file,text] of Object.entries(files))expect(readFileSync(join(root,file),'utf8')).toBe(text);
 }finally{rmSync(root,{recursive:true,force:true});}
},40000);
