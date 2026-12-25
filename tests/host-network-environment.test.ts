import {afterEach,expect,it} from 'vitest';
import {mkdtempSync,mkdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
// @ts-ignore Runtime launcher is exercised as a real Node module.
import {runtimeEnvironment} from '../scripts/release-lib.mjs';

const roots:string[]=[];
afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});
function fixture(origin='https://gateway.example'){
 const root=mkdtempSync(join(tmpdir(),'host-network-'));roots.push(root);
 const dataDir=join(root,'.local/development');mkdirSync(dataDir,{recursive:true,mode:0o700});
 writeFileSync(join(dataDir,'cloud-inbox.json'),JSON.stringify({origin,secret:'s'.repeat(43)}),{mode:0o600});
 return {root,dataDir};
}
function runtime(root:string,env:Record<string,string>){
 return runtimeEnvironment(root,{channel:'development'},env,{platform:'linux',readCodexLauncher:()=>undefined});
}
it('bypasses only local control and the paired gateway while preserving both existing bypass lists and proxy settings',()=>{
 const {root}=fixture();
 const parent={HTTP_PROXY:'http://127.0.0.1:7898',HTTPS_PROXY:'http://127.0.0.1:7898',ALL_PROXY:'socks5h://127.0.0.1:7898',NODE_USE_ENV_PROXY:'1',NO_PROXY:'existing.example',no_proxy:'other.example'};
 const result=runtime(root,parent);
 for(const key of ['NO_PROXY','no_proxy']){
  expect(result[key].split(',')).toEqual(expect.arrayContaining(['existing.example','other.example','localhost','127.0.0.1','::1','gateway.example']));
  expect(result[key].split(',')).not.toContain('*');
 }
 for(const key of ['HTTP_PROXY','HTTPS_PROXY','ALL_PROXY','NODE_USE_ENV_PROXY'])expect(result[key]).toBe(parent[key as keyof typeof parent]);
 expect(parent.NO_PROXY).toBe('existing.example');expect(parent.no_proxy).toBe('other.example');
});
it.each(['https://user:password@gateway.example','https://gateway.example/path','http://gateway.example'])('does not derive proxy policy from an invalid saved origin %s',origin=>{
 const {root}=fixture(origin),result=runtime(root,{});
 expect(result.NO_PROXY.split(',')).not.toContain('gateway.example');
});
it('keeps local control reachable with a stopped inherited proxy without disabling the proxy for external requests',async()=>{
 const {root}=fixture();
 const server=createServer((_req,res)=>res.end('ok'));
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 try{
  const address=server.address();if(!address||typeof address==='string')throw Error('Missing fixture port');
  const env=runtime(root,{...process.env,HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1',http_proxy:'http://127.0.0.1:1',https_proxy:'http://127.0.0.1:1',NODE_USE_ENV_PROXY:'1',NO_PROXY:'',no_proxy:''});
  const script=`const result=[];for(const url of ${JSON.stringify([`http://127.0.0.1:${address.port}/`,'http://external.invalid/'])}){try{result.push((await fetch(url,{signal:AbortSignal.timeout(2000)})).status)}catch(e){result.push(e.cause?.code||e.name)}}console.log(JSON.stringify(result));`;
  const result=await new Promise<{code:number|null;stdout:string;stderr:string}>((resolve,reject)=>{
   const child=spawn(process.execPath,['--input-type=module','-e',script],{env,stdio:['ignore','pipe','pipe']});
   let stdout='',stderr='';child.stdout.on('data',data=>stdout+=data);child.stderr.on('data',data=>stderr+=data);
   child.on('error',reject);child.on('exit',code=>resolve({code,stdout,stderr}));
  });
  expect(result.code,result.stderr).toBe(0);expect(JSON.parse(result.stdout)).toEqual([200,'ECONNREFUSED']);
 }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));}
});
