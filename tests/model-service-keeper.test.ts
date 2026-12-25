import {afterEach,expect,it,vi} from 'vitest';
import {createHash} from 'node:crypto';
import {mkdtemp,readFile,rm,writeFile,copyFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import express from 'express';
import {ModelService} from '../src/server/model-service.js';
import {modelFile} from '../src/server/model-service-storage.js';
import {modelServiceRoutes} from '../src/server/model-service-routes.js';
import {fixtureKeeper,fixtureKeys} from './model-service-fixture.js';

const cleanup:Array<()=>Promise<unknown>>=[];
afterEach(async()=>{for(const fn of cleanup.splice(0).reverse())await fn();vi.unstubAllGlobals();vi.unstubAllEnvs();});
const otherKeeper=JSON.stringify(['other-account','other-brain']);
const input={baseUrl:'https://fixture.invalid/anthropic',model:'synthetic',apiKey:'fixture-private'};
async function fixture(){
 const dataDir=await mkdtemp(join(tmpdir(),'model-custody-'));
 cleanup.push(()=>rm(dataDir,{recursive:true,force:true}));
 let current:string|null=null,online=true;
 const requireKeeper=vi.fn(async()=>{
  if(!current||!online)throw Error('sensitive-directory-detail');
  return current;
 });
 const keyStore=fixtureKeys();
 const service=await ModelService.open({dataDir,legacyModel:'deepseek-flash',requireKeeper,currentKeeper:()=>current,keyStore});
 cleanup.push(async()=>service.close());
 return {service,keyStore,dataDir,requireKeeper,select:(id:string|null)=>{current=id;},connect:(value:boolean)=>{online=value;}};
}

it('does not read any old credential at boot or accept local settings on a non-keeper',async()=>{
 const {service,keyStore,dataDir,requireKeeper}=await fixture();
 const read=vi.spyOn(keyStore,'read'),create=vi.spyOn(keyStore,'create');
 expect(requireKeeper).not.toHaveBeenCalled();
 const legacy=join(dataDir,'model-service.json');
 const original=JSON.stringify({...input,version:1,connectionRevision:'legacy'});
 await writeFile(legacy,original,{mode:0o600});
 vi.stubEnv('DEEPSEEK_API_KEY','synthetic-environment');
 const app=express();
 app.use((_req,res,next)=>{res.locals.accessMode='local';next();});
 app.use('/api/model-service',modelServiceRoutes(service));
 const server=createServer(app);
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 cleanup.push(async()=>{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));});
 const base='http://127.0.0.1:'+(server.address() as {port:number}).port+'/api/model-service';
 const settings=await (await fetch(base)).json();
 expect(settings).toMatchObject({baseUrl:'',credentialConfigured:false,modelService:{canConfigure:false,custody:'required'}});
 for(const [path,method] of [['/connections','GET'],['/targets','GET'],['/keeper','POST'],['/retry','POST'],['/connections','POST'],['/test','POST'],['','POST']]){
  const result=await fetch(base+path,{method,headers:{'content-type':'application/json'},...(method==='POST'?{body:JSON.stringify(input)}:{})});
  expect(result.status).toBe(403);
  const text=await result.text();
  expect(text).toContain('设置 → 云舱模型');
  expect(text).toContain('解锁个人密码串');
  expect(text).not.toMatch(/fixture-private|synthetic-environment|sensitive-directory-detail/);
 }
 await expect(service.authorizedSnapshot()).rejects.toMatchObject({status:403});
 expect(service.configured()).toBe(false);
 expect(read).not.toHaveBeenCalled();expect(create).not.toHaveBeenCalled();
 expect(await readFile(legacy,'utf8')).toBe(original);
});

