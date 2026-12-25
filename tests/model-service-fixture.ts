import {randomUUID} from 'node:crypto';
import {existsSync} from 'node:fs';
import {mkdir} from 'node:fs/promises';
import {ModelService} from '../src/server/model-service.js';
import {initialCollection,modelFile,ModelStorage,type ModelKeyStore} from '../src/server/model-service-storage.js';
import {DEFAULT_MODEL_BASE_URL,wireModel} from '../src/shared/model-service.js';

/** Tests use injected, process-local storage and never touch the login keyring. */
export function fixtureKeys():ModelKeyStore{
 const keys=new Map<string,string>();
 return {
  async create(value){const id=randomUUID();keys.set(id,value);return id;},
  async read(id){return keys.get(id)??null;},
  async remove(id){keys.delete(id);},
 };
}

export const fixtureKeeper=JSON.stringify(['78552c26-cef1-49b9-b52d-30f369e58af8','67598c8a-dde7-44c8-9cef-29e30b1bc29c']);
export const fixtureModelFile=(dir:string)=>modelFile(dir,fixtureKeeper);

/** Explicitly seed the authenticated synthetic brain. No environment lookup. */
export async function openTestModel(options:{dataDir:string;legacyModel:string;readLegacyKey?:()=>Promise<string|null>;keyStore?:ModelKeyStore}){
 const {dataDir,legacyModel}=options,keyStore=options.keyStore??fixtureKeys();
 await mkdir(dataDir,{recursive:true,mode:0o700});
 if(!existsSync(fixtureModelFile(dataDir))){
  const apiKey=await options.readLegacyKey?.();
  if(apiKey)await new ModelStorage(dataDir,keyStore,fixtureKeeper).write(initialCollection({
   baseUrl:DEFAULT_MODEL_BASE_URL,model:wireModel(legacyModel,DEFAULT_MODEL_BASE_URL),apiKey,connectionRevision:'legacy',
  }));
 }
 const service=await ModelService.open({dataDir,legacyModel,keyStore,requireKeeper:async()=>fixtureKeeper,currentKeeper:()=>fixtureKeeper});
 await service.ensureKeeper();
 return service;
}
