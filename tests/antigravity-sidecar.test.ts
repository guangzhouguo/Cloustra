import {createHmac,randomBytes} from 'node:crypto';
import {chmodSync,mkdirSync,mkdtempSync,readdirSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {pathToFileURL} from 'node:url';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import type {AgentApiCommand} from '../src/server/antigravity-agentapi';
import {listenSidecar,sidecarCall,type SidecarCommand} from '../src/server/antigravity-sidecar';

const id='2c2c2d74-ff6e-4b6e-9254-e5a8c95ee318';
const other='a1befa28-ddd2-4419-88ca-dfd50392eeeb';
const send={op:'send',id,text:'继续\n第二行',model:'pro'} as const;
const create={op:'new',title:'新会话',text:'第一次',model:'flash_lite'} as const;
const stopped={delivery:'not-sent'};
const uncertain={delivery:'unknown'};
const workers=new Set<()=>void>();
let home:string,cwd:string,uri:string,otherRoom:string;
const run=vi.fn<(input:AgentApiCommand,expectedCwd?:string)=>Promise<{id:string;workspaceUri?:string}>>();
async function start(available=()=>true){
  const close=await listenSidecar(home,uri,run,available);
  workers.add(close);
  return ()=>{workers.delete(close);close();};
}
// A pre-catalog worker ignores the extra hello field and signs only its
// original response. Use a fresh test-only lease in the temporary home.
async function legacyWorker(){
  const dir=join(home,'.cloustra-antigravity');
  mkdirSync(dir,{mode:0o700});
  const instance=randomBytes(32).toString('hex'),key=randomBytes(32).toString('hex');
  const address=process.platform==='win32'?'\\\\.\\pipe\\cloustra-ag-'+instance:join(dir,instance.slice(0,16)+'.sock');
  const sign=(fields:unknown[])=>createHmac('sha256',key).update(JSON.stringify(fields)).digest('hex');
  const received:SidecarCommand[]=[];
  const server=createServer(socket=>{
    const challenge=randomBytes(32).toString('hex');
    let nonce:string|undefined;
    const lines=createInterface({input:socket});
    lines.on('error',()=>socket.destroy());
    lines.on('line',line=>{
      const message=JSON.parse(line);
      if(!nonce){
        nonce=message.nonce;
        socket.write(JSON.stringify({uri,challenge,proof:sign([nonce,challenge,uri])})+'\n');
        return;
      }
      received.push(message.input);
      if(message.proof!==sign([challenge,nonce,message.input])){socket.destroy();return;}
      socket.end(JSON.stringify({id})+'\n');
    });
  });
  await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(address,resolve);});
  workers.add(()=>server.close());
  writeFileSync(join(dir,'sidecar.json'),JSON.stringify({instance,key}),{mode:0o600});
  return received;
}
function gate(){
  let release!:()=>void;
  const wait=new Promise<void>(resolve=>{release=resolve;});
  return {wait,release};
}
beforeEach(()=>{
  // Short canonical paths also fit the macOS Unix-domain socket limit.
  home=mkdtempSync(join(realpathSync(process.platform==='win32'?tmpdir():'/tmp'),'ag-ipc-'));
  cwd=join(home,'房间 #1');
  otherRoom=join(home,'other');
  mkdirSync(cwd);
  mkdirSync(otherRoom);
  uri=pathToFileURL(cwd).href;
  run.mockReset().mockImplementation(async input=>input.op==='metadata'?{id,workspaceUri:uri}:{id});
});
afterEach(()=>{
  for(const close of workers)close();
  workers.clear();
  rmSync(home,{recursive:true,force:true});
});

it('requires an active authorized worker and keeps status free of prompts and native calls',async()=>{
  await expect(sidecarCall(home,{op:'status'})).rejects.toMatchObject(stopped);
  await expect(sidecarCall(home,create,undefined,cwd)).rejects.toMatchObject(stopped);
  await expect(start(()=>false)).rejects.toThrow();
  const close=await start();
  await expect(sidecarCall(home,{op:'status'})).resolves.toEqual({workspace:cwd,modelIds:true});
  close();
  await expect(sidecarCall(home,{op:'status'})).rejects.toMatchObject(stopped);
  expect(run).not.toHaveBeenCalled();
});

