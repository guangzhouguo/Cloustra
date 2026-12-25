import {afterEach,expect,it} from 'vitest';
import {execFileSync} from 'node:child_process';
import {cpSync,mkdirSync,mkdtempSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
// @ts-ignore Build tooling is exercised as a real Node module.
import {assertDirectArtifacts} from '../scripts/build-portable.mjs';
const roots:string[]=[];
function scratch(){const root=mkdtempSync(join(tmpdir(),'butler-direct-package-'));roots.push(root);return root;}
afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});
const compiled=['server/direct-worker.js','server/direct-worker-port.js','server/direct-config.js','shared/direct-protocol.js','shared/direct-frames.js','shared/private-files.mjs'];
it.each([['darwin','arm64','darwin-arm64'],['darwin','x64','darwin-x64'],['linux','arm64','linux-arm64-gnu'],['linux','x64','linux-x64-gnu'],['win32','x64','win32-x64-msvc'],['win32','arm64','win32-arm64-msvc']])('refuses a %s/%s payload missing direct runtime or license artifacts',(platform,arch,target)=>{
 const root=scratch(),files=[...compiled.map(name=>'dist/server/'+name),'node_modules/node-datachannel/dist/esm/lib/index.mjs','node_modules/node-datachannel/LICENSE',`node_modules/@node-datachannel/${target}/node_datachannel.node`];
 for(const file of files){mkdirSync(dirname(join(root,file)),{recursive:true});writeFileSync(join(root,file),'fixture');}
 expect(assertDirectArtifacts(root,platform,arch)).toBe(`node_modules/@node-datachannel/${target}/node_datachannel.node`);
 for(const file of files){rmSync(join(root,file));expect(()=>assertDirectArtifacts(root,platform,arch),file).toThrow(/Missing direct runtime artifact/);writeFileSync(join(root,file),'fixture');}
});
it('compiled child loads the packaged addon; an absent optional addon disables direct without stopping parent HTTP',()=>{
 const root=scratch();writeFileSync(join(root,'package.json'),'{"type":"module"}');
 execFileSync(process.execPath,['node_modules/typescript/bin/tsc','--ignoreConfig','--target','es2023','--module','NodeNext','--moduleResolution','NodeNext','--skipLibCheck','--types','node','--rootDir','src','--outDir',join(root,'dist/server'),'src/server/direct-worker.ts','src/server/direct-config.ts'],{cwd:resolve('.'),stdio:'pipe'});
 cpSync(resolve('src/shared/private-files.mjs'),join(root,'dist/server/shared/private-files.mjs'));
 mkdirSync(join(root,'node_modules/@node-datachannel'),{recursive:true});
 cpSync(resolve('src/shared/private-files.mjs'), join(root,'dist/server/shared/private-files.mjs'));
 for(const name of ['zod','detect-libc'])symlinkSync(resolve('node_modules',name),join(root,'node_modules',name),process.platform==='win32'?'junction':'dir');
 cpSync(resolve('node_modules/node-datachannel'),join(root,'node_modules/node-datachannel'),{recursive:true});
 cpSync(resolve('node_modules/@node-datachannel'),join(root,'node_modules/@node-datachannel'),{recursive:true});
 const native=assertDirectArtifacts(root,process.platform,process.arch);
 writeFileSync(join(root,'probe.mjs'),`
import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {rmSync} from 'node:fs';
import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';
import {DirectWorkerPort} from './dist/server/server/direct-worker-port.js';
import {readDirectConfigStatus} from './dist/server/server/direct-config.js';
const child=fork(new URL('./dist/server/server/direct-worker.js',import.meta.url),['--direct-worker'],{execArgv:[],env:{PATH:'/usr/bin:/bin',LANG:'C'},stdio:['ignore','ignore','ignore','ipc']});
const code=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>{child.kill();reject(Error('child deadline'));},5000);child.once('error',reject);child.once('exit',code=>{clearTimeout(timer);resolve(code);});child.send({type:'close'});});
assert.equal(code,0,'compiled worker successfully loaded native runtime');
rmSync(new URL('./${native}',import.meta.url));
assert.equal(readDirectConfigStatus(process.cwd()).config,null,'unconfigured host remains disabled');
const server=createServer((_req,res)=>res.end('parent-alive'));await new Promise(r=>server.listen(0,'127.0.0.1',r));
let exits=0;const port=new DirectWorkerPort({onFrame(){},onState(){},onExit(){exits++;}});
try{await assert.rejects(port.open({peerId:randomUUID(),offer:'v=0\\r\\n',stunServers:[]}));await port.close();assert.equal(exits,1);assert.equal(await(await fetch('http://127.0.0.1:'+server.address().port)).text(),'parent-alive');console.log('compiled native loaded; missing addon isolated; disabled default; HTTP alive');}
finally{await port.close();await new Promise(r=>server.close(r));}
 `);
 expect(execFileSync(process.execPath,[join(root,'probe.mjs')],{cwd:root,encoding:'utf8',timeout:15000})).toContain('compiled native loaded; missing addon isolated; disabled default; HTTP alive');
},25000);
