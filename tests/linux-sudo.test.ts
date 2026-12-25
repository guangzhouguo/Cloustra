import {EventEmitter} from 'node:events';
import {z} from 'zod';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {executeLinuxSudo,getLinuxSudoUsername,linuxSudoRequest,linuxSudoRestartUnits,type LinuxSudoRequest} from '../src/server/credential-vault/linux-sudo.js';

// Never invoke sudo or inspect the machine's real account or executables.
const mocks=vi.hoisted(()=>({spawn:vi.fn(),userInfo:vi.fn(),statSync:vi.fn()}));
vi.mock('node:child_process',()=>({spawn:mocks.spawn}));
vi.mock('node:os',()=>({userInfo:mocks.userInfo}));
vi.mock('node:fs',()=>({statSync:mocks.statSync}));

const request:LinuxSudoRequest={operation:'restart',unit:'nginx.service'};
const account='fixture_user',secret=Buffer.from('合成 $!? fixture');
const authorize=vi.fn(async()=>{});
const run=(action=request)=>executeLinuxSudo(action,secret,account,authorize);
const trusted={uid:0,mode:0o4755,isFile:()=>true};
function platform(name:NodeJS.Platform='linux',uid=1001,euid=uid){
 vi.stubGlobal('process',Object.create(process,{platform:{value:name},getuid:{value:()=>uid},geteuid:{value:()=>euid}}));
}
function fixture(){
 const stdin=Object.assign(new EventEmitter(),{end:vi.fn(),destroy:vi.fn()});
 const stderr=Object.assign(new EventEmitter(),{destroy:vi.fn()});
 const child=Object.assign(new EventEmitter(),{stdin,stderr,kill:vi.fn(),exitCode:null,signalCode:null});
 mocks.spawn.mockReturnValueOnce(child);
 const prompt=(name=account)=>{
  const args=mocks.spawn.mock.calls.at(-1)![1] as string[];
  return args[args.indexOf('-p')+1].replace('%p',name);
 };
 const data=(text:string)=>{
  const bytes=Buffer.from(text);
  stderr.emit('data',bytes);
  expect(bytes.every(byte=>byte===0)).toBe(true);
 };
 return {stdin,stderr,child,prompt,data,close:(code:number|null)=>child.emit('close',code)};
}
beforeEach(()=>{
 platform();
 mocks.userInfo.mockReturnValue({uid:1001,username:account});
 mocks.statSync.mockReturnValue(trusted);
});
afterEach(()=>{
 vi.useRealTimers();
 vi.unstubAllGlobals();
 vi.unstubAllEnvs();
 vi.resetAllMocks();
});

it('validates both the MCP extension and direct calls before starting a process',async()=>{
 const extended=linuxSudoRequest.safeExtend({id:z.string().uuid()});
 expect(z.toJSONSchema(extended)).toMatchObject({additionalProperties:false});
 for(const invalid of [
  {...request,operation:'edit'}, {...request,operation:'restart --force'}, {...request,operation:'status',command:'id'},
  {...request,env:{PAGER:'cat'}}, {...request,account:'root'}, {...request,unit:'systemd-reboot.service'},
  ...['-bad.service','../cron.service','*.service','x@a.service','name.socket','many.service other.service','a.service\n',
   'x.service;id','x.service\0','abc\\x20.service','x'.repeat(248)+'.service'].map(unit=>({operation:'status',unit})),
 ]){
  expect(extended.safeParse({...invalid,id:'00000000-0000-4000-8000-000000000001'}).success).toBe(false);
  await expect(run(invalid as LinuxSudoRequest)).rejects.toThrow();
 }
 for(const value of ['','bad\rline','bad\nline','bad\0line','合'.repeat(85)])
  await expect(executeLinuxSudo(request,Buffer.from(value),account,authorize)).rejects.toThrow();
 expect(mocks.spawn).not.toHaveBeenCalled();
});

