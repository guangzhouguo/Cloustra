import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {copyFile,link,readFile,rm,stat,writeFile} from 'node:fs/promises';
import {privateTemp,shareFixtureDirectory} from './helpers/private-temp';
import {privatePath} from '../src/shared/private-files.mjs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import express from 'express';
import {fixtureKeys,fixtureKeeper} from './model-service-fixture';
import {travelFile,type ModelKeyStore} from '../src/server/model-service-storage';
import {TravelSettings,travelSourceRoutes} from '../src/server/travel/source-settings';
import {travelKeys,travelSetting} from '../src/server/travel/source-context';
import {checkSource} from '../src/server/travel/source-check';
import {fliggyLimitedUntil} from '../src/server/travel/fliggy-search';
import {publicPage} from '../src/server/travel/public-page';
import {QuoteCache} from '../src/server/travel/quote-cache';

vi.mock('../src/server/travel/public-page.js',()=>({publicPage:vi.fn()}));
vi.mock(import('../src/server/travel/fliggy-search.js'),async orig=>({...await orig(),fliggyLimitedUntil:vi.fn(()=>0)}));
function deferred<T>(){
  let resolve!:(v:T)=>void;
  const promise=new Promise<T>(done=>{resolve=done;});
  return {resolve,promise};
}
let root:string,active:string|null,keyStore:ModelKeyStore;
function settings(probe?:ConstructorParameters<typeof TravelSettings>[1]){
  return new TravelSettings(root,probe,{
    keyStore,currentKeeper:()=>active,requireKeeper:async()=>{
      if(!active)throw Error('unpaired');
      return active;
    },
  });
}
const signal=new AbortController().signal;
beforeEach(async()=>{
  active=fixtureKeeper;keyStore=fixtureKeys();
  root=privateTemp(join(tmpdir(),'travel-source-'));
  for(const name of [...Object.values(travelKeys),'CLOUSTRA_MAP_PROVIDER'])vi.stubEnv(name,undefined);
});
afterEach(async()=>{
  await rm(root,{recursive:true,force:true});
  vi.resetAllMocks();vi.unstubAllEnvs();vi.useRealTimers();
});

it.skipIf(process.platform!=='win32')('refuses shared Windows travel credentials and never writes to a shared directory',async()=>{
  const host=settings();
  const saved=await host.update({action:'save',id:'amap',key:'synthetic-map',revision:(await host.view()).revision},signal);
  const file=travelFile(root,fixtureKeeper);
  shareFixtureDirectory(file);
  await expect(settings().view()).rejects.toMatchObject({status:503});
  await rm(file);
  shareFixtureDirectory(root);
  await expect(host.update({action:'save',id:'amap',key:'another-map',revision:saved.revision},signal)).rejects.toMatchObject({status:503});
  await expect(stat(file)).rejects.toMatchObject({code:'ENOENT'});
},30000);

it('rejects a second hard link to encrypted travel settings',async()=>{
  const host=settings();
  await host.update({action:'save',id:'amap',key:'synthetic-map',revision:(await host.view()).revision},signal);
  const file=travelFile(root,fixtureKeeper);
  await link(file,join(root,'alias'));
  await expect(settings().view()).rejects.toMatchObject({status:503});
});

it('pins active lookups and uses only encrypted, account-bound travel keys even after removing them',async()=>{
  vi.stubEnv('CLOUSTRA_AMAP_KEY','env-amap');
  const host=settings();
  const before=await host.view();
  expect(before.keys.amap).toBe('missing');
  expect(before.activeMap).toBeUndefined();
  const saved=await host.update({action:'save',id:'amap',key:'prior-amap',revision:before.revision},signal);
  expect(saved.activeMap).toBe('高德');
  const snapshot=deferred<void>(),entered=deferred<void>();
  const old=host.run(async cache=>{entered.resolve();await snapshot.promise;return [cache,travelSetting('CLOUSTRA_AMAP_KEY')] as const;});
  await entered.promise;
  const after=await host.update({action:'save',id:'amap',key:'new-private-amap',revision:saved.revision},signal);
  snapshot.resolve();
  const [cache,original]=await old;
  expect(original).toBe('prior-amap');
  expect(await host.run(next=>next)).not.toBe(cache);
  expect(after.keys.amap).toBe('saved');
  expect(JSON.stringify(after)).not.toContain('private-amap');
  const reopened=settings();
  expect(await reopened.run(()=>travelSetting('CLOUSTRA_AMAP_KEY'))).toBe('new-private-amap');
  expect(process.env.CLOUSTRA_AMAP_KEY).toBe('env-amap');
  expect(await readFile(travelFile(root,fixtureKeeper),'utf8')).not.toContain('new-private-amap');
  if(process.platform==='win32')expect(privatePath(travelFile(root,fixtureKeeper))).toBe(true);
  else expect((await stat(travelFile(root,fixtureKeeper))).mode&0o777).toBe(0o600);
  await expect(host.update({revision:before.revision,action:'map',map:'off'},signal)).rejects.toMatchObject({status:409});
  await expect(host.update({revision:after.revision,action:'map',map:'baidu'},signal)).rejects.toMatchObject({status:400});
  const both=await host.update({revision:after.revision,action:'save',id:'baidu',key:'another-local-key'},signal);
  expect(both.activeMap).toBeUndefined();
  const selected=await host.update({revision:both.revision,action:'map',map:'baidu'},signal);
  expect(selected.activeMap).toBe('百度');
  const removed=await host.update({revision:selected.revision,action:'remove',id:'baidu'},signal);
  expect(removed.map).toBe('off');expect(removed.activeMap).toBeUndefined();
  expect((await host.update({revision:removed.revision,action:'remove',id:'amap'},signal)).keys.amap).toBe('missing');
});

