import {pathToFileURL} from 'node:url';
import {privateTemp as mkdtempSync} from './helpers/private-temp';
import {it,expect,vi} from 'vitest';import {rmSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';import {startSessionBridge} from '../src/server/session-mcp/transport';import {callTool,toolDefinitions} from '../src/server/tools';import {CredentialUsage} from '../src/server/credential-vault/usage';
it('lets per-Session runtimes use the same explicit host bridge while exposing no password tool',async()=>{const root=mkdtempSync(join(tmpdir(),'vault-global-tools-'));const seen:unknown[]=[];const host=await startSessionBridge(root,async(name,args)=>{seen.push({name,args});return {records:[{name:'Host deployment',purpose:'Development'}]};});vi.stubEnv('MAC_BUTLER_HOST_DATA_DIR',root);vi.stubEnv('MAC_BUTLER_DATA_DIR',join(root,'agent-runtimes','one'));try{expect(await callTool('butler_credentials_list',{})).toEqual({records:[{name:'Host deployment',purpose:'Development'}]});vi.stubEnv('MAC_BUTLER_DATA_DIR',join(root,'agent-runtimes','two'));await callTool('butler_credentials_list',{});expect(seen).toHaveLength(2);expect(toolDefinitions.some(t=>t.name==='butler_host_unlock')).toBe(true);expect(toolDefinitions.some(t=>/password|export/.test(t.name))).toBe(false);}finally{vi.unstubAllEnvs();await host.close();rmSync(root,{recursive:true,force:true});}});
it('bounds local usage at 1000 rows and exposes only the latest 50',()=>{const root=mkdtempSync(join(tmpdir(),'vault-usage-')),usage=new CredentialUsage(join(root,'usage.sqlite'));try{for(let i=0;i<1005;i++)usage.record('id-'+i,'ssh-run',true?'success':'failed');const list=usage.list();expect(list).toHaveLength(50);expect(list[0].credentialId).toBe('id-1004');expect(list[49].credentialId).toBe('id-955');}finally{usage.close();rmSync(root,{recursive:true,force:true});}});
it('provides the same wrapped actions from a different project working directory without accepting passwords',async()=>{const {execFile}=await import('node:child_process'),{promisify}=await import('node:util'),{resolve}=await import('node:path');const run=promisify(execFile),root=mkdtempSync(join(tmpdir(),'vault-cli-'));const host=await startSessionBridge(root,async(name,args)=>({name,args}));try{const value=await run(process.execPath,['--import',pathToFileURL(resolve('node_modules/tsx/dist/loader.mjs')).href,resolve('src/server/credential-vault/cli.ts'),'--data-dir',root,'list'],{cwd:tmpdir(),timeout:10000});expect(JSON.parse(value.stdout)).toEqual({name:'butler_credentials_list',args:{}});await expect(run(process.execPath,['--import',pathToFileURL(resolve('node_modules/tsx/dist/loader.mjs')).href,resolve('src/server/credential-vault/cli.ts'),'--data-dir',root,'password'],{cwd:tmpdir(),timeout:10000})).rejects.toThrow();}finally{await host.close();rmSync(root,{recursive:true,force:true});}});

it('exposes only the fixed sudo invocation on a Linux host',async()=>{
 const {execFile}=await import('node:child_process'),{promisify}=await import('node:util'),{resolve}=await import('node:path');
 const run=promisify(execFile),root=mkdtempSync(join(tmpdir(),'vault-sudo-cli-')),seen:unknown[]=[];
 const host=await startSessionBridge(root,async(name,args)=>{seen.push({name,args});return {ok:true};});
 const id=crypto.randomUUID(),linux=process.platform==='linux';
 const cli=(...extra:string[])=>run(process.execPath,[
  '--import',pathToFileURL(resolve('node_modules/tsx/dist/loader.mjs')).href,resolve('src/server/credential-vault/cli.ts'),'--data-dir',root,
  'sudo','--id',id,'--operation','restart','--unit','nginx.service',...extra,
 ],{cwd:tmpdir(),timeout:10000});
 try{
  expect(toolDefinitions.some(t=>t.name==='butler_sudo_run')).toBe(linux);
  await expect(cli('--password','fixture')).rejects.toThrow();
  expect(seen).toEqual([]);
  if(linux){
   expect(JSON.parse((await cli()).stdout)).toEqual({ok:true});
   expect(seen).toEqual([{name:'butler_sudo_run',args:{id,operation:'restart',unit:'nginx.service'}}]);
  }else{
   await expect(cli()).rejects.toThrow();
   expect(seen).toEqual([]);
  }
 }finally{await host.close();rmSync(root,{recursive:true,force:true});}
});
