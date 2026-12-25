import {afterEach,expect,it} from 'vitest';
import {generateKeyPairSync} from 'node:crypto';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
// @ts-ignore Build tooling is consumed by the packaging CLI.
import {developmentAppConfig} from '../scripts/development-app-config.mjs';
// @ts-ignore Build fixtures use production integrity checks.
import {sealDirectory} from '../scripts/release-lib.mjs';

const roots:string[]=[];
afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});
function fixture(){
 const root=mkdtempSync(join(tmpdir(),'cloustra unified '));roots.push(root);
 const release={format:1,application:'mac-butler',version:'1.2.3',buildId:'development-test',builtAt:'2026-10-29T00:00:00.000Z',revision:'a'.repeat(40),apiVersion:1,channel:'development',tag:null};
 for(const part of ['client','server']){const dir=join(root,'dist',part);mkdirSync(dir,{recursive:true});writeFileSync(join(dir,'release-info.json'),JSON.stringify(release));sealDirectory(dir);}
 const keys=generateKeyPairSync('ed25519'),key=join(root,'update public.pem');
 writeFileSync(key,keys.publicKey.export({type:'spki',format:'pem'}));
 const env={root,node:process.execPath,platform:'darwin',arch:'arm64'};
 return {root,key,keys,env};
}
it('defaults to a unified host bound to this checkout and Node, preserving account configuration',()=>{
 const {root,key,env}=fixture();
 const options=['--update-public-key',key,'--account-origin','https://account.example'];
 const config=developmentAppConfig(options,env);
 expect(config.host).toEqual({root,node:process.execPath});
 expect(config.accountOrigin).toBe('https://account.example');
 expect(config.publicKey).toMatch(/^-----BEGIN PUBLIC KEY-----/);
 expect(developmentAppConfig(['--unified',...options],env)).toEqual(config);
});
it('cannot silently produce a standalone browser when key, flags, platform or host input is invalid',()=>{
 const {key,env}=fixture();
 expect(()=>developmentAppConfig([],env)).toThrow(/update-public-key/);
 for(const flag of ['--standalone','--browser-only','--typo'])expect(()=>developmentAppConfig([flag],env)).toThrow(/unified/);
 expect(()=>developmentAppConfig(['--update-public-key'],env)).toThrow(/value/);
 expect(()=>developmentAppConfig(['--update-public-key',key,'--host-root','relative'],env)).toThrow(/absolute/);
 for(const platform of ['win32','freebsd'])expect(()=>developmentAppConfig(['--update-public-key',key],{...env,platform})).toThrow(/Apple Silicon/);
 expect(()=>developmentAppConfig(['--update-public-key',key],{...env,arch:'x64'})).toThrow(/Apple Silicon/);
 for(const origin of ['http://account.example','https://account.example/','https://account.example/account/','https://user:secret@account.example'])expect(()=>developmentAppConfig(['--update-public-key',key,'--account-origin',origin],env)).toThrow(/HTTPS origin/);
});
it('binds the same unified development host on Linux x64 and arm64 without weakening signing requirements',()=>{
 const {root,key,env}=fixture();
 for(const arch of ['x64','arm64']){
  const linux={...env,platform:'linux',arch};
  expect(developmentAppConfig(['--update-public-key',key],linux).host).toEqual({root,node:process.execPath});
  expect(()=>developmentAppConfig([],linux)).toThrow(/update-public-key/);
 }
 expect(()=>developmentAppConfig(['--update-public-key',key],{...env,platform:'linux',arch:'ia32'})).toThrow(/不支持/);
});
it('rejects private keys and other public key algorithms rather than shipping them',()=>{
 const {key,keys,env}=fixture();
 writeFileSync(key,keys.privateKey.export({type:'pkcs8',format:'pem'}));
 expect(()=>developmentAppConfig(['--update-public-key',key],env)).toThrow(/never a private key/);
 writeFileSync(key,generateKeyPairSync('ec',{namedCurve:'P-256'}).publicKey.export({type:'spki',format:'pem'}));
 expect(()=>developmentAppConfig(['--update-public-key',key],env)).toThrow(/Ed25519/);
});
it('allows an explicit Linux local installation with updates unconfigured while preserving Mac key requirements',()=>{
 const {root,key,env}=fixture();
 expect(developmentAppConfig(['--local-install'],{...env,platform:'linux',arch:'x64'})).toMatchObject({host:{root,node:process.execPath},publicKey:null,localInstall:true});
 expect(()=>developmentAppConfig(['--local-install'],env)).toThrow(/only supports Linux/);
 expect(()=>developmentAppConfig(['--local-install','--update-public-key',key],{...env,platform:'linux',arch:'x64'})).toThrow(/without/);
 expect(()=>developmentAppConfig(['--local-install','--local-install'],{...env,platform:'linux',arch:'x64'})).toThrow(/Duplicate/);
});
it('requires matching, intact development builds before packaging',()=>{
 const {root,key,env}=fixture();
 writeFileSync(join(root,'dist/server/extra.js'),'unsealed');
 expect(()=>developmentAppConfig(['--update-public-key',key],env)).toThrow(/integrity/);
 rmSync(join(root,'dist/server/extra.js'));
 const other=fixture();
 const releaseFile=join(other.root,'dist/server/release-info.json');
 writeFileSync(releaseFile,'{}');sealDirectory(join(other.root,'dist/server'));
 expect(()=>developmentAppConfig(['--update-public-key',key,'--host-root',other.root],env)).toThrow();
});
it('reuses the configured local signing identity and refuses an invalid identity instead of silently switching back to ad hoc',()=>{
 const {root,key,env}=fixture(),folder=join(root,'.local');mkdirSync(folder,{recursive:true});
 writeFileSync(join(folder,'desktop-signing.json'),JSON.stringify({identity:'A'.repeat(40)}));
 expect(developmentAppConfig(['--update-public-key',key],env).signIdentity).toBe('A'.repeat(40));
 expect(developmentAppConfig(['--update-public-key',key,'--sign-identity','B'.repeat(40)],env).signIdentity).toBe('B'.repeat(40));
 writeFileSync(join(folder,'desktop-signing.json'),JSON.stringify({identity:'not-an-identity'}));
 expect(()=>developmentAppConfig(['--update-public-key',key],env)).toThrow(/signing identity/);
});
it('inherits the host checkout signing identity when packaging an isolated source snapshot',()=>{
 const source=fixture(),host=fixture(),folder=join(host.root,'.local');mkdirSync(folder,{recursive:true});
 writeFileSync(join(folder,'desktop-signing.json'),JSON.stringify({identity:'C'.repeat(40)}));
 expect(developmentAppConfig(['--update-public-key',source.key,'--host-root',host.root],source.env).signIdentity).toBe('C'.repeat(40));
 writeFileSync(join(folder,'desktop-signing.json'),JSON.stringify({identity:'invalid'}));
 expect(()=>developmentAppConfig(['--update-public-key',source.key,'--host-root',host.root],source.env)).toThrow(/signing identity/);
});
it('requires explicit full-shell intent and keeps local runtime signing configuration outside the app',()=>{
 const {key,env,root}=fixture();const regular=developmentAppConfig(['--update-public-key',key],env);
 expect(regular.fullShell).toBe(false);expect(regular.runtimeSigningKey).toBe(join(root,'.local/cloustra-update-signing/private.pem'));
 expect(developmentAppConfig(['--update-public-key',key,'--full-shell'],env).fullShell).toBe(true);
 expect(()=>developmentAppConfig(['--update-public-key',key,'--runtime-signing-key','relative'],env)).toThrow(/absolute/);
});
