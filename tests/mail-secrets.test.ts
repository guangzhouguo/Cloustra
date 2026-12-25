import {afterAll,afterEach,beforeAll,expect,it,vi} from 'vitest';
import {chmodSync,mkdirSync,mkdtempSync,readFileSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {MacMailSecretVault} from '../src/server/mail/secrets';

let root:string,helper:string;
beforeAll(()=>{
 mkdirSync('.local',{recursive:true});root=mkdtempSync(resolve('.local/mail-vault-test-'));chmodSync(root,0o700);
 helper=join(root,'ButlerMailVault');
 if(process.platform!=='darwin')return;
 const built=spawnSync('/usr/bin/xcrun',['swiftc','-D','MAIL_VAULT_TEST','native/mail-vault/main.swift','-o',helper],{encoding:'utf8'});
 expect(built.status,built.stderr).toBe(0);
},60000);
afterAll(()=>{if(root)rmSync(root,{recursive:true,force:true});});
afterEach(()=>vi.unstubAllEnvs());

it.skipIf(process.platform!=='darwin')('keeps secrets in private pipes and fixture files; replace cannot resurrect a removed credential',async()=>{
 const fixture=join(root,'fixture');mkdirSync(fixture,{mode:0o700});
 // The native TEST build uses only this private directory, never a Keychain.
 const wrapper=join(root,'fixture-helper');writeFileSync(wrapper,`#!/bin/sh\nexec '${helper}' "$1" '${fixture}'\n`,{mode:0o700});
 const vault=new MacMailSecretVault({executable:wrapper}),id=randomUUID();
 expect(await vault.available()).toBe(true);
 await vault.put(id,{password:'synthetic-private'});expect(await vault.get(id)).toEqual({password:'synthetic-private'});
 expect(statSync(join(fixture,id+'.json')).mode&0o777).toBe(0o600);
 await vault.replace(id,{password:'rotated-private'});expect(await vault.get(id)).toEqual({password:'rotated-private'});
 await vault.remove(id);await expect(vault.replace(id,{password:'must-not-return'})).rejects.toThrow();
 await expect(vault.get(id)).rejects.toThrow();await vault.remove(id);
});

it('does not place a secret in argv or inherited environment and redacts helper errors',async()=>{
 vi.stubEnv('BUTLER_TEST_MAIL_SECRET','synthetic-env-secret');
 const helperPath=join(root,'inspect-helper.cjs'),record=join(root,'ipc.json');
 writeFileSync(helperPath,`#!${process.execPath}\nlet data='';process.stdin.on('data',b=>data+=b);process.stdin.on('end',()=>{const value=JSON.parse(data);require('fs').writeFileSync(${JSON.stringify(record)},JSON.stringify({argv:process.argv.slice(2),env:process.env,keys:Object.keys(value)}),{mode:0o600});process.stderr.write('private-token password');process.stdout.write(JSON.stringify({error:'private-token password'}));process.exitCode=1;});\n`,{mode:0o700});
 const vault=new MacMailSecretVault({executable:helperPath,platform:'darwin'});
 await expect(vault.put(randomUUID(),{password:'private-token'})).rejects.not.toThrow(/private-token|password/);
 const observed=readFileSync(record,'utf8');expect(observed).not.toContain('private-token');expect(JSON.parse(observed).argv).toEqual(['put']);
 expect(observed).not.toContain('synthetic-env-secret');
 // macOS Foundation may inject this encoding variable in the Node fixture.
 const {__CF_USER_TEXT_ENCODING,...environment}=JSON.parse(observed).env;
 expect(environment).toEqual({PATH:'/usr/bin:/bin:/usr/sbin:/sbin'});
});

it('reports unsupported hosts and missing binaries without attempting a credential operation',async()=>{
 const vault=new MacMailSecretVault({platform:'linux',executable:helper});
 expect(await vault.available()).toBe(false);await expect(vault.get(randomUUID())).rejects.toThrow();
 expect(await new MacMailSecretVault({executable:join(root,'absent')}).available()).toBe(false);
});