it('leaves historical files untouched, blocks unpaired devices and still runs public lookups',async()=>{
  const file=join(root,'travel-services.json');
  const old=JSON.stringify({map:'amap',keys:{amap:'unbound-old-amap'}});
  await writeFile(file,old,{mode:0o600});
  vi.stubEnv('CLOUSTRA_AMAP_KEY','unbound-environment');
  const probe=vi.fn(),host=settings(probe);
  const {revision,keys}=await host.view();
  expect(keys.amap).toBe('missing');
  const lookup=vi.fn(()=>travelSetting('CLOUSTRA_AMAP_KEY'));
  expect(await host.run(lookup)).toBeUndefined();
  active=null;
  for(const other of [host,new TravelSettings(root,probe)]){
    await expect(other.view()).rejects.toMatchObject({status:403});
    for(const action of ['save','activateMap']){
      await expect(other.update({action,id:'amap',key:'unpaired-candidate',revision},signal)).rejects.toMatchObject({status:403});
    }
    expect(await other.run(lookup)).toBeUndefined();
  }
  expect(lookup).toHaveBeenCalledTimes(3);
  expect(probe).not.toHaveBeenCalled();
  expect(await readFile(file,'utf8')).toBe(old);
  await expect(stat(travelFile(root,fixtureKeeper))).rejects.toMatchObject({code:'ENOENT'});
});

it('never lends travel keys to other accounts, paired devices or a demoted keeper',async()=>{
  const host=settings(),key='registered-fixture-key';
  const {revision}=await host.view();
  const saved=await host.update({action:'save',id:'amap',key,revision},signal);
  const read=vi.spyOn(keyStore,'read');
  const lookup=()=>travelSetting('CLOUSTRA_AMAP_KEY');
  for(const owner of ['account:another','pair:device','remote:device','']){
    expect(await host.run(lookup,owner)).toBeUndefined();
  }
  expect(read).not.toHaveBeenCalled();
  expect(await host.run(lookup,'account:'+JSON.parse(fixtureKeeper)[0])).toBe(key);
  await host.run(async()=>{
    expect(lookup()).toBe(key);
    active=null;
    expect(lookup()).toBeUndefined();
  });
  read.mockClear();
  expect(await host.run(lookup)).toBeUndefined();
  await expect(host.view()).rejects.toMatchObject({status:403});
  expect(read).not.toHaveBeenCalled();
  active=JSON.stringify(['another-account',JSON.parse(fixtureKeeper)[1]]);
  expect((await host.view()).keys.amap).toBe('missing');
  await expect(host.update({action:'remove',id:'amap',revision:saved.revision},signal)).rejects.toMatchObject({status:409});
  await copyFile(travelFile(root,fixtureKeeper),travelFile(root,active));
  await expect(host.view()).rejects.toMatchObject({status:503});
  expect(await host.run(lookup)).toBeUndefined();
  active=fixtureKeeper;
  expect(await host.run(lookup)).toBe(key);
  const ciphertext=await readFile(travelFile(root,fixtureKeeper));
  read.mockRejectedValue(Error('locked'));
  await expect(host.view()).rejects.toMatchObject({status:503});
  expect(await host.run(lookup)).toBeUndefined();
  expect(await readFile(travelFile(root,fixtureKeeper))).toEqual(ciphertext);
});

