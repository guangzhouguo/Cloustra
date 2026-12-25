import {afterEach,describe,expect,it,vi} from 'vitest';
import {mkdtempSync,rmSync,writeFileSync,readFileSync,statSync,existsSync,lstatSync,symlinkSync,readdirSync,mkdirSync,chmodSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {ComputerAccess,recoverComputerEnrollment,startComputerTunnel} from '../src/server/computer-access';
import {openSshWss} from '../src/server/ssh-wss';
vi.mock('../src/server/ssh-wss.js',()=>({openSshWss:vi.fn()}));
import {privatePath,secureDirectory,windowsScript} from '../src/shared/private-files.mjs';
const faults=vi.hoisted(()=>({writePrefix:'',spawnCalls:[] as {command:string;args:string[];options:import('node:child_process').SpawnOptions}[],children:[] as import('node:events').EventEmitter[]}));
vi.mock('node:fs',async importOriginal=>{
 const actual=await importOriginal<typeof import('node:fs')>();
 return {...actual,writeFileSync:(...args:Parameters<typeof actual.writeFileSync>)=>{
  if(faults.writePrefix&&String(args[0]).startsWith(faults.writePrefix)){faults.writePrefix='';throw Object.assign(Error('fixture disk failure'),{code:'EIO'});}
  return actual.writeFileSync(...args);
 }};
});
vi.mock('node:child_process',async importOriginal=>{
 const actual=await importOriginal<typeof import('node:child_process')>();
 const {EventEmitter}=await import('node:events');
 const {PassThrough}=await import('node:stream');
 return {...actual,spawn:(command:string,args:string[],options:import('node:child_process').SpawnOptions)=>{
  faults.spawnCalls.push({command,args,options});
  const child=Object.assign(new EventEmitter(),{kill:vi.fn(()=>true),exitCode:null,stdin:new PassThrough(),stdout:new PassThrough()});
  faults.children.push(child);return child;
 }};
});
const dirs:string[]=[];const dir=()=>{const p=mkdtempSync(join(tmpdir(),'butler-computer-'));dirs.push(p);secureDirectory(p);return p;};
afterEach(()=>{faults.writePrefix='';faults.spawnCalls=[];faults.children=[];vi.useRealTimers();dirs.splice(0).forEach(p=>rmSync(p,{recursive:true,force:true}));});
const id='11111111-1111-4111-8111-111111111111';
const result={id,name:'Linux 工作站',origin:'https://example.com',basePath:`/computers/${id}`,secret:'s'.repeat(43),ssh:{host:'example.com',port:22,user:'butler-computers',remotePort:14330,hostPublicKey:'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIKfEYEuigAM3Tv48yoWxDaZq798K+SyXeudIwRRwwBVg'}};
describe('local computer enrollment',()=>{
 it('keeps credentials local and writes private independent configuration',async()=>{
  const dataDir=dir();let sent:any;
  const access=new ComputerAccess({dataDir,fetch:async(url,init)=>{sent={url,body:JSON.parse(String(init?.body))};return new Response(JSON.stringify(result));},keygen:async path=>{writeFileSync(path,'PRIVATE',{mode:0o600});return result.ssh.hostPublicKey;}});
  const reply=await access.enroll({origin:result.origin,token:'t'.repeat(43)});
  expect(reply).toMatchObject({id,restartRequired:true});expect(JSON.stringify(reply)).not.toContain(result.secret);
  expect(sent.body).toEqual({token:'t'.repeat(43),publicKey:result.ssh.hostPublicKey});
  expect(JSON.parse(readFileSync(join(dataDir,'cloud-inbox.json'),'utf8'))).toEqual({origin:result.origin,basePath:result.basePath,secret:result.secret});
  expect(privatePath(join(dataDir,'computer-tunnel.json'))).toBe(true);
  await expect(access.enroll({origin:result.origin,token:'t'.repeat(43)})).rejects.toThrow('已配置');
 });
 it('rejects invalid enrollment metadata without enabling public listener',async()=>{
  const dataDir=dir();const access=new ComputerAccess({dataDir,keygen:async path=>{writeFileSync(path,'fixture-private-key',{mode:0o600});return result.ssh.hostPublicKey;},fetch:async()=>new Response(JSON.stringify({...result,basePath:'/computers/another',ssh:{...result.ssh,remotePort:22}}))});
  await expect(access.enroll({origin:result.origin,token:'t'.repeat(43)})).rejects.toThrow();
  expect(()=>readFileSync(join(dataDir,'public-entry.json'))).toThrow();
 });
 it('does not forward local owner credentials to a redirect',async()=>{
  const dataDir=dir();writeFileSync(join(dataDir,'cloud-inbox.json'),JSON.stringify({origin:result.origin,secret:result.secret}),{mode:0o600});
  let options:RequestInit|undefined;const access=new ComputerAccess({dataDir,channel:'development',fetch:async(_url,init)=>{options=init;return new Response('{}');}});
  await access.admin('GET','computers');expect(options?.redirect).toBe('error');expect(options?.headers).toMatchObject({Authorization:`Bearer ${result.secret}`});
 });
});

describe('release channel and independent cloud administration',()=>{
 it.each(['stable',undefined] as const)('denies administration in %s even with an owner connector and a private admin grant',async channel=>{
  const dataDir=dir(),config={origin:result.origin,secret:result.secret};
  for(const name of ['cloud-inbox.json','computer-admin.json'])writeFileSync(join(dataDir,name),JSON.stringify(config),{mode:0o600});
  let requests=0;
  const access=new ComputerAccess({dataDir,channel,fetch:async()=>{requests++;return new Response('{}');}});
  expect(access.status()).toMatchObject({canManage:false});
  for(const action of ['computers','invite','revoke','accounts','accounts/invitation','accounts/remove-pending'] as const)await expect(access.admin(action==='computers'?'GET':'POST',action,{})).rejects.toMatchObject({status:403});
  expect(requests).toBe(0);
 });
 it('does not elevate a development computer merely because it is a development build',async()=>{
  const dataDir=dir();writeFileSync(join(dataDir,'cloud-inbox.json'),JSON.stringify({origin:result.origin,secret:result.secret,basePath:result.basePath}),{mode:0o600});
  let requests=0;const access=new ComputerAccess({dataDir,channel:'development',fetch:async()=>{requests++;return new Response('{}');}});
  expect(access.status()).toMatchObject({channel:'development',owner:false,canManage:false});
  await expect(access.admin('POST','invite',{})).rejects.toMatchObject({status:403});expect(requests).toBe(0);
 });
 it('uses an independently provisioned admin credential without replacing the computer identity',async()=>{
  const dataDir=dir(),path=join(dataDir,'cloud-inbox.json'),config={origin:result.origin,secret:result.secret,basePath:result.basePath};
  writeFileSync(path,JSON.stringify(config),{mode:0o600});writeFileSync(join(dataDir,'computer-admin.json'),JSON.stringify({origin:result.origin,secret:'a'.repeat(43)}),{mode:0o600});
  const access=new ComputerAccess({dataDir,channel:'development',fetch:async(url,init)=>{
   if(url!==result.origin+'/api/hub/admin/computers'||new Headers(init?.headers).get('Authorization')!==`Bearer ${'a'.repeat(43)}`)return new Response('{}',{status:403});
   return new Response(JSON.stringify({computers:[{id,name:'Fixture'}]}));
  }});
  expect(access.status()).toMatchObject({owner:false,canManage:true});
  await expect(access.admin('GET','computers')).resolves.toEqual({computers:[{id,name:'Fixture'}]});
  expect(JSON.parse(readFileSync(path,'utf8'))).toEqual(config);
  expect(JSON.stringify(access.status())).not.toContain('a'.repeat(43));
 });
 it('keeps the cloud as the authority when a provisioned admin credential is rejected',async()=>{
  const dataDir=dir();writeFileSync(join(dataDir,'computer-admin.json'),JSON.stringify({origin:result.origin,secret:'a'.repeat(43)}),{mode:0o600});
  const access=new ComputerAccess({dataDir,channel:'development',fetch:async()=>new Response('{}',{status:403})});
  await expect(access.admin('POST','invite',{name:'Fixture',platform:'darwin'})).rejects.toMatchObject({status:403});
 });
 it('rejects an admin credential for a different cloud before transmitting it',async()=>{
  const dataDir=dir();writeFileSync(join(dataDir,'cloud-inbox.json'),JSON.stringify({origin:result.origin,secret:result.secret,basePath:result.basePath}),{mode:0o600});
  writeFileSync(join(dataDir,'computer-admin.json'),JSON.stringify({origin:'https://other.example',secret:'a'.repeat(43)}),{mode:0o600});
  let requests=0;const access=new ComputerAccess({dataDir,channel:'development',fetch:async()=>{requests++;return new Response('{}');}});
  await expect(access.admin('GET','computers')).rejects.toThrow(/不一致/);expect(requests).toBe(0);
 });
 it.each(['public-permissions','symlink'] as const)('rejects an unsafe independent management credential: %s',async kind=>{
  const dataDir=dir(),file=join(dataDir,'computer-admin.json'),target=join(dataDir,'admin-fixture.json');
  writeFileSync(target,JSON.stringify({origin:result.origin,secret:'a'.repeat(43)}),{mode:0o600});
  if(kind==='symlink'){if(process.platform==='win32'){const linked=join(dataDir,'linked-directory');mkdirSync(linked);symlinkSync(linked,file,'junction');}else symlinkSync(target,file);}else{writeFileSync(file,readFileSync(target),{mode:0o600});if(process.platform==='win32')windowsScript('$a=Get-Acl -LiteralPath $env:TEST_SHARED_FILE;$r=New-Object System.Security.AccessControl.FileSystemAccessRule([System.Security.Principal.SecurityIdentifier]"S-1-1-0","Read","Allow");$a.AddAccessRule($r);Set-Acl -LiteralPath $env:TEST_SHARED_FILE -AclObject $a',{env:{TEST_SHARED_FILE:file}});else chmodSync(file,0o644);}
  let requests=0;const access=new ComputerAccess({dataDir,channel:'development',fetch:async()=>{requests++;return new Response('{}');}});
  expect(access.status()).toMatchObject({canManage:false});
  await expect(access.admin('GET','computers')).rejects.toThrow();expect(requests).toBe(0);
 });
 it('creates a single connection password from a legacy cloud invitation response',async()=>{
  const dataDir=dir();writeFileSync(join(dataDir,'cloud-inbox.json'),JSON.stringify({origin:result.origin,secret:result.secret}),{mode:0o600});
  const invitation={id,name:'Fixture',origin:result.origin,token:'t'.repeat(43),expiresAt:null};
  const access=new ComputerAccess({dataDir,channel:'development',fetch:async()=>new Response(JSON.stringify(invitation))});
  const response=await access.admin('POST','invite',{name:'Fixture',platform:'darwin'});
  expect(response).toMatchObject(invitation);expect(response.connectionCode).toMatch(/^MB1\.[A-Za-z0-9_-]+$/);
  expect(JSON.parse(Buffer.from(response.connectionCode.slice(4),'base64url').toString('utf8'))).toEqual({version:1,origin:result.origin,token:'t'.repeat(43)});
 });
});

describe('single connection password enrollment',()=>{
 const password=(origin:string)=>'MB1.'+Buffer.from(JSON.stringify({version:1,origin,token:'t'.repeat(43)})).toString('base64url');
 it('enrolls a stable installation using only its connection password and preserves transport protections',async()=>{
  const dataDir=dir();let sent:any;
  const access=new ComputerAccess({dataDir,channel:'stable',keygen:async path=>{writeFileSync(path,'fixture-private-key',{mode:0o600});return result.ssh.hostPublicKey;},fetch:async(url,init)=>{sent={url,init};return new Response(JSON.stringify(result));}});
  await expect(access.enroll({connectionCode:password(result.origin)})).resolves.toMatchObject({id,url:result.origin+result.basePath+'/'});
  expect(sent.url).toBe('https://example.com/api/hub/enroll');expect(sent.init.redirect).toBe('error');
  expect(JSON.parse(sent.init.body)).toEqual({token:'t'.repeat(43),publicKey:result.ssh.hostPublicKey});
  expect(access.status()).toMatchObject({channel:'stable',canManage:false,configured:true});
 });
 it.each(['http://example.com','https://user:pass@example.com','https://example.com/path','https://example.com?query=1','https://example.com#fragment'])('rejects an unsafe or ambiguous password origin %s without writing local enrollment data',async origin=>{
  const dataDir=dir();let calls=0;const access=new ComputerAccess({dataDir,channel:'stable',keygen:async()=>{calls++;return '';},fetch:async()=>{calls++;return new Response('{}');}});
  await expect(access.enroll({connectionCode:password(origin)})).rejects.toThrow();expect(calls).toBe(0);expect(readdirSync(dataDir)).toEqual([]);
 });
 it('rejects legacy manual server configuration on the stable channel',async()=>{
  const dataDir=dir();let calls=0;const access=new ComputerAccess({dataDir,channel:'stable',keygen:async()=>{calls++;throw Error('unexpected key generation');}});
  await expect(access.enroll({origin:result.origin,token:'t'.repeat(43)})).rejects.toMatchObject({status:400});expect(calls).toBe(0);
 });
});

function savedGrant(dataDir:string) {
 const keyPath=join(dataDir,'computer-key-22222222-2222-4222-8222-222222222222');
 writeFileSync(keyPath,'fixture-private-key',{mode:0o600});
 const grant={...result,keyPath};writeFileSync(join(dataDir,'computer-enrollment.json'),JSON.stringify(grant),{mode:0o600});return grant;
}
describe('durable enrollment recovery',()=>{
 it('repairs a final-write failure from the accepted grant without another key or cloud request',async()=>{
  const dataDir=dir();let requests=0,keys=0;
  const access=new ComputerAccess({dataDir,publicReady:false,keygen:async path=>{keys++;writeFileSync(path,'fixture-private-key',{mode:0o600});return result.ssh.hostPublicKey;},fetch:async()=>{requests++;return new Response(JSON.stringify(result));}});
  faults.writePrefix=join(dataDir,'public-entry.json.');
  await expect(access.enroll({origin:result.origin,token:'t'.repeat(43)})).rejects.toThrow();
  expect(existsSync(join(dataDir,'computer-enrollment.json'))).toBe(true);
  expect(existsSync(join(dataDir,'cloud-inbox.json'))).toBe(true);
  expect(existsSync(join(dataDir,'public-entry.json'))).toBe(false);
  const recovered=new ComputerAccess({dataDir,publicReady:false});
  expect(recovered.status()).toMatchObject({configured:true,restartRequired:true,url:result.origin+result.basePath+'/'});
  expect(JSON.parse(readFileSync(join(dataDir,'public-entry.json'),'utf8'))).toEqual({origin:result.origin,basePath:result.basePath,port:4318});
  expect(privatePath(join(dataDir,'public-entry.json'))).toBe(true);
  expect({requests,keys}).toEqual({requests:1,keys:1});
  expect(recoverComputerEnrollment(dataDir)).toBe(false);
  expect(new ComputerAccess({dataDir,publicReady:true}).status()).toMatchObject({restartRequired:false});
 });
 it('restores all missing configuration at startup from one accepted private grant',()=>{
  const dataDir=dir(),grant=savedGrant(dataDir);
  expect(recoverComputerEnrollment(dataDir)).toBe(true);
  expect(JSON.parse(readFileSync(join(dataDir,'computer-tunnel.json'),'utf8'))).toEqual({...result.ssh,keyPath:grant.keyPath});
  expect(JSON.parse(readFileSync(join(dataDir,'cloud-inbox.json'),'utf8'))).toEqual({origin:result.origin,basePath:result.basePath,secret:result.secret});
 });
 it.each([
  ['cloud-inbox.json',{origin:result.origin,basePath:result.basePath,secret:'x'.repeat(43)}],
  ['public-entry.json',{origin:result.origin,basePath:'/computers/99999999-9999-4999-8999-999999999999',port:4318}],
  ['computer-tunnel.json',{...result.ssh,remotePort:14331}],
 ] as const)('refuses a conflicting %s before creating any other config', (name,conflict)=>{
  const dataDir=dir(),grant=savedGrant(dataDir),path=join(dataDir,name);
  writeFileSync(path,JSON.stringify(name==='computer-tunnel.json'?{...conflict,keyPath:grant.keyPath}:conflict),{mode:0o600});
  const previous=readFileSync(path,'utf8');
  expect(()=>recoverComputerEnrollment(dataDir)).toThrow(/不一致|冲突/);
  expect(readFileSync(path,'utf8')).toBe(previous);
  for(const other of ['cloud-inbox.json','public-entry.json','computer-tunnel.json'].filter(item=>item!==name))expect(existsSync(join(dataDir,other))).toBe(false);
 });
 it('rejects grant identity substitution and unsafe grant symlinks',()=>{
  const dataDir=dir(),grant=savedGrant(dataDir);
  writeFileSync(join(dataDir,'computer-enrollment.json'),JSON.stringify({...grant,basePath:'/computers/99999999-9999-4999-8999-999999999999'}));
  expect(()=>recoverComputerEnrollment(dataDir)).toThrow();
  expect(existsSync(join(dataDir,'cloud-inbox.json'))).toBe(false);
  const alternate=join(dataDir,'other.json');writeFileSync(alternate,JSON.stringify(grant),{mode:0o600});rmSync(join(dataDir,'computer-enrollment.json'));if(process.platform==='win32'){const linked=join(dataDir,'linked-grant');mkdirSync(linked);symlinkSync(linked,join(dataDir,'computer-enrollment.json'),'junction');}else symlinkSync(alternate,join(dataDir,'computer-enrollment.json'));
  expect(()=>recoverComputerEnrollment(dataDir)).toThrow();expect(existsSync(join(dataDir,'public-entry.json'))).toBe(false);
 });
 it('does not repeatedly create keys or redeem an invitation after a lost response',async()=>{
  const dataDir=dir();let requests=0,keys=0;
  const options={dataDir,keygen:async(path:string)=>{keys++;writeFileSync(path,'fixture-private-key',{mode:0o600});return result.ssh.hostPublicKey;},fetch:async()=>{requests++;throw Error('fixture response lost');}};
  const input={origin:result.origin,token:'t'.repeat(43)};
  await expect(new ComputerAccess(options).enroll(input)).rejects.toThrow(/管理电脑.*新.*接入码/);
  const statePath=join(dataDir,'computer-enrollment-pending.json'),stateText=readFileSync(statePath,'utf8');
  expect(stateText).not.toContain(input.token);expect(JSON.parse(stateText)).toMatchObject({origin:input.origin,tokenHash:createHash('sha256').update(input.token).digest('hex'),state:'submitted'});
  expect(new ComputerAccess({dataDir}).status()).toMatchObject({configured:false,enrollmentPending:true});
  await expect(new ComputerAccess(options).enroll(input)).rejects.toThrow(/管理电脑.*新.*接入码/);
  expect({requests,keys}).toEqual({requests:1,keys:1});expect(readFileSync(statePath,'utf8')).toBe(stateText);
  expect(existsSync(JSON.parse(stateText).keyPath)).toBe(true);
  await expect(new ComputerAccess({...options,fetch:async()=>{requests++;return new Response(JSON.stringify(result));}}).enroll({...input,token:'n'.repeat(43)})).resolves.toMatchObject({id});
  expect({requests,keys}).toEqual({requests:2,keys:2});expect(existsSync(statePath)).toBe(false);
 });
 it('reuses a prepared persistent identity before the first submission',async()=>{
  const dataDir=dir(),keyPath=join(dataDir,'computer-key-33333333-3333-4333-8333-333333333333'),token='t'.repeat(43);
  writeFileSync(keyPath,'fixture-private-key',{mode:0o600});
  writeFileSync(join(dataDir,'computer-enrollment-pending.json'),JSON.stringify({version:1,origin:result.origin,tokenHash:createHash('sha256').update(token).digest('hex'),keyPath,publicKey:result.ssh.hostPublicKey,state:'prepared'}),{mode:0o600});
  let sent:any;
  const access=new ComputerAccess({dataDir,keygen:async()=>{throw Error('must reuse existing identity');},fetch:async(_url,init)=>{sent=JSON.parse(String(init?.body));return new Response(JSON.stringify(result));}});
  expect(await access.enroll({origin:result.origin,token})).toMatchObject({id});
  expect(sent.publicKey).toBe(result.ssh.hostPublicKey);
  expect(JSON.parse(readFileSync(join(dataDir,'computer-enrollment.json'),'utf8')).keyPath).toBe(keyPath);
 });
});

describe('private SSH known-hosts persistence',()=>{
 it('reports the configured development phone entry while preserving its permanent computer route',()=>{
  const dataDir=dir();savedGrant(dataDir);recoverComputerEnrollment(dataDir);
  const before=readFileSync(join(dataDir,'cloud-inbox.json'),'utf8');
  const access=new ComputerAccess({dataDir,channel:'development',publicReady:true,previewOrigin:'https://preview.example.com:8445'});
  expect(access.status()).toMatchObject({configured:true,url:'https://example.com/computers/11111111-1111-4111-8111-111111111111/',mobileUrl:'https://preview.example.com:8445/'});
  expect(readFileSync(join(dataDir,'cloud-inbox.json'),'utf8')).toBe(before);
 });
 it('uses the permanent computer entry for stable installations even when development preview configuration exists',()=>{
  const dataDir=dir();savedGrant(dataDir);recoverComputerEnrollment(dataDir);
  writeFileSync(join(dataDir,'preview-address.json'),JSON.stringify({origin:'https://preview.example.com:8445'}),{mode:0o600});
  const access=new ComputerAccess({dataDir,channel:'stable',publicReady:true,previewOrigin:'https://other-preview.example.com'});
  expect(access.status()).toMatchObject({channel:'stable',mobileUrl:'https://example.com/computers/11111111-1111-4111-8111-111111111111/'});
 });
 it('uses the saved development preview entry ahead of the runtime default',()=>{
  const dataDir=dir();savedGrant(dataDir);recoverComputerEnrollment(dataDir);
  writeFileSync(join(dataDir,'preview-address.json'),JSON.stringify({origin:'https://saved-preview.example.com:8445'}),{mode:0o600});
  expect(new ComputerAccess({dataDir,channel:'development',previewOrigin:'https://fallback.example.com'}).status()).toMatchObject({mobileUrl:'https://saved-preview.example.com:8445/'});
 });
 it('forwards the dedicated development public listener instead of the stable port',()=>{
  const dataDir=dir();secureDirectory(dataDir);savedGrant(dataDir);recoverComputerEnrollment(dataDir);
  const stop=startComputerTunnel(dataDir,4328);stop();
  expect(faults.spawnCalls[0].args).toContain('127.0.0.1:14330:127.0.0.1:4328');
  expect(faults.spawnCalls[0].args).not.toContain('127.0.0.1:14330:127.0.0.1:4318');
 });
 it('reports its explicitly configured preview address without using cloud discovery',async()=>{
  const dataDir=dir();savedGrant(dataDir);recoverComputerEnrollment(dataDir);
  const access=new ComputerAccess({dataDir,channel:'development',previewOrigin:'https://preview.example.com:8444',fetch:async()=>{throw Error('cloud discovery is not needed');}});
  expect(await access.previewConnection()).toMatchObject({url:'https://preview.example.com:8444/'});
 });
 it.skipIf(process.platform==='win32')('atomically replaces a known-hosts symlink without overwriting its target and keeps SSH paths quoted',()=>{
  const dataDir=join(dir(),'with spaces');
  // This test only records process arguments; it never spawns SSH or reads real keys.
  mkdirSync(dataDir,{mode:0o700});
  const grant=savedGrant(dataDir);recoverComputerEnrollment(dataDir);
  const target=join(dataDir,'unrelated.txt');writeFileSync(target,'keep this file',{mode:0o600});
  const known=join(dataDir,'computer-known-hosts');symlinkSync(target,known);
  const stop=startComputerTunnel(dataDir);stop();
  expect(readFileSync(target,'utf8')).toBe('keep this file');
  expect(lstatSync(known).isSymbolicLink()).toBe(false);expect(statSync(known).mode&0o077).toBe(0);
  expect(readFileSync(known,'utf8')).toBe(`example.com ${result.ssh.hostPublicKey}\n`);
  expect(faults.spawnCalls).toHaveLength(1);
  expect(faults.spawnCalls[0].args).toContain(`UserKnownHostsFile="${known}"`);
  expect(faults.spawnCalls[0].args).toContain(grant.keyPath);
  expect(readdirSync(dataDir).some(file=>file.endsWith('.tmp'))).toBe(false);
 });
});

it('binds WSS to the enrolled device, preserving the SSH pin and original reverse mapping',async()=>{
 vi.useFakeTimers();
 const dataDir=dir(),grant=savedGrant(dataDir);recoverComputerEnrollment(dataDir);
 const opt=join(dataDir,'computer-tunnel-wss.json');
 writeFileSync(opt,JSON.stringify({deviceId:grant.id,enabled:true}),{mode:0o600});
 const open=vi.mocked(openSshWss).mockReset();
 const stop=startComputerTunnel(dataDir);
 try{
  expect(open).toHaveBeenCalledTimes(1);
  const [registration,signal,ready]=open.mock.calls[0];
  expect(registration).toEqual({id:grant.id,origin:grant.origin,keyPath:grant.keyPath});
  expect(faults.spawnCalls).toHaveLength(0);
  ready(44111);
  expect(faults.spawnCalls[0].args).toEqual(expect.arrayContaining([
   '44111',grant.keyPath,'StrictHostKeyChecking=yes','HostKeyAlias=example.com',
   '127.0.0.1:14330:127.0.0.1:4318','butler-computers@127.0.0.1',
  ]));
  stop();expect(signal.aborted).toBe(true);
  expect(Reflect.get(faults.children[0],'kill')).toHaveBeenCalledOnce();
 }finally{stop();}
});

it('retains the normal route for a foreign opt-in and stops retrying a denied WSS identity',async()=>{
 vi.useFakeTimers();
 const dataDir=dir(),grant=savedGrant(dataDir);recoverComputerEnrollment(dataDir);
 const opt=join(dataDir,'computer-tunnel-wss.json');
 const open=vi.mocked(openSshWss).mockReset();
 writeFileSync(opt,JSON.stringify({deviceId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',enabled:true}),{mode:0o600});
 startComputerTunnel(dataDir)();
 expect(open).not.toHaveBeenCalled();
 expect(faults.spawnCalls[0].args).toContain('butler-computers@example.com');
 writeFileSync(opt,JSON.stringify({deviceId:grant.id,enabled:true}));
 const stop=startComputerTunnel(dataDir);
 try{
  open.mock.calls[0][3]('upgrade',403);
  await vi.advanceTimersByTimeAsync(5000);
  expect(faults.spawnCalls[1].args).toContain('butler-computers@example.com');
  faults.children[1].emit('close',255);
  await vi.advanceTimersByTimeAsync(5000);
  expect(open).toHaveBeenCalledTimes(1);
  expect(faults.spawnCalls[2].args).toContain('butler-computers@example.com');
 }finally{stop();}
});

it('keeps SSH identity and forwarding across a lost connection and cancels recovery on stop',async()=>{
 vi.useFakeTimers();const dataDir=dir();secureDirectory(dataDir);savedGrant(dataDir);recoverComputerEnrollment(dataDir);
 const before=readFileSync(join(dataDir,'computer-tunnel.json'),'utf8');
 const records:unknown[]=[];const stop=startComputerTunnel(dataDir,4328,record=>records.push(record));
 try{
  const initial=faults.spawnCalls[0];
  expect(initial.options).toMatchObject({windowsHide:true,stdio:'ignore'});
  expect(initial.args).toEqual(expect.arrayContaining(['ServerAliveInterval=15','ServerAliveCountMax=3','ConnectTimeout=12','ExitOnForwardFailure=yes']));
  faults.children[0].emit('close',255);
  expect(records).toEqual([{event:'start',transport:'direct'},{event:'exit',code:255,durationMs:0,transport:'direct'}]);
  await vi.advanceTimersByTimeAsync(4999);expect(faults.spawnCalls).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1);expect(faults.spawnCalls).toHaveLength(2);
  expect(faults.spawnCalls[1]).toEqual(initial);expect(readFileSync(join(dataDir,'computer-tunnel.json'),'utf8')).toBe(before);
  faults.children[1].emit('close',255);stop();await vi.advanceTimersByTimeAsync(30000);expect(faults.spawnCalls).toHaveLength(2);
 }finally{stop();}
});

it('tries direct SSH first, then the configured loopback proxy with the original identity, and retries direct after a disconnect',async()=>{
 vi.useFakeTimers();
 const dataDir=dir();secureDirectory(dataDir);savedGrant(dataDir);recoverComputerEnrollment(dataDir);
 const before=readFileSync(join(dataDir,'computer-tunnel.json'),'utf8');
 writeFileSync(join(dataDir,'computer-tunnel-network.json'),JSON.stringify({httpProxy:{host:'127.0.0.1',port:7897}}),{mode:0o600});
 const stop=startComputerTunnel(dataDir);
 try{
  expect(faults.spawnCalls[0]?.args).toContain('butler-computers@example.com');
  faults.children[0].emit('close',255);
  await vi.advanceTimersByTimeAsync(5000);
  await vi.waitFor(()=>expect(faults.spawnCalls).toHaveLength(2));
  const {args}=faults.spawnCalls[1];expect(args).toContain('butler-computers@127.0.0.1');
  expect(args).toEqual(expect.arrayContaining(['HostKeyAlias=example.com','StrictHostKeyChecking=yes','IdentitiesOnly=yes','127.0.0.1:14330:127.0.0.1:4318']));
  expect(Number(args[args.indexOf('-p')+1])).toBeGreaterThan(0);
  expect(readFileSync(join(dataDir,'computer-known-hosts'),'utf8')).toBe(`example.com ${result.ssh.hostPublicKey}\n`);
  expect(readFileSync(join(dataDir,'computer-tunnel.json'),'utf8')).toBe(before);
  await vi.advanceTimersByTimeAsync(60000);expect(faults.spawnCalls).toHaveLength(2);
  faults.children[1].emit('close',255);await vi.advanceTimersByTimeAsync(5000);
  expect(faults.spawnCalls[2].args).toEqual(faults.spawnCalls[0].args);
 }finally{stop();}
});

function saveVpnFixture(dataDir:string) {
 const settings={executable:join(dataDir,'mihomo.exe'),profile:join(dataDir,'profile.yaml'),node:'test-node'};
 writeFileSync(settings.executable,'fixture');writeFileSync(settings.profile,'proxies: []');
 writeFileSync(join(dataDir,'computer-tunnel-vpn.json'),JSON.stringify(settings));
 return settings;
}

it.runIf(process.platform==='win32')('reaches the enrolled server through the dedicated VPN after both direct and HTTP fail',async()=>{
 vi.useFakeTimers();
 const dataDir=dir();savedGrant(dataDir);recoverComputerEnrollment(dataDir);
 writeFileSync(join(dataDir,'computer-tunnel-network.json'),JSON.stringify({httpProxy:{host:'127.0.0.1',port:7897}}));
 const settings=saveVpnFixture(dataDir);
 const records:unknown[]=[];const stop=startComputerTunnel(dataDir,4328,r=>records.push(r));
 try{
  const original=faults.spawnCalls[0];
  faults.children[0].emit('close',255);await vi.advanceTimersByTimeAsync(5000);
  await vi.waitFor(()=>expect(faults.spawnCalls).toHaveLength(2));
  faults.children[1].emit('close',255);await vi.advanceTimersByTimeAsync(5000);
  const worker=faults.children[2] as import('node:child_process').ChildProcess;
  expect(faults.spawnCalls[2].command).toMatch(/CloustraOwnedProcess\.exe$/);
  expect(faults.spawnCalls[2].args).toContain(settings.executable);
  worker.stdout!.emit('data',Buffer.from('Tunnel(tcp/example.com:22) proxy cloustra-ssh listening at: 127.0.0.1:47001"\n'));
  const carrier=faults.spawnCalls[3];
  expect(carrier.args).toEqual(expect.arrayContaining(['47001','butler-computers@127.0.0.1','HostKeyAlias=example.com','StrictHostKeyChecking=yes','127.0.0.1:14330:127.0.0.1:4328']));
  expect(records).toContainEqual({event:'start',transport:'vpn-node'});
  await vi.advanceTimersByTimeAsync(60000);expect(faults.spawnCalls).toHaveLength(4);
  worker.emit('close',1);expect((faults.children[3] as import('node:child_process').ChildProcess).kill).toHaveBeenCalledOnce();
  faults.children[3].emit('close',255);await vi.advanceTimersByTimeAsync(5000);
  expect(faults.spawnCalls).toHaveLength(5);expect(faults.spawnCalls[4]).toEqual(original);
 }finally{stop();}
});

it.runIf(process.platform==='win32')('cancels a VPN worker that has not announced a port and ignores a late reply',async()=>{
 vi.useFakeTimers();
 const dataDir=dir();savedGrant(dataDir);recoverComputerEnrollment(dataDir);
 saveVpnFixture(dataDir);
 const stop=startComputerTunnel(dataDir);
 faults.children[0].emit('close',255);await vi.advanceTimersByTimeAsync(5000);
 const worker=faults.children[1] as import('node:child_process').ChildProcess;
 stop();expect(worker.kill).toHaveBeenCalledOnce();
 worker.stdout!.emit('data',Buffer.from('Tunnel(tcp/example.com:22) proxy cloustra-ssh listening at: 127.0.0.1:47001"\n'));
 worker.emit('close',0);
 await vi.advanceTimersByTimeAsync(60000);expect(faults.spawnCalls).toHaveLength(2);
});

it('does not allow a network preference to redirect SSH to a remote proxy',()=>{
 const dataDir=dir();secureDirectory(dataDir);savedGrant(dataDir);recoverComputerEnrollment(dataDir);
 writeFileSync(join(dataDir,'computer-tunnel-network.json'),JSON.stringify({httpProxy:{host:'untrusted.example.com',port:8080}}),{mode:0o600});
 expect(()=>startComputerTunnel(dataDir)).toThrow();expect(faults.spawnCalls).toHaveLength(0);
});
