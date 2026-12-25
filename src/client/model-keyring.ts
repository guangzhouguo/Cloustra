import type {PersonalKeyring} from '../shared/personal-keyring';
import {cleanModelBase} from '../shared/model-service';
import {assertCredentialKeeper} from './credential-control-api';
import type {keyringConnection} from './web-passwords/connection';

export type ModelSession={owner:Awaited<ReturnType<typeof keyringConnection>>;vault:PersonalKeyring};

export async function checkModelSession(session:ModelSession,digest?:string){
 if(digest!==undefined)await assertCredentialKeeper(session.owner.binding,digest);
 await session.owner.verify();
}

// Keep the owner's encrypted copy separate from ordinary personal API entries.
// Read the revision *before* activating a key. Never overwrite a concurrent
// replacement or remove a record unless the host confirmed its own change.
export async function prepareModelKey(session:ModelSession,id:string|null,change:{baseUrl:string;apiKey:string}|null){
 const {models}=session.vault;
 const slot=(connection:string)=>models.key('connection:'+connection);
 const tag=id?await slot(id):null;
 const previous=tag?(await models.list()).find(row=>row.id===tag):undefined;
 if(previous)await models.read(previous);
 const value=change?{endpoint:await models.key('endpoint:'+cleanModelBase(change.baseUrl)),apiKey:change.apiKey.trim()}:null;
 if(value&&(!value.apiKey||new TextEncoder().encode(JSON.stringify(value)).length>4592))throw Error('请检查 API 密钥格式。');
 return async(savedId:string)=>{
  if(!savedId||id&&id!==savedId)throw Error('模型连接已变化。');
  if(value)await models.put(tag??await slot(savedId),value,previous?.revision??null);
  else if(previous)await models.remove(previous);
 };
}
export const vaultWriteError='模型设置已更新，但未确认密码串同步成功。请重新打开模型设置，核对后再保存密钥。';