it('allows only the enumerated restarts and accepts one ordinary unit for inspection',()=>{
 expect(linuxSudoRestartUnits).toEqual(['nginx.service','apache2.service','httpd.service','cron.service','crond.service','ssh.service','sshd.service']);
 for(const unit of linuxSudoRestartUnits)expect(linuxSudoRequest.safeParse({...request,unit}).success).toBe(true);
 for(const operation of ['is-active','status'])
  expect(linuxSudoRequest.safeParse({operation,unit:'app_v2.test-host.service'}).success).toBe(true);
});

it('rejects unsupported platforms, root, changed identity and untrusted tools',async()=>{
 vi.stubEnv('USER','unrelated');
 expect(getLinuxSudoUsername()).toBe(account);
 expect(mocks.statSync.mock.calls).toEqual([['/usr/bin/sudo'],['/usr/bin/systemctl']]);
 for(const [os,uid,euid] of [['darwin',1001,1001],['win32',1001,1001],['linux',1001,0],['linux',0,0],['linux',1002,1002]] as const){
  platform(os,uid,euid);
  await expect(run()).rejects.toThrow();
 }
 platform();
 for(const username of ['','root','another_user','invalid\nuser']){
  mocks.userInfo.mockReturnValueOnce({username,uid:1001});
  await expect(run()).rejects.toThrow();
 }
 for(const file of [{mode:0o755},{uid:1001},{mode:0o4775},{isFile:()=>false}]){
  mocks.statSync.mockReturnValueOnce({...trusted,...file});
  await expect(run()).rejects.toThrow();
 }
 mocks.statSync.mockReturnValueOnce(trusted).mockReturnValueOnce({...trusted,uid:1001});
 await expect(run()).rejects.toThrow();
 mocks.statSync.mockImplementationOnce(()=>{throw Error('private diagnostic');});
 await expect(run()).rejects.not.toThrow('private diagnostic');
 expect(mocks.spawn).not.toHaveBeenCalled();
});

it('writes one password line only after the account-specific split prompt, then erases it',async()=>{
 vi.stubEnv('SUDO_ASKPASS','untrusted');
 vi.stubEnv('SYSTEMD_PAGER','untrusted');
 const f=fixture(),result=run();
 expect(mocks.spawn).toHaveBeenCalledExactlyOnceWith('/usr/bin/sudo',[
  '-k','-S','-p',f.prompt('%p'),'--','/usr/bin/systemctl','--system','--no-pager','--no-ask-password','--quiet','--','restart','nginx.service',
 ],{shell:false,detached:true,cwd:'/',env:{PATH:'/usr/bin:/bin',LANG:'C'},stdio:['pipe','ignore','pipe']});
 expect(JSON.stringify(mocks.spawn.mock.calls)).not.toContain(secret.toString());
 f.data('First-use lecture\n'+f.prompt().slice(0,-1));
 expect(authorize).not.toHaveBeenCalled();
 expect(f.stdin.end).not.toHaveBeenCalled();
 f.data(f.prompt().slice(-1));
 expect(authorize).toHaveBeenCalledOnce();
 await Promise.resolve();
 const [input,written]=f.stdin.end.mock.calls[0] as [Buffer,()=>void];
 expect(input.equals(Buffer.concat([secret,Buffer.from('\n')]))).toBe(true);
 written();
 expect(input.every(byte=>byte===0)).toBe(true);
 f.data(secret.toString()+'\n'+f.prompt());
 f.close(1);
 await expect(result).resolves.toEqual({ok:false,exitCode:1,reason:'failed'});
 expect(f.stdin.end).toHaveBeenCalledTimes(1);
 expect(f.stdin.destroy).toHaveBeenCalledOnce();
 expect(f.stderr.destroy).toHaveBeenCalledOnce();
});

it('sends nothing for NOPASSWD, a different account, an unrelated prompt or another invocation’s prompt',async()=>{
 const first=fixture(),nopass=run(),previous=first.prompt();
 first.close(0);
 await expect(nopass).resolves.toEqual({ok:true,exitCode:0});
 expect(first.stdin.end).not.toHaveBeenCalled();
 const f=fixture(),result=run();
 expect(f.prompt()).not.toBe(previous);
 f.data(f.prompt('root')+'\n'+previous+'\nOne-time password: '+f.prompt()+'\n'+f.prompt()+'extra');
 f.close(1);
 await expect(result).resolves.toEqual({ok:false,exitCode:1,reason:'failed'});
 expect(f.stdin.end).not.toHaveBeenCalled();
 expect(authorize).not.toHaveBeenCalled();
});

