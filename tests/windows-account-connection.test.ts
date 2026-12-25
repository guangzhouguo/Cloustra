import {afterEach,describe,expect,it} from 'vitest';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ComputerAccess} from '../src/server/computer-access';
import {privatePath,secureDirectory} from '../src/shared/private-files.mjs';

const roots:string[]=[];
function fixture(){const root=mkdtempSync(join(tmpdir(),'cloustra-windows-account-'));roots.push(root);secureDirectory(root);return root;}
afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});
const origin='https://account.example',id='11111111-1111-4111-8111-111111111111';
const publicKey='ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIKfEYEuigAM3Tv48yoWxDaZq798K+SyXeudIwRRwwBVg';
const enrolled={id,name:'Windows fixture',origin,basePath:`/computers/${id}`,secret:'s'.repeat(43),ssh:{host:'account.example',port:22,user:'butler-computers',remotePort:14330,hostPublicKey:publicKey}};

describe.skipIf(process.platform!=='win32')('Windows account host connection',()=>{
 it('enrolls a Windows host, prepares its preview and retains its private identity on subsequent login',async()=>{
  const dataDir=fixture(),calls:{url:string;body:any}[]=[];let keys=0;
  const options={dataDir,channel:'development' as const,keygen:async(path:string)=>{keys++;writeFileSync(path,'fixture-only-private-key',{mode:0o600});return publicKey;},fetch:async(url:URL|string|Request,init?:RequestInit)=>{
   calls.push({url:String(url),body:JSON.parse(String(init?.body))});
   return new Response(JSON.stringify(String(url).endsWith('/enroll')?enrolled:{hostId:id}));
  }};
  const computer=new ComputerAccess(options);
  expect(await computer.linkAccount({origin,ticket:'t'.repeat(43)})).toEqual({hostId:id,restartRequired:true});
  expect(calls[0]).toMatchObject({url:origin+'/api/account/hosts/enroll',body:{platform:'win32',publicKey}});
  const identity=readFileSync(join(dataDir,'computer-enrollment.json'),'utf8');
  computer.prepareActivation();computer.prepareActivation();
  expect(JSON.parse(readFileSync(join(dataDir,'development-public.json'),'utf8'))).toEqual({origin});
  for(const name of ['computer-enrollment.json','cloud-inbox.json','computer-tunnel.json','development-public.json'])expect(privatePath(join(dataDir,name))).toBe(true);
  const resumed=new ComputerAccess({...options,publicReady:true});
  expect(await resumed.linkAccount({origin,ticket:'u'.repeat(43)})).toEqual({hostId:id,restartRequired:false});
  expect(calls.map(call=>call.url)).toEqual([origin+'/api/account/hosts/enroll',origin+'/api/account/hosts/claim']);
  expect(keys).toBe(1);expect(readFileSync(join(dataDir,'computer-enrollment.json'),'utf8')).toBe(identity);
 });
 it('keeps an existing identity when a revoked account claim is rejected instead of enrolling again',async()=>{
  const dataDir=fixture();let requests=0;
  const computer=new ComputerAccess({dataDir,channel:'development',keygen:async path=>{writeFileSync(path,'fixture-only-private-key',{mode:0o600});return publicKey;},fetch:async()=>{requests++;return new Response(JSON.stringify(enrolled));}});
  await computer.linkAccount({origin,ticket:'t'.repeat(43)});
  const file=join(dataDir,'computer-enrollment.json'),identity=readFileSync(file,'utf8');
  const revoked=new ComputerAccess({dataDir,channel:'development',keygen:async()=>{throw Error('must not generate another identity');},fetch:async url=>{
   requests++;expect(String(url)).toBe(origin+'/api/account/hosts/claim');return new Response(JSON.stringify({error:'此电脑接入已撤销'}),{status:403});
  }});
  await expect(revoked.linkAccount({origin,ticket:'u'.repeat(43)})).rejects.toMatchObject({status:403});
  expect(requests).toBe(2);expect(readFileSync(file,'utf8')).toBe(identity);
 });
});
