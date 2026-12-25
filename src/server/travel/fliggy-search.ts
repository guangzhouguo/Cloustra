import {execFile} from 'node:child_process';
import {mkdir} from 'node:fs/promises';
import {resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {promisify} from 'node:util';
import {z} from 'zod';
import {flyaiPath} from './flyai-cli.js';
import {travelSetting} from './source-context.js';
import {ProviderQueryError} from './provider-results.js';

// The official CLI owns its authentication and talks to flyai.open.fliggy.com.
// Use one stable private home for its anonymous device ID. Tests opt in explicitly.
export const fliggyEnabled=()=>!process.env.VITEST||process.env.CLOUSTRA_FLYAI_LIVE==='1';
export class FliggyRateLimit extends Error{
  constructor(readonly httpStatus:403|429=429){super('飞猪暂时限制查询。');}
}
const execute=promisify(execFile);
const response=z.object({status:z.literal(0),data:z.object({itemList:z.array(z.unknown()).max(150)})});
// FlyAI also returns a business status for an empty direct-flight search.
// Do not count that as an outage or mistake an arbitrary failure for no inventory.
const noFlights=z.object({
  status:z.literal(1),message:z.string().regex(/^机票：本次查询范围内暂无票源(?:。|$)/u),
  data:z.object({itemList:z.array(z.unknown()).max(0).optional()}).nullish(),
});
const queue=new Set<()=>void>();
let active=false,blockedUntil=0,nextStart=0;
let blockedStatus:403|429=429;
export const fliggyLimitedUntil=()=>blockedUntil;
async function acquire(signal:AbortSignal){
  signal.throwIfAborted();
  if(Date.now()<blockedUntil)throw new FliggyRateLimit(blockedStatus);
  if(!active){active=true;return;}
  if(queue.size>=24)throw new ProviderQueryError('busy','飞猪查询繁忙。');
  await new Promise<void>((done,fail)=>{
    const ready=()=>{signal.removeEventListener('abort',abort);done();};
    const abort=()=>{queue.delete(ready);fail(signal.reason);};
    queue.add(ready);
    signal.addEventListener('abort',abort,{once:true});
  });
}

// Serialize searches. A refusal pauses the entire provider, including pending
// searches. Never retry a blocked request or switch identity to obtain results.
export async function searchFlyai(command:'search-train'|'search-flight'|'search-hotel',args:string[],outer:AbortSignal){
  if(!fliggyEnabled())return [];
  const signal=AbortSignal.any([outer,AbortSignal.timeout(13000)]);
  await acquire(signal);
  try{
    if(Date.now()<blockedUntil)throw new FliggyRateLimit(blockedStatus);
    if(nextStart>Date.now())await delay(nextStart-Date.now(),undefined,{signal});
    const home=resolve(process.env.MAC_BUTLER_DATA_DIR??'.local','travel-flyai');
    await mkdir(home,{recursive:true,mode:0o700});
    signal.throwIfAborted();
    nextStart=Date.now()+1000;
    const key=travelSetting('CLOUSTRA_FLYAI_KEY');
    const {stdout}=await execute(process.execPath,[flyaiPath(),command,...args],{
      cwd:home,windowsHide:true,timeout:8500,maxBuffer:1024*1024,signal,
      env:{HOME:home,USERPROFILE:home,TMPDIR:home,TEMP:home,TMP:home,ELECTRON_RUN_AS_NODE:'1',
        ...(process.platform==='win32'&&{SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR}),
        ...(key&&{FLYAI_API_KEY:key})},
    });
    signal.throwIfAborted();
    if(key&&stdout.includes(key))throw Error();
    const result:unknown=JSON.parse(stdout);
    if(command==='search-flight'&&noFlights.safeParse(result).success)return [];
    return response.parse(result).data.itemList;
  }catch(error){
    // Never expose stderr, error payloads, keys or command arguments.
    if(error instanceof FliggyRateLimit)throw error;
    const code=error instanceof Error&&'stderr' in error?/MCP HTTP (401|403|429)\b/.exec(String(error.stderr))?.[1]:undefined;
    if(code==='401')throw Object.assign(Error('飞猪授权未通过。'),{httpStatus:401});
    if(code==='403'||code==='429'){
      blockedUntil=Date.now()+15*60_000;
      blockedStatus=code==='403'?403:429;
      throw new FliggyRateLimit(blockedStatus);
    }
    if(signal.aborted||error instanceof Error&&'killed' in error&&error.killed)
      throw Object.assign(Error('飞猪查询超时。'),{name:'TimeoutError'});
    throw Error('飞猪暂时无法核实。');
  }finally{
    const next=queue.values().next().value;
    if(next){queue.delete(next);next();}
    else active=false;
  }
}