it('rechecks ownership after validation and again before committing the encrypted file',async()=>{
  const remove=vi.spyOn(keyStore,'remove');
  const host=settings(async()=>{active=null;return {status:'ok',message:'sample'};});
  const {revision}=await host.view();
  const edit={action:'activateMap',id:'amap',key:'pending-private',revision};
  await expect(host.update(edit,signal)).rejects.toMatchObject({status:403});
  expect(remove).not.toHaveBeenCalled();
  active=fixtureKeeper;
  const create=keyStore.create;
  keyStore.create=async value=>{active=null;return create(value);};
  await expect(host.update({...edit,action:'save'},signal)).rejects.toMatchObject({status:403});
  expect(remove).toHaveBeenCalledTimes(1);
  await expect(stat(travelFile(root,fixtureKeeper))).rejects.toMatchObject({code:'ENOENT'});
});

it('does not silently activate maps on invalid saved data or overwrite that data',async()=>{
  vi.stubEnv('CLOUSTRA_AMAP_KEY','test-key');
  await writeFile(travelFile(root,fixtureKeeper),'malformed',{mode:0o600});
  const host=settings();
  await expect(host.view()).rejects.toMatchObject({status:503});
  expect(await host.run(()=>travelSetting('CLOUSTRA_MAP_PROVIDER'))).toBe('off');
});

it('tests a candidate with both official fares before atomically installing and selecting it',async()=>{
  vi.stubEnv('CLOUSTRA_BAIDU_MAP_AK','prior-map');
  const host=settings();
  const before=await host.view();
  const edit={action:'activateMap',id:'amap',key:'test-map-candidate',revision:before.revision};
  const request=vi.mocked(publicPage);
  const answer=(data:object)=>request.mockResolvedValueOnce(JSON.stringify({status:'1',...data}));
  function sample(price:string){
    for(const location of ['116.38,39.87','116.32,39.89'])answer({geocodes:[{location,citycode:'010'}]});
    answer({route:{taxi_cost:'29',paths:[{duration:'1080',tolls:'9'}]}});
    const line={name:'地铁7号线',departure_stop:{name:'甲'},arrival_stop:{name:'乙'}};
    answer({route:{transits:[{duration:'1320',cost:price,segments:[{bus:{buslines:[line]}}]}]}});
  }
  sample('');
  await expect(host.update(edit,signal)).rejects.toMatchObject({status:422,message:expect.stringContaining('未返回')});
  expect(await host.view()).toEqual(before);
  await expect(stat(travelFile(root,fixtureKeeper))).rejects.toMatchObject({code:'ENOENT'});
  sample('4');
  const result=await host.update(edit,signal);
  expect(request).toHaveBeenCalledTimes(8);
  expect(request.mock.calls.every(([url])=>new URL(url).searchParams.get('key')===edit.key)).toBe(true);
  expect(result.checks.amap).toMatchObject({status:'ok',message:expect.stringMatching(/打车约 18 分钟.*¥29.*公交约 22 分钟.*¥4/)});
  expect(JSON.stringify(result)).not.toContain(edit.key);
  expect(await settings().view()).toMatchObject({map:'amap',activeMap:'高德',keys:{amap:'saved',baidu:'missing'}});
});

it('isolates an in-flight map validation and discards cancelled or superseded activations',async()=>{
  const gate=deferred<void>(),entered=deferred<void>();
  const host=settings(async()=>{
    entered.resolve();
    expect(travelSetting('CLOUSTRA_BAIDU_MAP_AK')).toBe('candidate-only');
    await gate.promise;
    return {status:'ok',message:'sample'};
  });
  const edit={action:'activateMap',id:'baidu',key:'candidate-only',revision:(await host.view()).revision};
  const pending=host.update(edit,signal);
  await entered.promise;
  expect(await host.run(()=>travelSetting('CLOUSTRA_BAIDU_MAP_AK'))).toBeUndefined();
  await expect(host.update(edit,signal)).rejects.toMatchObject({status:429});
  const disabled=await host.update({action:'map',map:'off',revision:edit.revision},signal);
  gate.resolve();
  await expect(pending).rejects.toMatchObject({status:409});
  const controller=new AbortController();
  const cancelled=host.update({...edit,revision:disabled.revision},controller.signal);
  controller.abort();
  await expect(cancelled).rejects.toMatchObject({name:'AbortError'});
  expect(await host.view()).toEqual(disabled);
  expect((await settings().view()).keys.baidu).toBe('missing');
});

