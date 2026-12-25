import {privatePath} from '../../shared/private-files.mjs';
import { constants, closeSync, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute } from 'node:path';
import { parse } from 'yaml';
import { gatewayFault } from './gateway-contract.js';
export type GatewayCredentialSource={kind:'butler'}|{kind:'dsh-reference';path:string};
/** Explicit source only. No fallback to a different account, record/grant, or login token. */
export async function readGatewayCredential(source:GatewayCredentialSource):Promise<string|null>{
 // The production host injects a verified provider callback. A historical
 // 'butler' descriptor alone is never authority to read a local credential.
 if(source.kind==='butler')return null;
 if(source.kind!=='dsh-reference'||!isAbsolute(source.path))throw gatewayFault('GATEWAY_INVALID_CREDENTIAL_SOURCE');
 for(let p=source.path;;p=dirname(p)){try{if(lstatSync(p).isSymbolicLink())throw gatewayFault('GATEWAY_UNSAFE_CREDENTIAL_SOURCE');}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}if(p===dirname(p))break;}
 let fd:number|undefined;
 try{
  fd=openSync(source.path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);const s=fstatSync(fd);
  if(!s.isFile()||s.nlink!==1||!privatePath(source.path,s)||s.size>65536)throw gatewayFault('GATEWAY_UNSAFE_CREDENTIAL_SOURCE');
  const data=parse(readFileSync(fd,'utf8'),{maxAliasCount:0,uniqueKeys:true});
  if(data?.version!==1)return null;
  const v=data?.refs?.DEEPSEEK_API_KEY;if(typeof v!=='string')return null;const key=v.trim();
  return key.length>0&&key.length<=8192&&!/[\s\u0000-\u001f\u007f]/.test(key)?key:null;
 }catch(e){if((e as NodeJS.ErrnoException).code?.startsWith('GATEWAY_'))throw e;return null;}
 finally{if(fd!==undefined)closeSync(fd);}
}
