import {createServer,request as httpRequest} from 'node:http';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach,it,expect} from 'vitest';
import {createApp} from '../src/server/app';
import {Store} from '../src/server/store';
import {CodexAdapter} from '../src/server/adapters/codex';
import {PublicAccess} from '../src/server/public-access';
import {createPublicServer} from '../src/server/public-routes';
import type {CodexAccountView,CodexConsumeResetInput} from '../src/shared/codex-account';
const cleanups:Array<()=>Promise<void>>=[];
afterEach(async()=>{for(const close of cleanups.splice(0))await close();});
async function request(url:string,method='GET',headers:Record<string,string>={},body?:unknown){
  return new Promise<{status:number;value:any;cookie?:string}>((resolve,reject)=>{
    const req=httpRequest(url,{method,headers:{...headers,...body?{'Content-Type':'application/json'}:{}}},res=>{
      let text='';res.setEncoding('utf8');res.on('data',chunk=>text+=chunk);res.on('error',reject);
      res.on('end',()=>{let value;try{value=JSON.parse(text);}catch{}resolve({status:res.statusCode!,value,cookie:res.headers['set-cookie']?.[0].split(';')[0]});});
    });req.on('error',reject);req.end(body?JSON.stringify(body):undefined);
  });
}
it('protects account reads and explicit card redemption behind pairing and scoped CSRF, validates its public payload',async()=>{
  const root=mkdtempSync(join(tmpdir(),'butler-account-http-')),store=new Store(join(root,'state.sqlite'));
  const origin='https://butler.test',access=new PublicAccess({dataDir:root,origin});
  const effects:CodexConsumeResetInput[]=[];
  let consumeFailure:Error|null=null;
  const view:CodexAccountView={account:{type:'chatgpt',email:'test@example.invalid',planType:'pro'},accountKey:'a'.repeat(64),limits:[],resetCredits:null,canUseResetCredits:false,ordinaryUsageAllowed:null,usageError:null,observedAt:''};
  const app=createApp({store,adapter:new CodexAdapter({codexHome:join(root,'empty')}),projectRoot:root,dataDir:root,credentialConfigured:false,token:'fixture-token',publicAccess:access,
    codexAccount:{read:async()=>view,consume:async body=>{if(consumeFailure)throw consumeFailure;effects.push(body);return {status:'completed',outcome:'reset',message:'done'};}},
    runtime:{send:async()=>{throw Error('unused');},stop:async()=>{},close:async()=>{}}});
  const local=createServer(app),remote=createPublicServer(app);
  for(const server of [local,remote])await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  cleanups.push(async()=>{for(const server of [local,remote]){server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));}app.locals.closeUploadTransfers();store.close();rmSync(root,{recursive:true,force:true});});
  const address=(server:typeof local)=>`http://127.0.0.1:${(server.address() as {port:number}).port}`;
  const url=address(remote),headers={Host:'butler.test',Origin:origin},path='/api/apps/codex/account';
  expect((await request(url+path,'GET',headers)).status).toBe(401);
  const paired=await request(url+'/api/mobile/pair','POST',headers,{invite:access.createInvite().token,deviceName:'test'});
  const readHeaders={...headers,Cookie:paired.cookie!};
  const bootstrap=await request(url+'/api/bootstrap','GET',readHeaders);
  expect((await request(url+path,'GET',readHeaders)).value).toEqual(view);
  const body={requestId:'11111111-1111-4111-8111-111111111111',accountKey:'a'.repeat(64),creditId:'card-a',confirmed:true};
  const writeHeaders={...readHeaders,'X-Butler-Token':bootstrap.value.csrfToken};
  expect((await request(url+path+'/reset-credits/consume','POST',readHeaders,body)).status).toBe(403);
  expect((await request(url+path+'/reset-credits/consume','POST',{...writeHeaders,'X-Butler-Token':'fixture-token'},body)).status).toBe(403);
  for(const invalid of [{...body,confirmed:false},{...body,creditId:''},{...body,method:'account/logout'},{...body,accountKey:'bad'}])
    expect((await request(url+path+'/reset-credits/consume','POST',writeHeaders,invalid)).status).toBe(400);
  expect(effects).toEqual([]);
  expect((await request(url+path+'/reset-credits/consume','POST',writeHeaders,body)).status).toBe(200);
  expect(effects).toEqual([body]);
  consumeFailure=Object.assign(new Error('卡片已失效'),{status:409,code:'CODEX_RESET_NOT_SUBMITTED'});
  expect(await request(url+path+'/reset-credits/consume','POST',writeHeaders,body)).toMatchObject({status:409,value:{error:'卡片已失效',code:'CODEX_RESET_NOT_SUBMITTED'}});
  consumeFailure=Object.assign(new Error('连接待核对'),{status:503});
  const uncertain=await request(url+path+'/reset-credits/consume','POST',writeHeaders,body);
  expect(uncertain.status).toBe(503);expect(uncertain.value.code).toBeUndefined();
  expect((await request(address(local)+path+'/reset-credits/consume','POST',{},body)).status).toBe(403);
  expect((await request(url+'/api/apps/codex/account/logout','POST',writeHeaders,{})).status).toBe(403);
});