it('uses existing managed inference without keeper access or any fallback to local secrets',async()=>{
 const {service,requireKeeper}=await fixture();
 const managed={baseUrl:'http://127.0.0.1:1000',model:'managed',apiKey:'ephemeral',revision:'owner-2'};
 const begin=vi.fn(async()=>({connection:managed,finish:async()=>{}}));
 service.configureManagedInference({view:()=>({model:'managed',models:[],revision:'owner-2'}),check(){},begin});
 service.bindManaged('agent','task');
 const turn=await service.beginManagedTurn('agent','task','managed','turn');
 expect(turn.connection).toBe(managed);
 await turn.finish('completed');
 begin.mockResolvedValueOnce({connection:undefined as any,finish:async()=>{}});
 await expect(service.beginManagedTurn('agent','task','managed','new')).rejects.toThrow(/未使用个人额度/);
 expect(requireKeeper).not.toHaveBeenCalled();
});

it('never adopts an unclaimed model file or environment key, and isolates every account and brain cryptographically',async()=>{
 const {service,dataDir,select}=await fixture();
 const old=modelFile(dataDir);
 const original=JSON.stringify({...input,version:1,connectionRevision:'legacy'});
 await writeFile(old,original,{mode:0o600});
 vi.stubEnv('DEEPSEEK_API_KEY','synthetic-environment');
 select(fixtureKeeper);
 await service.ensureKeeper();
 expect(service.configured()).toBe(false);
 const catalog=service.catalog();
 expect(catalog.legacyPending).toBe(true);
 expect(catalog.keeperDigest).toBe(createHash('sha256').update(fixtureKeeper).digest('hex'));
 await expect(service.authorizedSnapshot()).rejects.toMatchObject({status:503});
 await service.save(input);
 expect((await service.authorizedSnapshot()).apiKey).toBe(input.apiKey);
 expect(await readFile(old,'utf8')).toBe(original);
 const first=modelFile(dataDir,fixtureKeeper),second=modelFile(dataDir,otherKeeper);
 expect(await readFile(first,'utf8')).not.toContain(input.apiKey);
 select(otherKeeper);
 expect(service.configured()).toBe(false);
 expect(()=>service.catalog()).toThrow(/解锁个人密码串/);
 await service.ensureKeeper();
 expect(service.configured()).toBe(false);
 expect(service.catalog().generation).not.toBe(catalog.generation);
 await expect(service.confirmKeeper(catalog.generation)).rejects.toThrow(/刷新/);
 await service.save({...input,apiKey:'other-private'});
 select(fixtureKeeper);await service.ensureKeeper();
 expect((await service.authorizedSnapshot()).apiKey).toBe(input.apiKey);
 await copyFile(first,second);
 select(otherKeeper);await service.ensureKeeper();
 expect(service.configured()).toBe(false);
 await expect(service.save(input)).rejects.toMatchObject({status:503});
});

it('rechecks custody when asynchronous writes finish, before probes and on each personal task',async()=>{
 const {service,keyStore,dataDir,select,connect}=await fixture();
 select(fixtureKeeper);await service.ensureKeeper();
 const create=keyStore.create;
 const inject=vi.spyOn(keyStore,'create').mockImplementationOnce(async value=>{
  const id=await create(value);select(null);return id;
 });
 const remove=vi.spyOn(keyStore,'remove');
 await expect(service.save(input)).rejects.toMatchObject({status:403});
 expect(inject).toHaveBeenCalledOnce();
 expect(remove).toHaveBeenCalledOnce();
 expect(existsSync(modelFile(dataDir,fixtureKeeper))).toBe(false);
 select(fixtureKeeper);await service.ensureKeeper();await service.save(input);
 const fetch=vi.fn();vi.stubGlobal('fetch',fetch);
 connect(false);
 await expect(service.test({...input,apiKey:''})).rejects.toMatchObject({status:403});
 expect(fetch).not.toHaveBeenCalled();
 expect(service.configured()).toBe(false);
 connect(true);await service.ensureKeeper();
 service.bindManaged('agent','task');
 connect(false);
 await expect(service.beginManagedTurn('agent','task',input.model,'turn')).rejects.toMatchObject({status:403});
 expect(service.inferenceInventory().inFlight).toBe(0);
 expect(service.configured()).toBe(false);
});
