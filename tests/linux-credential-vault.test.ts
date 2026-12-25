import {afterEach,expect,it,vi} from 'vitest';
import {execFileSync,spawn,spawnSync,type ChildProcess} from 'node:child_process';
import {constants,createHash,publicEncrypt,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {existsSync,mkdtempSync,readdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import express from 'express';
import {credentialVaultRoutes} from '../src/server/credential-vault/routes';
import {LinuxSecretError,LinuxSecretStore} from '../src/server/credential-vault/linux-secret';
import {linuxCredentialSsh} from '../src/server/credential-vault/linux-ssh';
import {hostCredentialVault} from '../src/server/credential-vault/platform';
import {CredentialVaultService} from '../src/server/credential-vault/service';
import {initialCollection,ModelStorage} from '../src/server/model-service-storage';

// Never contact an external SSH host, even if the delegation check regresses.
const fixtures=vi.hoisted(()=>({ssh:''}));
vi.mock('node:child_process',async importOriginal=>{
 const actual=await importOriginal<typeof import('node:child_process')>();
 return {...actual,spawn:vi.fn(actual.spawn),execFile:(file:string,...params:unknown[])=>{
  if(file==='/usr/bin/ssh'&&!fixtures.ssh)throw Error('SSH unavailable in fixture');
  return Reflect.apply(actual.execFile,actual,[file==='/usr/bin/ssh'?fixtures.ssh:file,...params]);
 }};
});
const linux=process.platform==='linux';
const roots:string[]=[];
const root=()=>{const dir=mkdtempSync(join(tmpdir(),'cloustra-secret-'));roots.push(dir);return dir;};
afterEach(()=>{
 fixtures.ssh='';vi.clearAllMocks();vi.unstubAllEnvs();vi.unstubAllGlobals();
 for(const dir of roots.splice(0))rmSync(dir,{recursive:true,force:true});
});
const ssh={
 id:randomUUID(),kind:'ssh' as const,name:'Fixture',purpose:'Check',host:'example.invalid',account:'tester',port:2222,
 password:'fixture ! $ test',agentEnabled:true,updatedAt:'2026-12-16T00:00:00.000Z',
};

it.skipIf(!linux)('never falls back to a local file when Secret Service is unavailable',async()=>{
 const dir=root(),key=randomUUID();
 vi.stubEnv('DBUS_SESSION_BUS_ADDRESS','unix:path='+join(dir,'missing'));
 vi.stubEnv('XDG_RUNTIME_DIR',dir);
 vi.stubEnv('HOME',dir);
 vi.stubEnv('UNRELATED_TEST_CREDENTIAL',key);
 const native=hostCredentialVault(dir),keys=new LinuxSecretStore(dir,'model');
 expect(native.storage).toBe('linux-secret-service');
 await expect(native.list()).rejects.toBeInstanceOf(LinuxSecretError);
 await expect(native.put(ssh)).rejects.toThrow(/Linux/);
 await expect(keys.write(ssh.id,key)).rejects.toThrow(/Linux/);
 await expect(keys.read(ssh.id)).rejects.toThrow(/Linux/);
 await expect(keys.remove(ssh.id)).rejects.toThrow(/Linux/);
 expect(readdirSync(dir)).toEqual([]);
 const launches=vi.mocked(spawn).mock.calls.filter(([file])=>file==='/usr/bin/python3');
 expect(launches.length).toBeGreaterThan(0);
 for(const secret of [key,ssh.password])expect(JSON.stringify(launches).includes(secret)).toBe(false);
},15000);

it.skipIf(!linux)('reports an unavailable system keyring without exposing a path or returning an empty catalog',async()=>{
 const dir=root();
 vi.stubEnv('DBUS_SESSION_BUS_ADDRESS','unix:path='+join(dir,'missing'));
 vi.stubEnv('XDG_RUNTIME_DIR',dir);
 vi.stubEnv('HOME',dir);
 const service=new CredentialVaultService({requireKeeper:async()=>JSON.stringify(['fixture','brain']),dataDir:dir,native:hostCredentialVault(dir),hostScreen:{} as any});
 service.control.claimKeeper(createHash('sha256').update(JSON.stringify(['fixture','brain'])).digest('hex'));
 const app=express();
 app.use('/api/credentials',credentialVaultRoutes(()=>service,()=>({owner:'fixture',authorize:()=>{}})));
 const server=app.listen(0,'127.0.0.1');
 try{
  await once(server,'listening');
  const address=server.address();
  if(!address||typeof address==='string')throw Error('Missing local test listener');
  const reply=await fetch('http://127.0.0.1:'+address.port+'/api/credentials');
  expect(reply.status).toBe(503);
  expect(reply.headers.get('cache-control')).toBe('no-store');
  const text=await reply.text();
  expect(text).toContain('Linux');
  expect(text).not.toContain(dir);
 }finally{
  await new Promise<void>(done=>server.close(()=>done()));
  service.close();
 }
});

it.skipIf(!linux)('limits OpenSSH to a single password prompt with an existing host key and redacts output',async()=>{
 const dir=root(),program=join(dir,'fake-ssh');
 writeFileSync(program,`#!${process.execPath}
const {spawnSync}=require('node:child_process');
const {statSync}=require('node:fs');
const path=process.env.CLOUSTRA_SSH_PRIVATE;
const ask=prompt=>spawnSync(process.env.SSH_ASKPASS,[prompt],{encoding:'utf8',timeout:1000});
const wrong=ask('Continue connecting?'),first=ask("tester's password: "),second=ask('Password:');
console.log(JSON.stringify({path,args:process.argv.slice(2),fifo:statSync(path+'/password.pipe').isFIFO(),
 once:wrong.status!==0&&first.status===0&&first.stdout===${JSON.stringify(ssh.password)}&&second.status!==0,
 exposed:Object.values(process.env).includes(first.stdout),echo:first.stdout}));
console.error(first.stdout);
`,{mode:0o700});
 fixtures.ssh=program;
 const result=await linuxCredentialSsh(ssh,'fixture only');
 expect(result.ok).toBe(true);
 expect(JSON.stringify(result)).not.toContain(ssh.password);
 const detail=JSON.parse(result.stdout);
 expect(detail).toMatchObject({once:true,fifo:true,exposed:false,echo:'[密码已隐藏]'});
 expect(detail.args).toContain('StrictHostKeyChecking=yes');
 expect(detail.args.slice(-7)).toEqual(['-p','2222','-l','tester','--',ssh.host,'fixture only']);
 expect(existsSync(detail.path)).toBe(false);
 await expect(linuxCredentialSsh({...ssh,agentEnabled:false},'fixture only')).rejects.toThrow();
});

const gi='import gi;gi.require_version("Secret","1");from gi.repository import Secret';
const haveKeyring=linux&&['dbus-daemon','gnome-keyring-daemon','gdbus'].every(name=>existsSync('/usr/bin/'+name))
 &&spawnSync('/usr/bin/python3',['-I','-B','-c',gi]).status===0;

async function stop(child:ChildProcess) {
 if(child.exitCode!==null||child.signalCode!==null||!child.pid)return;
 const closed=once(child,'close');
 child.kill();
 await closed;
}

// This is a real keyring, but never the user's. Private bus and HOME, synthetic
// unlock password on stdin, and explicit bus address on every operation.
it.skipIf(!haveKeyring)('isolates scopes, restricts delegation and refuses reads and mutations while the system keyring is locked',async()=>{
 const dir=root(),dataDir=join(dir,'data'),address='unix:path='+join(dir,'bus');
 const env={HOME:dir,PATH:'/usr/bin:/bin',XDG_DATA_HOME:dir,XDG_CONFIG_HOME:dir,XDG_RUNTIME_DIR:dir,DBUS_SESSION_BUS_ADDRESS:address,LANG:'C.UTF-8'};
 const bus=spawn('/usr/bin/dbus-daemon',['--session','--nofork','--address='+address,'--print-address=1'],{env});
 let daemon:ChildProcess|undefined,service:CredentialVaultService|undefined;
 try{
  await once(bus.stdout,'data');
  daemon=spawn('/usr/bin/gnome-keyring-daemon',['--foreground','--unlock','--control-directory='+join(dir,'keyring'),'--components=secrets'],{env});
  daemon.stdin!.end(randomUUID());
  await vi.waitFor(()=>{
   const out=execFileSync('/usr/bin/gdbus',['call','--address',address,'--dest','org.freedesktop.DBus','--object-path','/org/freedesktop/DBus','--method','org.freedesktop.DBus.NameHasOwner','org.freedesktop.secrets'],{env,encoding:'utf8',timeout:1000});
   expect(out).toContain('true');
  },{timeout:3000});
  for(const [key,val] of Object.entries(env))vi.stubEnv(key,val);
  const keys=new LinuxSecretStore(dataDir,'model'),native=hostCredentialVault(dataDir);
  const id=randomUUID(),value='合成'.repeat(4096)+'\n';
  expect(await keys.read(id)).toBeNull();
  await keys.write(id,value);
  expect(await keys.read(id)===value).toBe(true);
  expect(await new LinuxSecretStore(dir,'model').read(id)).toBeNull();
  expect(await native.list()).toEqual([]);
  await keys.write(id,'replacement');
  expect(await keys.read(id)).toBe('replacement');
  await keys.remove(id);
  expect(await keys.read(id)).toBeNull();
  const screen={status:vi.fn(),quickUnlock:vi.fn()};
  service=new CredentialVaultService({requireKeeper:async()=>JSON.stringify(['fixture','brain']),native,hostScreen:screen as any,dataDir});
  service.control.claimKeeper(createHash('sha256').update(JSON.stringify(['fixture','brain'])).digest('hex'));
  const {password,id:oldId,updatedAt,...metadata}=ssh;
  const challenge=await service.challenge('local',metadata);
  const ciphertext=publicEncrypt({key:challenge.publicKey,padding:constants.RSA_PKCS1_OAEP_PADDING,oaepHash:'sha256'},Buffer.from(password)).toString('base64');
  const saved=await service.save('local',{challengeId:challenge.id,ciphertext});
  const catalog=await service.list();
  expect(catalog.records).toMatchObject([{...metadata,id:saved.id,delegationOnly:true}]);
  expect(JSON.stringify(catalog)).not.toContain(password);
  expect(catalog.hostUnlock).toMatchObject({configured:false,accessible:false});
  await expect(service.call('butler_host_unlock',{})).rejects.toThrow(/Linux/);
  expect(screen.status).not.toHaveBeenCalled();expect(screen.quickUnlock).not.toHaveBeenCalled();
  const connection=vi.spyOn(native,'ssh');
  await expect(service.call('butler_ssh_run',{credentialId:saved.id,command:'fixture only'})).rejects.toThrow();
  expect(connection).not.toHaveBeenCalled();
  await native.setEnabled(saved.id,false);
  await expect(native.ssh(saved.id,'fixture only')).rejects.toThrow();
  await native.remove(saved.id);
  expect(await native.list()).toEqual([]);
  const api={id,name:'API',purpose:'Test',kind:'api' as const,provider:'deepseek' as const,password:randomUUID(),updatedAt,agentEnabled:true};
  await native.put(api);
  const fetcher=vi.fn(async()=>new Response('ok '+api.password));
  vi.stubGlobal('fetch',fetcher);
  await expect(native.api!(id,'github-issues')).rejects.toThrow();
  expect(fetcher).not.toHaveBeenCalled();
  expect(await native.api!(id,'deepseek-models')).toMatchObject({ok:true,body:'ok [凭据已隐藏]'});
  expect(fetcher).toHaveBeenCalledWith('https://api.deepseek.com/models',expect.objectContaining({redirect:'error'}));
  await keys.write(id,'model-wrapper');
  expect((await native.list()).map(r=>r.name)).toEqual(['API']);
  expect(await keys.read(id)).toBe('model-wrapper');
  const apiKey=randomUUID().repeat(120),modelFile=join(dataDir,'model-service.json');
  const model=initialCollection({apiKey,baseUrl:'https://example.invalid/anthropic',model:'fixture',connectionRevision:'legacy'});
  await new ModelStorage(dataDir).write(model);
  const savedFile=readFileSync(modelFile);
  expect(savedFile.includes(Buffer.from(apiKey))).toBe(false);
  const reopened=new ModelStorage(dataDir);
  expect((await reopened.read())?.connections[0].apiKey===apiKey).toBe(true);
  expect(reopened.storage()).toBe('secret-service');
  expect((await native.list()).map(r=>r.name)).toEqual(['API']);
  const encrypted=readFileSync(join(dir,'keyrings','login.keyring'));
  for(const text of ['model-wrapper',api.password])expect(encrypted.includes(Buffer.from(text))).toBe(false);
  execFileSync('/usr/bin/python3',['-I','-B','-c',gi+`
s=Secret.Service.get_sync(Secret.ServiceFlags.OPEN_SESSION)
c=Secret.Collection.for_alias_sync(s,Secret.COLLECTION_DEFAULT,Secret.CollectionFlags.NONE)
s.lock_sync([c])`],{env,timeout:3000});
  await expect(native.list()).rejects.toThrow(/锁定/);
  await expect(native.put(api)).rejects.toThrow(/锁定/);
  await expect(native.remove(id)).rejects.toThrow(/锁定/);
  await expect(native.api!(id,'deepseek-models')).rejects.toThrow(/锁定/);
  expect(fetcher).toHaveBeenCalledTimes(1);
  await expect(keys.read(id)).rejects.toThrow(/锁定/);
  await expect(reopened.read()).rejects.toMatchObject({status:503});
  await expect(reopened.write(model)).rejects.toMatchObject({status:503});
  expect(readFileSync(modelFile).equals(savedFile)).toBe(true);
 }finally{
  service?.close();
  if(daemon)await stop(daemon);
  await stop(bus);
 }
},30000);
