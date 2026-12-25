import type {ServerCapabilities,ServerInventory} from '../../shared/agent-workbench.js';
import type {ServerRpc} from './connection.js';
import {object} from './items.js';
const unavailable=():ServerInventory=>({state:'unavailable',names:[],note:'当前连接未提供可验证的目录。'});
export const unavailableCapabilities=():ServerCapabilities=>({skills:unavailable(),mcp:unavailable(),plugins:unavailable()});
const names=(entries:unknown[])=>[...new Set(entries.map(v=>object(v).name).filter((n):n is string=>typeof n==='string'))];
/** Inventory support is not a claim of authorization or successful tool execution. */
export async function probeNativeCapabilities(rpc:ServerRpc,cwd:string,threadId:string|null):Promise<ServerCapabilities>{
 const results=await Promise.allSettled([
  rpc.request('skills/list',{cwds:[cwd],forceReload:false}),
  rpc.request('mcpServerStatus/list',{limit:100,detail:'toolsAndAuthOnly',...(threadId?{threadId}:{})}),
  rpc.request('plugin/list',{cwds:[cwd],marketplaceKinds:['local'],forceRefetch:false}),
 ]);
 const result=unavailableCapabilities();
 for(const [i,key] of (['skills','mcp','plugins'] as const).entries()){
  const response=results[i];if(response.status!=='fulfilled')continue;
  const payload=object(response.value),data=key==='plugins'?payload.marketplaces:payload.data;if(!Array.isArray(data))continue;
  let entries:unknown[]=data,partial=false;
  if(key==='skills'){if(data.some(v=>!Array.isArray(object(v).skills)))continue;entries=data.flatMap(v=>object(v).skills as unknown[]);partial=data.some(v=>Array.isArray(object(v).errors)&&(object(v).errors as unknown[]).length>0);}
  if(key==='plugins'){if(data.some(v=>!Array.isArray(object(v).plugins)))continue;entries=data.flatMap(v=>object(v).plugins as unknown[]);partial=Array.isArray(payload.marketplaceLoadErrors)&&payload.marketplaceLoadErrors.length>0;}
  if(key==='mcp')partial=!!payload.nextCursor;
  result[key]={state:partial?'partial':'available',names:names(entries),note:partial?'目录仅部分可用，请刷新后查看。':'已读取当前连接的目录；具体工具仍受原授权限制。'};
 }
 return result;
}
