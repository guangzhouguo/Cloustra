import {randomUUID} from 'node:crypto';
import {existsSync} from 'node:fs';
import {ensureSettingsDirectory,travelFile,travelStorage,type ModelKeyStore} from '../model-service-storage.js';
import express,{type ErrorRequestHandler} from 'express';
import {z} from 'zod';
import {keyedSources,travelSourceIds,type TravelCheck,type TravelSourceState,type TravelSourceId} from '../../shared/travel-sources.js';
import {travelKeys,withTravelSettings,type TravelEnvironment} from './source-context.js';
import {mapProvider} from './transit.js';
import {checkSource} from './source-check.js';
import {fliggyLimitedUntil} from './fliggy-search.js';
import {lccLimitedUntil} from './lcc-flights.js';
import {googleLimitedUntil} from './google-flight-page.js';
import {didiLimitedUntil} from './didi.js';
import {tourmindLimitedUntil} from './tourmind.js';
import {TravelCache} from './lookup.js';

const choice=z.enum(['amap','baidu','off','auto']);
const key=z.string().trim().regex(/^[!-~]{6,512}$/);
const profile=z.strictObject({map:choice,keys:z.partialRecord(z.enum(keyedSources),key)});
const revision=z.uuid();
const edit=z.discriminatedUnion('action',[
  z.strictObject({action:z.literal('save'),id:z.enum(keyedSources),key,revision}),
  z.strictObject({action:z.literal('activateMap'),id:z.enum(['amap','baidu']),key,revision}),
  z.strictObject({action:z.literal('remove'),id:z.enum(keyedSources),revision}),
  z.strictObject({action:z.literal('map'),map:choice,revision}),
  z.strictObject({action:z.literal('test'),id:z.enum(travelSourceIds),revision}),
]);
const failure=(status:number)=>Object.assign(Error('出行服务配置不可用。'),{status});
// Only diagnostics produced by the fixed map sample can reach the client.
// Fetch errors, provider payloads and request bodies never go through this path.
class MapActivationError extends Error{readonly status=422;}

type Profile=z.infer<typeof profile>;
type Keeper={
  requireKeeper:()=>Promise<string>;
  currentKeeper:()=>string|null;
  keyStore?:ModelKeyStore;
};

function ownsSettings(binding:string,owner?:string){
  if(owner===undefined)return true; // authenticated local request
  try{
    const account=JSON.parse(binding)[0];
    return typeof account==='string'&&!!account&&owner==='account:'+account;
  }catch{return false;}
}

export class TravelSettings {
  private revision:string=randomUUID();
  private binding?:string;
  private saving=false;
  private checking=new Set<TravelSourceId>();
  private checks:TravelSourceState['checks']={};
  private cache=new TravelCache();
  private publicCache=new TravelCache();
  constructor(private dir:string,private probe=checkSource,private keeper?:Keeper){}