it('tests the configured source with non-personal inputs and redacts failures',async()=>{
  const host=settings();
  expect((await checkSource('serpapi',signal)).status).toBe('unconfigured');
  expect(publicPage).not.toHaveBeenCalled();
  const token='fixture-token-1234';
  const {revision}=await host.update({action:'save',id:'serpapi',key:token,revision:(await host.view()).revision},signal);
  vi.mocked(publicPage).mockRejectedValue(Object.assign(Error(token),{httpStatus:401}));
  const result=await host.update({action:'test',id:'serpapi',revision},signal);
  expect(result.checks.serpapi?.status).toBe('denied');
  expect(JSON.stringify(result)).not.toContain(token);
  const url=new URL(vi.mocked(publicPage).mock.calls[0][0]);
  expect(url.searchParams.get('api_key')).toBe(token);
  expect(url.searchParams.get('departure_id')).toBe('PVG');
  expect(url.searchParams.get('arrival_id')).toBe('NRT');
  vi.mocked(fliggyLimitedUntil).mockReturnValue(Date.now()+2000);
  expect((await host.view()).limitedUntil.fliggy).toBeGreaterThan(Date.now());
});

it('prevents a stale connection test from showing success after a key change',async()=>{
  const gate=deferred<void>(),entered=deferred<void>();
  const host=settings(async()=>{entered.resolve();await gate.promise;return {status:'ok',message:'sample'};});
  const input={revision:(await host.view()).revision,action:'test',id:'fliggy'};
  const first=host.update(input,signal);
  await entered.promise;
  await expect(host.update(input,signal)).rejects.toMatchObject({status:429});
  await host.update({...input,action:'save',key:'changed-key'},signal);
  gate.resolve();
  await expect(first).rejects.toMatchObject({status:409});
  expect((await host.view()).checks).toEqual({});
});

it('keeps configuration local and never returns malformed request bodies, paths or API keys',async()=>{
  const app=express();
  app.use((req,res,next)=>{res.locals.accessMode=req.header('mode');next();});
  app.use('/sources',travelSourceRoutes(settings()));
  const server=createServer(app);
  await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
  const url='http://127.0.0.1:'+(server.address() as {port:number}).port+'/sources';
  const call=(mode:string,body?:string)=>fetch(url,{method:body?'POST':'GET',headers:{mode,'Content-Type':'application/json'},body});
  try{
    const info=await call('local');
    expect(info.headers.get('cache-control')).toBe('no-store');
    const {revision}=await info.json();
    const secret='fixture-never-return';
    const request=JSON.stringify({action:'save',revision,id:'fliggy',key:secret});
    const activate=JSON.stringify({action:'activateMap',revision,id:'amap',key:secret});
    for(const mode of ['remote','public','unknown']){
      expect((await call(mode)).status).toBe(403);
      expect((await call(mode,request)).status).toBe(403);
      expect((await call(mode,activate)).status).toBe(403);
    }
    expect(vi.mocked(publicPage)).not.toHaveBeenCalled();
    vi.mocked(publicPage).mockResolvedValue(JSON.stringify({status:'0',infocode:'10010',info:secret}));
    const denied=await call('local',activate);
    expect(denied.status).toBe(422);
    const message=await denied.text();
    expect(message).toContain('工单');
    expect(message).not.toContain(secret);
    expect((await (await call('local')).json()).revision).toBe(revision);
    for(const invalid of [request.slice(0,-1),request.replace('save','unknown'),request.replace('fliggy','https://example.org/')]){
      const response=await call('local',invalid);
      expect(response.status).toBe(400);expect(await response.text()).not.toContain(secret);
    }
    const result=await call('local',request);
    expect(result.status).toBe(200);expect(await result.text()).not.toContain(secret);
    active=null;
    for(const response of [await call('local'),await call('local',request)]){
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({error:'请连接本账号的主机，在主机设置出行密钥。其他设备仍可查询公开来源。'});
    }
  }finally{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));}
});

it('coalesces requests without sharing cancellation, expires valid results, and never caches empty or invalid prices',async()=>{
  vi.useFakeTimers({toFake:['Date']});
  const c=new QuoteCache<{price:number|null}>(o=>o.price!==null);
  const gate=deferred<{price:number|null}>();
  const request=vi.fn((s:AbortSignal)=>gate.promise.then(v=>{s.throwIfAborted();return v;}));
  const first=new AbortController();
  const p1=c.load('a',first.signal,false,request),p2=c.load('a',signal,false,request);
  first.abort();
  await expect(p1).rejects.toThrow();
  gate.resolve({price:82});const quote=await p2;
  expect(quote.price).toBe(82);quote.price=100;
  expect(await c.load('a',signal,false,request)).toEqual({price:82});
  expect(request).toHaveBeenCalledTimes(1);
  vi.setSystemTime(Date.now()+120001);
  await c.load('a',signal,false,request);
  expect(request).toHaveBeenCalledTimes(2);
  request.mockResolvedValueOnce({price:null});
  await c.load('a',signal,true,request);
  await c.load('a',signal,false,request);
  expect(request).toHaveBeenCalledTimes(4);
});
