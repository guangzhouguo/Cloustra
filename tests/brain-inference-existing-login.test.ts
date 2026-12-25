import {afterEach,expect,it} from 'vitest';
import {mkdtempSync,rmSync,symlinkSync,chmodSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {InferenceHost} from '../src/server/brain-inference/rpc';

const cleanup:Array<()=>unknown>=[];
afterEach(async()=>{for(const f of cleanup.splice(0).reverse())await f();});
function fixture(readAccount:()=>Promise<unknown>){
 const dataDir=mkdtempSync(join(tmpdir(),'brain-existing-login-'));
 cleanup.push(()=>rmSync(dataDir,{recursive:true,force:true}));
 const sideEffects:string[]=[];
 const host=new InferenceHost({dataDir,authorize:async()=>{},readAccount,
  openAuthorization:async()=>{sideEffects.push('open');},
  fetcher:async()=>{sideEffects.push('network');throw Error('must not authorize');}} as any);
 cleanup.push(()=>host.close());
 const actor=randomUUID(),brain=randomUUID();
 return {host,actor,brain,sideEffects,status:()=>host.dispatch(actor,brain,'inference-status',{})};
}

it.each(['inference-connect','inference-disconnect'])('retires %s without logging in or logging out the original account',async operation=>{
 const f=fixture(async()=>({account:{type:'chatgpt',planType:'pro'}}));
 await expect(f.host.dispatch(f.actor,f.brain,operation,{})).rejects.toMatchObject({status:410});
 expect(f.sideEffects).toEqual([]);
});

it('reads an existing subscription without exposing extra account fields or declaring the unfinished inference bridge ready',async()=>{
 const f=fixture(async()=>({account:{type:'chatgpt',email:'owner@example.test',planType:'pro',accessToken:'never-expose'},other:'never-expose'}));
 const status=await f.status();
 expect(status).toMatchObject({source:'existing-codex',loginState:'subscription',authorized:true,available:false,email:'owner@example.test',planType:'pro',models:[]});
 expect(JSON.stringify(status)).not.toContain('never-expose');
 expect(f.sideEffects).toEqual([]);
 const envelope={accountId:f.actor,brainId:f.brain,hostId:randomUUID(),sessionId:'original',agent:'codex',sourceRevision:1,requestId:randomUUID()};
 const admitted=await f.host.dispatch(f.actor,f.brain,'inference-submit',{envelope,body:{model:'fixture',input:[]}}) as {id:string};
 await expect.poll(()=>f.host.dispatch(f.actor,f.brain,'inference-poll',{envelope,after:0})).toMatchObject({id:admitted.id,state:'unknown',failure:{code:'inference_transport_or_authorization_failed'}});
 expect(f.sideEffects).toEqual([]);
});

it.each([
 {response:{account:{type:'apiKey'}},loginState:'api-key'},
 {response:{account:null,requiresOpenaiAuth:true},loginState:'signed-out'},
 {response:{account:{type:'amazonBedrock'}},loginState:'unsupported'},
])('does not treat $loginState as subscription supply',async({response,loginState})=>{
 const f=fixture(async()=>response);
 expect(await f.status()).toMatchObject({source:'existing-codex',authorized:false,available:false,loginState,models:[]});
 expect(f.sideEffects).toEqual([]);
});

it('returns a safe unavailable status when the existing Codex connection fails',async()=>{
 const f=fixture(async()=>{throw Error('private credential details');});
 const status=await f.status();
 expect(status).toMatchObject({authorized:false,available:false,loginState:'unavailable'});
 expect(JSON.stringify(status)).not.toContain('private credential details');
});

it.each(['symlink','public-permissions'])('preserves inference storage isolation with %s',async kind=>{
 const dataDir=mkdtempSync(join(tmpdir(),'brain-private-storage-'));
 cleanup.push(()=>rmSync(dataDir,{recursive:true,force:true}));
 if(kind==='symlink'){
  const elsewhere=mkdtempSync(join(tmpdir(),'brain-unrelated-storage-'));
  cleanup.push(()=>rmSync(elsewhere,{recursive:true,force:true}));
  symlinkSync(elsewhere,join(dataDir,'brain-inference'));
 }else chmodSync(dataDir,0o755);
 let failure:unknown;
 try{const host=new InferenceHost({dataDir,authorize:async()=>{}});cleanup.push(()=>host.close());}catch(error){failure=error;}
 expect(failure).toBeInstanceOf(Error);
});