  private async authorize(expected?:string){
    const binding=await this.keeper?.requireKeeper().catch(()=>null);
    if(!binding||this.keeper?.currentKeeper()!==binding||expected&&expected!==binding)throw failure(403);
    return binding;
  }
  private async load(expected?:string){
    const binding=await this.authorize(expected);
    // Historical files and process keys have no account binding. Never adopt
    // them or modify them when this installation changes accounts.
    if(this.binding!==binding){
      this.binding=binding;
      this.revision=randomUUID();
      this.cache=new TravelCache();
      this.checks={};
    }
    const revision=this.revision;
    const storage=travelStorage(this.dir,binding,profile,this.keeper?.keyStore);
    const config:Profile=(await storage.read().catch(()=>{throw failure(503);}))??{map:'auto',keys:{}};
    if(this.keeper?.currentKeeper()!==binding)throw failure(403);
    if(this.revision!==revision)throw failure(409);
    return {binding,storage,config};
  }
  private scoped<T>(binding:string,config:Profile,fn:()=>T){
    // Keep a lookup on its original revision. Stop exposing its keys if the
    // connector or account changes while providers are still being queried.
    const env:TravelEnvironment={CLOUSTRA_MAP_PROVIDER:config.map==='auto'?undefined:config.map};
    for(const id of keyedSources)Object.defineProperty(env,travelKeys[id],{
      get:()=>this.keeper?.currentKeeper()===binding?config.keys[id]:undefined,
    });
    return withTravelSettings(env,fn);
  }
  async run<T>(fn:(cache:TravelCache)=>T,owner?:string):Promise<T>{
    // Public queries must work even before pairing or while the keyring is
    // locked. An empty async context also prevents process.env fallbacks.
    const current=this.keeper?.currentKeeper();
    let state;
    if(current&&ownsSettings(current,owner)&&existsSync(travelFile(this.dir,current))){
      state=await this.load(current).catch(()=>null);
    }
    if(!state)return withTravelSettings({CLOUSTRA_MAP_PROVIDER:'off'},()=>fn(this.publicCache));
    return this.scoped(state.binding,state.config,()=>fn(this.cache));
  }
  async view(){
    const {binding,config}=await this.load();
    return this.describe(binding,config);
  }
  private describe(binding:string,config:Profile):TravelSourceState{
    if(this.keeper?.currentKeeper()!==binding)throw failure(403);
    const keys={} as TravelSourceState['keys'];
    for(const id of keyedSources)keys[id]=config.keys[id]?'saved':'missing';
    const checks={...this.checks};
    const limitedUntil:TravelSourceState['limitedUntil']={};
    for(const [id,until] of [['didi',didiLimitedUntil()],['tourmindAir',tourmindLimitedUntil(true)],['tourmindHotel',tourmindLimitedUntil(false)],['fliggy',fliggyLimitedUntil()],['google',googleLimitedUntil()],['lcc',lccLimitedUntil()]] as const){
      if(until>Date.now())limitedUntil[id]=until;
    }
    return {supported:travelSourceIds,revision:this.revision,map:config.map,activeMap:this.scoped(binding,config,mapProvider),keys,checks,limitedUntil};
  }
  async update(value:unknown,signal:AbortSignal):Promise<TravelSourceState>{
    const parsed=edit.safeParse(value);
    if(!parsed.success)throw failure(400);
    const input=parsed.data;
    const {binding,config,storage}=await this.load();
    signal.throwIfAborted();
    if(this.saving||input.revision!==this.revision)throw failure(409);
    let verified:TravelCheck|undefined;
    if(input.action==='test'||input.action==='activateMap'){
      const id=input.id;
      if(this.checking.has(id)||this.checking.size>=3)throw failure(429);
      this.checking.add(id);
      try{
        const probe=()=>this.probe(id,AbortSignal.any([signal,AbortSignal.timeout(17500)]));
        // Scope the candidate key to this probe. Concurrent plans keep their
        // original provider, even if the user has both services configured.
        const sample:Profile=input.action==='test'?config:{map:input.id,keys:{[input.id]:input.key}};
        const result=await this.scoped(binding,sample,probe);
        await this.authorize(binding);
        signal.throwIfAborted();
        if(this.saving||this.revision!==input.revision)throw failure(409);
        const check={...result,checkedAt:new Date().toISOString()};
        if(input.action==='test'){
          this.checks[id]=check;
          return this.describe(binding,config);
        }
        if(result.status!=='ok')throw new MapActivationError('未更改原配置。'+result.message);
        verified=check;
      }finally{this.checking.delete(id);}
    }
    const next=structuredClone(config);
    if(input.action==='map'){
      if((input.map==='amap'||input.map==='baidu')&&!config.keys[input.map])throw failure(400);
      next.map=input.map;
    }else if(input.action==='activateMap'){
      next.keys[input.id]=input.key;
      next.map=input.id;
    }else if(input.action==='save')next.keys[input.id]=input.key;
    else {
      delete next.keys[input.id];
      if(next.map===input.id)next.map='off';
    }
    this.saving=true;
    try{
      let authorizationFailed=false;
      try{
        await ensureSettingsDirectory(this.dir);
        await storage.write(next,async()=>{
          try{await this.authorize(binding);}catch{authorizationFailed=true;throw failure(403);}
          signal.throwIfAborted();
        });
      }catch{
        signal.throwIfAborted();
        throw failure(authorizationFailed?403:503);
      }
      this.revision=randomUUID();
      this.cache=new TravelCache();
      if(input.action==='activateMap')this.checks[input.id]=verified;
      else if(input.action!=='map')delete this.checks[input.id];
      if('id' in input&&input.id==='amap')delete this.checks.amapTaxi;
      return this.describe(binding,next);
    }finally{
      this.saving=false;
    }
  }
}

export function travelSourceRoutes(settings:TravelSettings){
  const router=express.Router();
  router.use((_req,res,next)=>{
    res.set('Cache-Control','no-store');
    if(res.locals.accessMode!=='local')return res.status(403).json({error:'出行服务仅可在本机设置。'});
    next();
  });
  router.get('/',async(_req,res)=>res.json(await settings.view()));
  router.use(express.json({limit:'4kb',inflate:false}));
  router.post('/',async(req,res)=>{
    const stop=new AbortController();
    res.once('close',()=>stop.abort());
    res.json(await settings.update(req.body,stop.signal));
  });
  const safeError:ErrorRequestHandler=(error,_req,res,_next)=>{
    if(error instanceof MapActivationError)return res.status(422).json({error:error.message});
    if(error?.status===403)return res.status(403).json({error:'请连接本账号的主机，在主机设置出行密钥。其他设备仍可查询公开来源。'});
    const status=[400,409,413,415,429,503].includes(error?.status)?error.status:500;
    res.status(status).json({error:status===409?'设置已在其他窗口更新。如正在编辑，请先取消，再刷新状态。':status===429?'测试进行中，请稍后重试。':
      status===503?'无法访问主机的出行服务配置，请检查系统密钥库和文件权限。':status===500?'出行服务操作未完成，请重试。':'请检查密钥格式或先配置所选服务。'});
  };
  router.use(safeError);
  return router;
}