it('creates and continues the same ID after checking the native conversation workspace',async()=>{
  await start();
  const check=vi.fn();
  await expect(sidecarCall(home,create,check,cwd)).resolves.toEqual({workspace:cwd,id});
  await expect(sidecarCall(home,send,check,cwd)).resolves.toEqual({workspace:cwd,id});
  expect(check).toHaveBeenCalledTimes(2);
  expect(run.mock.calls).toEqual([[create],[{op:'metadata',id},cwd],[send]]);
});

it('forwards exact model variants when creating and continuing a conversation',async()=>{
  await start();
  const first={...create,model:'gemini-4-neon-xhigh'};
  const next={...send,model:'gemini-helium-low'};
  await expect(sidecarCall(home,first,undefined,cwd)).resolves.toEqual({workspace:cwd,id});
  await expect(sidecarCall(home,next,undefined,cwd)).resolves.toEqual({workspace:cwd,id});
  expect(run.mock.calls).toEqual([[first],[{op:'metadata',id},cwd],[next]]);
});

it('keeps legacy tier sends working but withholds named model prompts from an older worker',async()=>{
  const received=await legacyWorker();
  await expect(sidecarCall(home,{op:'status'})).resolves.toEqual({workspace:cwd,modelIds:false});
  const check=vi.fn();
  for(const input of [create,send]){
    const named={...input,model:'gemini-4-neon-xhigh'};
    await expect(sidecarCall(home,named,check,cwd)).rejects.toMatchObject(stopped);
  }
  expect(check).not.toHaveBeenCalled();
  expect(received).toEqual([]);
  for(const input of [create,send,{...send,model:'flash'},{op:'new' as const,text:'default'}]){
    await expect(sidecarCall(home,input,check,cwd)).resolves.toEqual({workspace:cwd,id});
  }
  expect(received).toEqual([create,send,{...send,model:'flash'},{op:'new',text:'default'}]);
});

it('refuses writes with missing or different workspace or revoked host authorization before dispatch',async()=>{
  await start();
  for(const request of [send,create]){
    await expect(sidecarCall(home,request)).rejects.toMatchObject(stopped);
    await expect(sidecarCall(home,request,undefined,otherRoom)).rejects.toMatchObject(stopped);
    await expect(sidecarCall(home,request,()=>{throw Error('revoked');},cwd)).rejects.toMatchObject(stopped);
  }
  expect(run).not.toHaveBeenCalled();
});

it('rejects arbitrary operations, models, arguments and invalid IDs on the wire',async()=>{
  await start();
  for(const bad of [
    {op:'metadata',id},{op:'exec',text:'x'},{...create,profile:'extra'},{...send,model:'other'},
    {...create,model:'gemini-4-neon'},{...send,model:'gemini-4-carbon-xhigh'},
    {...send,model:'gemini-4-neon-xhigh --mode=auto'},{...send,reasoningLevel:'xhigh'},{...create,access:'auto'},
    {...send,id:'not-a-uuid'},{...send,text:'\0'},{...create,text:' '},{...create,text:'x'.repeat(32769)}
  ])await expect(sidecarCall(home,bad as SidecarCommand,undefined,cwd)).rejects.toMatchObject(stopped);
  expect(run).not.toHaveBeenCalled();
});

it('revalidates native ID and URI and never sends to an unverified target',async()=>{
  await start();
  for(const invalid of [
    {id:other,workspaceUri:uri},{id},{id,workspaceUri:pathToFileURL(otherRoom).href},{id,workspaceUri:'file://remote/share'}
  ]){
    run.mockResolvedValueOnce(invalid);
    await expect(sidecarCall(home,send,undefined,cwd)).rejects.toMatchObject(stopped);
  }
  expect(run.mock.calls.map(([input])=>input.op)).toEqual(Array(4).fill('metadata'));
});

it('stops before writing when the worker becomes unavailable during metadata lookup',async()=>{
  let available=true;
  await start(()=>available);
  run.mockImplementationOnce(async()=>{
    available=false;
    return {id,workspaceUri:uri};
  });
  await expect(sidecarCall(home,send,undefined,cwd)).rejects.toMatchObject(stopped);
  expect(run.mock.calls).toEqual([[{op:'metadata',id},cwd]]);
});

it('preserves uncertain native outcomes and does not replay the command',async()=>{
  await start();
  run.mockRejectedValueOnce(Object.assign(Error('not launched'),stopped));
  await expect(sidecarCall(home,create,undefined,cwd)).rejects.toMatchObject(stopped);
  run.mockRejectedValueOnce(Error('timeout after dispatch'));
  await expect(sidecarCall(home,create,undefined,cwd)).rejects.toMatchObject(uncertain);
  run.mockResolvedValueOnce({id,workspaceUri:uri}).mockResolvedValueOnce({id:other});
  await expect(sidecarCall(home,send,undefined,cwd)).rejects.toMatchObject(uncertain);
  expect(run.mock.calls).toEqual([[create],[create],[{op:'metadata',id},cwd],[send]]);
});

