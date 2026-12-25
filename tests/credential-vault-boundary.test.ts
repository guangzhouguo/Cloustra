import {beforeAll,afterAll,it,expect} from 'vitest';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,rmSync,existsSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';

let root:string,exe:string,chain:string,ssh:string;
const record={id:'7e66011e-9921-424f-b1f5-26e7fa3543db',kind:'ssh',name:'Fixture',purpose:'Tests',host:'example.invalid',account:'tester',port:2222,password:'synthetic-boundary-secret',agentEnabled:true,updatedAt:'2026-10-26T00:00:00.000Z'};
const run=(action:string,input:unknown={},executable=ssh,timeout=10000)=>spawnSync(exe,[action,chain],{env:{...process.env,BUTLER_VAULT_TEST_SSH:executable},input:JSON.stringify(input),encoding:'utf8',timeout});
beforeAll(()=>{
 if(process.platform!=='darwin')return;
 root=mkdtempSync(join(tmpdir(),'vault-boundary-'));exe=join(root,'helper');chain=join(root,'fixture.keychain');ssh=join(root,'ssh');
 const build=spawnSync('/usr/bin/xcrun',['swiftc','-D','BUTLER_VAULT_TEST',resolve('native/credential-vault/main.swift'),'-o',exe],{encoding:'utf8',timeout:40000});expect(build.status,build.stderr).toBe(0);
 expect(run('test-init').status).toBe(0);
 writeFileSync(ssh,`#!${process.execPath}
const {spawnSync}=require('node:child_process');
const first=spawnSync(process.env.SSH_ASKPASS,["tester@example.invalid's password:"],{encoding:'utf8',env:process.env,timeout:2000});
const second=spawnSync(process.env.SSH_ASKPASS,["Password:"],{encoding:'utf8',env:process.env,timeout:1000});
console.log(JSON.stringify({args:process.argv.slice(2),once:first.stdout==='synthetic-boundary-secret',secondRefused:second.status!==0,echo:first.stdout,privateDir:process.env.BUTLER_SSH_PRIVATE,envHasSecret:Object.values(process.env).includes('synthetic-boundary-secret')}));
`,{mode:0o700});
},45000);
afterAll(()=>{if(root){run('test-delete');rmSync(root,{recursive:true,force:true});}});

it.skipIf(process.platform!=='darwin')('keeps Keychain authentication inside the native action and refuses password export',()=>{
 expect(run('put',{record}).status).toBe(0);
 const leaked=run('read',{id:record.id});expect(leaked.status).not.toBe(0);expect(leaked.stdout).not.toContain(record.password);
 const used=run('ssh',{id:record.id,command:'whoami'});expect(used.status,used.stderr).toBe(0);
 expect(used.stdout).not.toContain(record.password);const result=JSON.parse(used.stdout),value=JSON.parse(result.stdout);
 expect(result.ok).toBe(true);expect(value).toMatchObject({once:true,secondRefused:true,envHasSecret:false});expect(value.args.slice(0,2)).toEqual(['-F','/dev/null']);
 expect(value.args).toContain('StrictHostKeyChecking=yes');expect(value.args).toContain('2222');expect(value.args.at(-2)).toBe(record.host);expect(value.args.at(-1)).toBe('whoami');expect(existsSync(value.privateDir)).toBe(false);
 expect(run('ssh',{id:record.id,command:'whoami',host:'other.invalid'}).status).not.toBe(0);
 expect(run('agent',{id:record.id,agentEnabled:false}).status).toBe(0);
 expect(run('ssh',{id:record.id,command:'whoami'}).status).not.toBe(0);
 expect(JSON.parse(run('list').stdout).records[0].agentEnabled).toBe(false);
});
it.skipIf(process.platform!=='darwin')('cleans private pipes on launch failure, excessive output and timeout without retrying',()=>{
 expect(run('put',{record}).status).toBe(0);
 expect(run('ssh',{id:record.id,command:'whoami'},join(root,'missing')).status).not.toBe(0);
 const overflow=join(root,'overflow');writeFileSync(overflow,`#!${process.execPath}\nprocess.stdout.write('x'.repeat(70000));`,{mode:0o700});
 const large=run('ssh',{id:record.id,command:'whoami'},overflow);expect(large.status,large.stderr).toBe(0);expect(JSON.parse(large.stdout)).toMatchObject({ok:false,stdout:'',truncated:true,uncertain:true});
 const slow=join(root,'slow');writeFileSync(slow,`#!${process.execPath}\nsetTimeout(()=>{},30000);`,{mode:0o700});
 const timed=run('ssh',{id:record.id,command:'whoami'},slow,28000);expect(timed.status,timed.stderr).toBe(0);expect(JSON.parse(timed.stdout)).toMatchObject({ok:false,stdout:'',uncertain:true});
 expect(readdirSync(root).filter(name=>name.startsWith('butler-ssh-'))).toEqual([]);
},30000);
it.skipIf(process.platform!=='darwin')('replaces credentials without exposing them and refuses use after storage locks',()=>{
 expect(run('put',{record:{...record,password:'different-fixture'}}).status).toBe(0);
 const result=JSON.parse(run('ssh',{id:record.id,command:'whoami'}).stdout);
 expect(result.stdout).not.toContain('different-fixture');expect(JSON.parse(result.stdout).once).toBe(false);
 expect(run('test-lock').status).toBe(0);
 const refused=run('ssh',{id:record.id,command:'whoami'});expect(refused.status).not.toBe(0);expect(refused.stdout).not.toContain('different-fixture');
});
