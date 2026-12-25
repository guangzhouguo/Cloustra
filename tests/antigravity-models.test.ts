import {expect,it} from 'vitest';
import {z} from 'zod';
import {
  antigravityModelCatalog,antigravityModelIds,decodeAntigravityModel,encodeAntigravityModel
} from '../src/shared/antigravity-models';

it('keeps the three tier names and IDs usable by older sidecars',()=>{
  expect(antigravityModelCatalog.slice(0,3)).toEqual([
    {id:'flash_lite',name:'Flash Lite'},{id:'flash',name:'Flash'},{id:'pro',name:'Pro'}
  ]);
  for(const id of ['flash_lite','flash','pro','gemini-pro-orchestrator-neon','gemini-pro-orchestrator']){
    expect(encodeAntigravityModel(id)).toBe(id);
    expect(decodeAntigravityModel(id)).toStrictEqual({id});
    expect(encodeAntigravityModel(id,'high')).toBeUndefined();
  }
});

it('sends a complete model ID for an explicit effort or the family default',()=>{
  expect(encodeAntigravityModel('gemini-4-neon','xhigh')).toBe('gemini-4-neon-xhigh');
  expect(decodeAntigravityModel('gemini-4-neon-xhigh')).toEqual({id:'gemini-4-neon',level:'xhigh'});
  expect(encodeAntigravityModel('gemini-4-neon')).toBe('gemini-4-neon-high');
  expect(encodeAntigravityModel('gemini-helium')).toBe('gemini-helium-high');
  expect(encodeAntigravityModel('gemini-4-hydrogen')).toBe('gemini-4-hydrogen-medium');
  expect(encodeAntigravityModel('gemini-4-carbon')).toBe('gemini-4-carbon-medium');
  expect(encodeAntigravityModel('gemini-4-carbon','xhigh')).toBeUndefined();
});

it('round trips each published effort through the sidecar allowlist',()=>{
  const allowed=z.enum(antigravityModelIds);
  const wireIds=new Set<string>();
  for(const model of antigravityModelCatalog){
    for(const level of model.reasoningLevels??[undefined]){
      const value=allowed.parse(encodeAntigravityModel(model.id,level));
      expect(decodeAntigravityModel(value)).toStrictEqual(level?{id:model.id,level}:{id:model.id});
      wireIds.add(value);
    }
  }
  expect([...wireIds]).toEqual(antigravityModelIds);
});

it('refuses unknown IDs, bare families, unsupported efforts and flag-like input',()=>{
  const allowed=z.enum(antigravityModelIds);
  for(const value of ['','default','auto','--profile=reviewer','constructor','gemini-4-neon','gemini-helium',
    'gemini-4-carbon-xhigh','gemini-4-neon-high\n','gemini-4-neon-xhigh --mode=auto','pro-high']){
    expect(allowed.safeParse(value).success).toBe(false);
    expect(decodeAntigravityModel(value)).toBeUndefined();
  }
  for(const id of ['gemini-4-neon-xhigh','unknown','__proto__','--help']){
    expect(encodeAntigravityModel(id)).toBeUndefined();
  }
  for(const level of ['','default','HIGH','xhigh ','max','high\0','--mode=auto']){
    expect(encodeAntigravityModel('gemini-4-neon',level)).toBeUndefined();
  }
});