it.each(['revoked','timeout','closed','changed prompt'])('never answers a stale prompt after %s during the final consent check',async reason=>{
 vi.useFakeTimers();
 let approve!:()=>void,reject!:(error:Error)=>void;
 authorize.mockReturnValueOnce(new Promise<void>((resolve,fail)=>{approve=resolve;reject=fail;}));
 const f=fixture(),result=run();
 f.data(f.prompt());
 expect(authorize).toHaveBeenCalledOnce();
 expect(f.stdin.end).not.toHaveBeenCalled();
 if(reason==='revoked')reject(Error(secret.toString()));
 else{
  if(reason==='timeout')await vi.advanceTimersByTimeAsync(15000);
  if(reason==='closed')f.close(0);
  if(reason==='changed prompt')f.data(f.prompt('root'));
  approve();
 }
 await expect(result).resolves.toEqual({ok:false,exitCode:null,reason:reason==='timeout'?'timeout':'failed'});
 expect(f.stdin.end).not.toHaveBeenCalled();
 expect(authorize).toHaveBeenCalledOnce();
 expect(f.stdin.destroy).toHaveBeenCalledOnce();
});

it.each(['is-active','status'] as const)('preserves %s exit codes without disclosing service output',async operation=>{
 const f=fixture(),result=run({operation,unit:'other.service'});
 f.data('Sensitive diagnostic: '+secret.toString());
 f.close(3);
 await expect(result).resolves.toEqual({ok:false,exitCode:3,reason:'failed'});
 expect(mocks.spawn.mock.calls[0][1].slice(-3)).toEqual(['--',operation,'other.service']);
 expect(f.stdin.end).not.toHaveBeenCalled();
});

it('bounds output and waiting time, clears unsent bytes and never submits after timeout',async()=>{
 vi.useFakeTimers();
 const f=fixture(),result=run();
 f.child.kill.mockReturnValue(true);
 f.data(f.prompt());
 await Promise.resolve();
 const input=f.stdin.end.mock.calls[0][0] as Buffer;
 await vi.advanceTimersByTimeAsync(15000);
 await expect(result).resolves.toEqual({ok:false,exitCode:null,reason:'timeout'});
 expect(input.every(byte=>byte===0)).toBe(true);
 expect(f.child.kill).toHaveBeenCalledExactlyOnceWith('SIGTERM');
 await vi.advanceTimersByTimeAsync(500);
 expect(f.child.kill).toHaveBeenLastCalledWith('SIGKILL');
 f.data(f.prompt());
 expect(f.stdin.end).toHaveBeenCalledOnce();
 const overflow=fixture(),out=run();
 overflow.data('X'.repeat(16384));
 overflow.data('\n'+overflow.prompt());
 await expect(out).resolves.toEqual({ok:false,exitCode:null,reason:'failed'});
 expect(overflow.child.kill).toHaveBeenCalled();
 expect(overflow.stdin.end).not.toHaveBeenCalled();
 expect(mocks.spawn).toHaveBeenCalledTimes(2);
});

it('discards launch and pipe errors and never retries or returns raw diagnostics',async()=>{
 mocks.spawn.mockImplementationOnce(()=>{throw Error(secret.toString());});
 await expect(run()).resolves.toEqual({ok:false,exitCode:null,reason:'unavailable'});
 for(const stream of ['child','stdin','stderr'] as const){
  const f=fixture(),result=run();
  f[stream].emit('error',Error(secret.toString()));
  f.data(f.prompt());
  f.close(0);
  await expect(result).resolves.toEqual({ok:false,exitCode:null,reason:stream==='child'?'unavailable':'failed'});
  expect(f.stdin.end).not.toHaveBeenCalled();
 }
 expect(mocks.spawn).toHaveBeenCalledTimes(4);
});
