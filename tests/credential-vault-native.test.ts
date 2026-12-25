import {MacCredentialVault} from '../src/server/credential-vault/native';
import {it,expect,vi} from 'vitest';import {spawnSync} from 'node:child_process';import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';import {tmpdir} from 'node:os';import {join,resolve} from 'node:path';
it.skipIf(process.platform!=='darwin')('uses only an isolated keychain; inventory strips the password and locked storage refuses reading',()=>{const dir=mkdtempSync(join(tmpdir(),'butler-vault-native-')),exe=join(dir,'fixture'),chain=join(dir,'fixture.keychain');try{const build=spawnSync('/usr/bin/xcrun',['swiftc','-D','BUTLER_VAULT_TEST',resolve('native/credential-vault/main.swift'),'-o',exe],{encoding:'utf8',timeout:40000});expect(build.status,build.stderr).toBe(0);const run=(action:string,input:unknown={})=>spawnSync(exe,[action,chain],{input:JSON.stringify(input),encoding:'utf8',timeout:10000});expect(run('test-init').status).toBe(0);const record={id:'7e66011e-9921-424f-b1f5-26e7fa3543db',kind:'ssh',name:'Fixture SSH',purpose:'Fixture only',host:'example.invalid',port:22,account:'tester',agentEnabled:true,password:'synthetic-vault-private',updatedAt:'2026-10-26T00:00:00.000Z'};{const put=run('put',{record});expect(put.status,'put '+put.stderr).toBe(0);};const list=run('list');expect(list.status,'list').toBe(0);expect(list.stdout).not.toContain(record.password);expect(JSON.parse(list.stdout).records[0].name).toBe(record.name);expect(run('read',{id:record.id}).status).not.toBe(0);expect(run('put',{record:{...record,password:'synthetic-updated'}}).status).toBe(0);expect(run('read',{id:record.id}).stdout).not.toContain('synthetic-updated');expect(run('remove',{id:record.id}).status).toBe(0);expect(JSON.parse(run('list').stdout).records).toEqual([]);{const put=run('put',{record});expect(put.status,'put '+put.stderr).toBe(0);};expect(run('test-lock').status).toBe(0);const refused=run('read',{id:record.id});expect(refused.status).not.toBe(0);expect(refused.stdout+refused.stderr).not.toContain(record.password);expect(run('test-delete').status).toBe(0);}finally{rmSync(dir,{recursive:true,force:true});}},60000);

it.skipIf(process.platform==='win32')('sends only a record ID and operation to the native API and refuses unexpected fields in replies',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'vault-bridge-')),fixture=join(dir,'fixture');
 try{
  writeFileSync(fixture,'#!'+process.execPath+'\n'+[
   "const body=JSON.parse(require('node:fs').readFileSync(0,'utf8'));",
   "if(process.argv.length!==3||process.argv[2]!=='api')process.exit(2);",
   "const result={ok:true,status:200,body:JSON.stringify(body)};",
   "if(body.operation==='deepseek-models')result.password='fixture';",
   "process.stdout.write(JSON.stringify(result));",
  ].join('\n'),{mode:0o700});
  if(process.platform!=='darwin')vi.stubGlobal('process',Object.create(process,{platform:{value:'darwin'}}));
  const native=new MacCredentialVault(fixture),id='b69a249b-53ab-4aa9-9600-6a7937de37c0';
  const response=await native.api(id,'github-issues');
  expect(JSON.parse(response.body)).toEqual({id,operation:'github-issues'});
  await expect(native.api(id,'deepseek-models')).rejects.toThrow();
  await expect(native.api('invalid','github-issues')).rejects.toThrow();
 }finally{
  vi.unstubAllGlobals();
  rmSync(dir,{recursive:true,force:true});
 }
});

it.skipIf(process.platform!=='darwin')('keeps managed SSH scope and permits only the two fixed, redacted API reads in an isolated Keychain',()=>{
 const dir=mkdtempSync(join(tmpdir(),'butler-api-native-')),exe=join(dir,'fixture'),chain=join(dir,'fixture.keychain');
 const run=(action:string,input:unknown={})=>spawnSync(exe,[action,chain],{
  env:{PATH:'/usr/bin:/bin',BUTLER_VAULT_TEST_API:'1'},input:JSON.stringify(input),encoding:'utf8',timeout:10000,
 });
 try{
  const source=resolve('native/credential-vault/main.swift');
  const check=spawnSync('/usr/bin/xcrun',['swiftc','-typecheck',source],{encoding:'utf8',timeout:40000});
  expect(check.status,check.stderr).toBe(0);
  const build=spawnSync('/usr/bin/xcrun',['swiftc','-D','BUTLER_VAULT_TEST',source,'-o',exe],{encoding:'utf8',timeout:40000});
  expect(build.status,build.stderr).toBe(0);
  expect(run('test-init').status).toBe(0);
  const id='7e66011e-9921-424f-b1f5-26e7fa3543db',project='b69a249b-53ab-4aa9-9600-6a7937de37c0';
  const base={id,name:'Fixture',purpose:'Test',agentEnabled:true,delegationOnly:true,projectIds:[project],password:'synthetic/native-api+token',updatedAt:'2026-12-16T00:00:00.000Z'};
  const ssh={...base,kind:'ssh',host:'example.invalid',port:22,account:'fixture'};
  expect(run('put',{record:ssh}).status).toBe(0);
  expect(run('api',{id,operation:'github-issues'}).status).not.toBe(0);
  const list=run('list');
  expect(JSON.parse(list.stdout).records).toMatchObject([{id,kind:'ssh',delegationOnly:true,projectIds:[project]}]);
  expect(JSON.parse(list.stdout).records[0]).not.toHaveProperty('password');
  const github={...base,kind:'api',provider:'github',resource:'fixture/repository'};
  for(const bad of [{projectIds:['bad']},{projectIds:Array(33).fill(project)},{delegationOnly:false},
   {provider:'other'},{resource:'../repo'},{resource:'team/..'},{resource:'team/other/repo'},{url:'https://other.invalid'}]){
   expect(run('put',{record:{...github,...bad}}).status).not.toBe(0);
  }
  for(const [record,operation,endpoint,other] of [
   [github,'github-issues','https://api.github.com/repos/fixture/repository/issues','deepseek-models'],
   [{...base,kind:'api',provider:'deepseek'},'deepseek-models','https://api.deepseek.com/models','github-issues'],
  ] as const){
   expect(run('put',{record}).status).toBe(0);
   const result=run('api',{id,operation});
   expect(result.status,result.stderr).toBe(0);
   const response=JSON.parse(result.stdout);
   expect(response).toMatchObject({ok:true,status:200});
   expect(JSON.parse(response.body)).toEqual({endpoint,method:'GET',authorization:'Bearer [凭据已隐藏]'});
   expect(result.stderr).not.toContain(base.password);
   expect(run('api',{id,operation:other}).status).not.toBe(0);
   expect(run('api',{id,operation,url:'https://other.invalid'}).status).not.toBe(0);
   expect(run('read',{id}).status).not.toBe(0);
   expect(run('agent',{id,agentEnabled:false}).status).toBe(0);
   expect(run('api',{id,operation}).status).not.toBe(0);
   expect(JSON.parse(run('list').stdout).records).toMatchObject([{id,kind:'api',agentEnabled:false,delegationOnly:true,projectIds:[project]}]);
  }
 }finally{
  run('test-delete');
  rmSync(dir,{recursive:true,force:true});
 }
},90000);