it('keeps an interrupted write uncertain after dispatch, even if the worker restarts',async()=>{
  const stop=await start();
  run.mockImplementationOnce(async()=>{
    stop();
    return {id};
  });
  await expect(sidecarCall(home,create,undefined,cwd)).rejects.toMatchObject(uncertain);
  await start();
  await expect(sidecarCall(home,{op:'status'})).resolves.toEqual({workspace:cwd,modelIds:true});
  expect(run.mock.calls).toEqual([[create]]);
});

it('cancels the native write when the socket closes during metadata lookup',async()=>{
  const stop=await start();
  const querying=gate(),resume=gate();
  run.mockImplementationOnce(async()=>{
    querying.release();
    await resume.wait;
    return {id,workspaceUri:uri};
  });
  const prior=sidecarCall(home,send,undefined,cwd);
  await querying.wait;
  stop();
  try{await expect(prior).rejects.toMatchObject(uncertain);}
  finally{resume.release();}
  await new Promise(resolve=>setImmediate(resolve));
  expect(run.mock.calls).toEqual([[{op:'metadata',id},cwd]]);
});

it('settles all concurrent callers on disconnect without replaying either operation',async()=>{
  const stop=await start();
  const admitted=gate(),querying=gate(),resume=gate();
  run.mockImplementation(async input=>{
    if(input.op==='metadata')querying.release();
    else admitted.release();
    await resume.wait;
    return {id,workspaceUri:uri};
  });
  const pending=[create,send].map(input=>sidecarCall(home,input,undefined,cwd));
  const results=Promise.allSettled(pending);
  await Promise.all([admitted.wait,querying.wait]);
  stop();
  try{
    for(const result of await results)expect(result).toMatchObject({status:'rejected',reason:uncertain});
  }finally{resume.release();}
  await new Promise(resolve=>setImmediate(resolve));
  expect(run).toHaveBeenCalledTimes(2);
  expect(run).toHaveBeenCalledWith(create);
  expect(run).toHaveBeenCalledWith({op:'metadata',id},cwd);
});

it('cleans up failed publication and allows the next worker to register',async()=>{
  const directory=join(home,'.cloustra-antigravity'),lease=join(directory,'sidecar.json');
  mkdirSync(lease,{recursive:true,mode:0o700});
  await expect(start()).rejects.toThrow();
  expect(readdirSync(directory).filter(name=>name.endsWith('.tmp'))).toEqual([]);
  await expect(sidecarCall(home,{op:'status'})).rejects.toMatchObject(stopped);
  rmSync(lease,{recursive:true});
  await start();
  await expect(sidecarCall(home,{op:'status'})).resolves.toEqual({workspace:cwd,modelIds:true});
});

it('fences pending sends on worker replacement and prevents old cleanup from removing the new lease',async()=>{
  const stopOld=await start();
  const querying=gate(),resume=gate();
  run.mockImplementationOnce(async()=>{
    querying.release();
    await resume.wait;
    return {id,workspaceUri:uri};
  });
  const prior=sidecarCall(home,send,undefined,cwd);
  await querying.wait;
  try{
    await expect(sidecarCall(home,send,undefined,cwd)).rejects.toMatchObject(stopped);
    await start();
  }finally{resume.release();}
  await expect(prior).rejects.toMatchObject(stopped);
  expect(run.mock.calls).toEqual([[{op:'metadata',id},cwd]]);
  stopOld();
  await expect(sidecarCall(home,send,undefined,cwd)).resolves.toEqual({workspace:cwd,id});
});

it.skipIf(process.platform==='win32')('rejects a shared worker directory and a world-readable lease',async()=>{
  const directory=join(home,'.cloustra-antigravity');
  mkdirSync(directory);
  chmodSync(directory,0o755);
  await expect(start()).rejects.toThrow();
  chmodSync(directory,0o700);
  await start();
  chmodSync(join(directory,'sidecar.json'),0o644);
  await expect(sidecarCall(home,create,undefined,cwd)).rejects.toMatchObject(stopped);
  expect(run).not.toHaveBeenCalled();
});
