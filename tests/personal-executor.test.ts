import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {EventEmitter} from 'node:events';
import {existsSync,readFileSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {executePersonal} from '../src/server/credential-vault/personal-executor.js';
import type {CredentialRecord} from '../src/shared/credential-vault.js';

const fixtures=vi.hoisted(()=>({
 request:vi.fn(),openSsh:vi.fn(),connect:vi.fn(),exec:vi.fn(),end:vi.fn(),knownHosts:vi.fn(),
 platform:process.platform,
}));
// Exercise the private FIFO and askpass script, never start an SSH client.
vi.mock('node:child_process',async original=>{
 const actual=await original<typeof import('node:child_process')>();
 return {...actual,execFile:fixtures.openSsh,spawn:()=>{throw Error('Unexpected helper');}};
});
vi.mock('node:fs',async original=>{
 const actual=await original<typeof import('node:fs')>();
 return {...actual,readFileSync:fixtures.knownHosts};
});
vi.mock('node:module',()=>({createRequire:()=>()=>({
 Client:class extends EventEmitter {connect=fixtures.connect;exec=fixtures.exec;end=fixtures.end;},
})}));
const common={id:'00000000-0000-4000-8000-000000000001',name:'Test',purpose:'Fixture',agentEnabled:true,
 delegationOnly:true as const,updatedAt:new Date(0).toISOString(),password:'synthetic/secret'};
const ssh:CredentialRecord={...common,kind:'ssh',host:'server.invalid',account:'tester',port:2222};
const command={kind:'ssh',command:'fixture only'} as const;
const github:CredentialRecord={...common,kind:'api',provider:'github',resource:'owner/repo'};
const issues={kind:'api',operation:'github-issues'} as const;
const models={kind:'api',operation:'deepseek-models'} as const;
const platform=(value:NodeJS.Platform)=>Object.defineProperty(process,'platform',{value});
beforeEach(()=>{vi.stubGlobal('fetch',fixtures.request);});
afterEach(()=>{platform(fixtures.platform);vi.unstubAllGlobals();vi.resetAllMocks();vi.useRealTimers();});

it('rejects disabled, malformed and mismatched records or operations before connecting',async()=>{
 for(const record of [{...ssh,agentEnabled:false},{...ssh,host:'-invalid'},{...ssh,password:'invalid\nline'},github]){
  await expect(executePersonal(record,command)).rejects.toThrow();
 }
 for(const operation of [{...command,command:'x'.repeat(8193)},{...command,command:'bad\0command'},{...command,host:'other.invalid'},issues]){
  await expect(executePersonal(ssh,operation)).rejects.toThrow();
 }
 await expect(executePersonal(github,models)).rejects.toThrow();
 await expect(executePersonal({...github,resource:'owner/..'},issues)).rejects.toThrow();
 const extra={...issues,url:'https://other.invalid'};
 await expect(executePersonal(github,extra)).rejects.toThrow();
 expect(fixtures.request).not.toHaveBeenCalled();
 expect(fixtures.openSsh).not.toHaveBeenCalled();
 expect(fixtures.knownHosts).not.toHaveBeenCalled();
});

it('makes only the requested read and hides literal and JSON-escaped credential echoes',async()=>{
 fixtures.request.mockResolvedValueOnce(new Response('{"a":"synthetic\\/secret","b":"synthetic/secret"}'))
  .mockResolvedValueOnce(new Response('ok'));
 await expect(executePersonal(github,issues)).resolves.toEqual({ok:true,status:200,body:'{"a":"[凭据已隐藏]","b":"[凭据已隐藏]"}'});
 await expect(executePersonal({...common,kind:'api',provider:'deepseek'},models)).resolves.toEqual({ok:true,status:200,body:'ok'});
 expect(fixtures.request).toHaveBeenCalledTimes(2);
 for(const [index,url] of ['https://api.github.com/repos/owner/repo/issues','https://api.deepseek.com/models'].entries()){
  expect(fixtures.request).toHaveBeenNthCalledWith(index+1,url,expect.objectContaining({method:'GET',credentials:'omit',redirect:'error',
   headers:expect.objectContaining({Authorization:'Bearer '+common.password})}));
 }
 expect(readFileSync).not.toHaveBeenCalled();
});

it('drops oversized bodies and transport diagnostics without retrying',async()=>{
 fixtures.request.mockResolvedValueOnce(new Response('x'.repeat(262145))).mockRejectedValueOnce(Error(common.password));
 await expect(executePersonal(github,issues)).rejects.toThrow();
 await expect(executePersonal(github,issues)).rejects.not.toThrow(common.password);
 expect(fixtures.request).toHaveBeenCalledTimes(2);
});

it.skipIf(!['darwin','linux'].includes(fixtures.platform))('uses one private password pipe and strict host verification, then removes the pipe',async()=>{
 let directory='',answers:number[]=[];
 fixtures.openSsh.mockImplementationOnce((_program,_args,{env},callback)=>{
  directory=env.CLOUSTRA_SSH_PRIVATE;
  const ask=(prompt:string)=>execFileSync(env.SSH_ASKPASS,[prompt],{env,encoding:'utf8',timeout:1000,stdio:['ignore','pipe','ignore']});
  const checked=(prompt:string)=>{try{return ask(prompt);}catch{return undefined;}};
  const first=checked('Continue connecting?'),second=checked("tester's password:"),third=checked('Password:');
  answers=[statSync(directory).mode&0o777,Number(statSync(join(directory,'password.pipe')).isFIFO()),
   Number(first===undefined&&second===common.password&&third===undefined)];
  callback(null,second,second);
  return {};
 });
 const result=await executePersonal(ssh,command);
 expect(answers).toEqual([0o700,1,1]);
 expect(existsSync(directory)).toBe(false);
 expect(fixtures.openSsh).toHaveBeenCalledTimes(1);
 const [program,args,options]=fixtures.openSsh.mock.calls[0];
 expect(program).toBe('/usr/bin/ssh');
 expect(args.slice(0,2)).toEqual(['-F','/dev/null']);
 expect(args).toEqual(expect.arrayContaining(['StrictHostKeyChecking=yes','ControlPath=none','ConnectionAttempts=1','NumberOfPasswordPrompts=1']));
 expect(args.slice(-7)).toEqual(['-p','2222','-l',ssh.account,'--',ssh.host,command.command]);
 expect(JSON.stringify([args,options.env])).not.toContain(common.password);
 expect(result).toMatchObject({ok:true,stdout:'[密码已隐藏]',stderr:'[密码已隐藏]'});
});

it.skipIf(!['darwin','linux'].includes(fixtures.platform))('suppresses partial output on overflow or uncertain SSH status and cleans up on launch failure',async()=>{
 fixtures.openSsh.mockImplementationOnce((_p,_a,_o,callback)=>{callback(null,'x'.repeat(65535),'xx');return {};})
  .mockImplementationOnce((_p,_a,_o,callback)=>{callback({code:255},common.password,'');return {};})
  .mockImplementationOnce(()=>{throw Error(common.password);});
 await expect(executePersonal(ssh,command)).resolves.toMatchObject({ok:false,uncertain:true,truncated:true,stdout:''});
 await expect(executePersonal(ssh,command)).resolves.toMatchObject({ok:false,uncertain:true,stdout:''});
 await expect(executePersonal(ssh,command)).rejects.not.toThrow(common.password);
 expect(fixtures.openSsh).toHaveBeenCalledTimes(3);
 for(const [,,options] of fixtures.openSsh.mock.calls)expect(existsSync(options.env.CLOUSTRA_SSH_PRIVATE)).toBe(false);
});

function windows(){
 platform('win32');
 const key=Buffer.from('test-host-key');
 fixtures.knownHosts.mockReturnValue('[server.invalid]:2222 ssh-ed25519 '+key.toString('base64'));
 const stream=Object.assign(new EventEmitter(),{stderr:new EventEmitter()});
 fixtures.exec.mockImplementation((_command,ready)=>ready(undefined,stream));
 return {key,stream};
}
it('uses only known_hosts on Windows and redacts split UTF-8 echoes on both streams',async()=>{
 const {key,stream}=windows();
 const password='synthetic-测试';
 const result=executePersonal({...ssh,password},command);
 const client=fixtures.connect.mock.contexts[0] as EventEmitter;
 const [settings]=fixtures.connect.mock.calls[0];
 expect(settings).toMatchObject({username:ssh.account,host:ssh.host,port:ssh.port,authHandler:['password']});
 expect(settings.hostVerifier(Buffer.from('changed'))).toBe(false);
 expect(settings.hostVerifier(key)).toBe(true);
 client.emit('ready');client.emit('ready');
 const bytes=Buffer.from(password);
 stream.emit('data',bytes.subarray(0,-1));stream.emit('data',bytes.subarray(-1));stream.stderr.emit('data',bytes);
 stream.emit('close',0);
 await expect(result).resolves.toMatchObject({ok:true,stdout:'[密码已隐藏]',stderr:'[密码已隐藏]'});
 expect(fixtures.exec).toHaveBeenCalledExactlyOnceWith(command.command,expect.any(Function));
 expect(readFileSync).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/[\\/]\.ssh[\\/]known_hosts$/),'utf8');
 expect(fixtures.end).toHaveBeenCalledTimes(1);
});
it('never sends a command after Windows connection timeout or replays a disconnected command',async()=>{
 vi.useFakeTimers();
 const {stream}=windows();
 const initial=executePersonal(ssh,command);
 const rejected=expect(initial).rejects.toThrow();
 await vi.advanceTimersByTimeAsync(20000);
 await rejected;
 (fixtures.connect.mock.contexts[0] as EventEmitter).emit('ready');
 expect(fixtures.exec).not.toHaveBeenCalled();
 const sent=executePersonal(ssh,command);
 const client=fixtures.connect.mock.contexts[1] as EventEmitter;
 client.emit('ready');stream.emit('data',Buffer.from(common.password));client.emit('close');
 await expect(sent).resolves.toMatchObject({ok:false,uncertain:true,stdout:''});
 expect(fixtures.connect).toHaveBeenCalledTimes(2);
 expect(fixtures.exec).toHaveBeenCalledTimes(1);
});

it('suppresses both Windows SSH streams when their combined size exceeds the limit',async()=>{
 const {stream}=windows();
 const result=executePersonal(ssh,command);
 (fixtures.connect.mock.contexts[0] as EventEmitter).emit('ready');
 stream.emit('data',Buffer.alloc(65535));stream.stderr.emit('data',Buffer.from('xx'));
 stream.emit('close',0);
 await expect(result).resolves.toMatchObject({ok:false,truncated:true,uncertain:true,stdout:''});
 expect(fixtures.end).toHaveBeenCalledTimes(1);
});
