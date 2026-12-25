import {request as httpRequest} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {writeFile,rm} from 'node:fs/promises';
import {expect,it,vi} from 'vitest';
import {callAgentAccessHost,callPasswordHost} from '../src/shared/website-password-transport';
import {webPasswordCall,type WebPasswordOperation,type PasswordBinding} from '../src/shared/web-passwords';
import {createApp,type AppOptions} from '../src/server/app';
import {PublicAccess,publicSessionCookie} from '../src/server/public-access';
import {createPublicServer} from '../src/server/public-routes';
import {CodexAdapter} from '../src/server/adapters/codex';
import {Store} from '../src/server/store';
import {privateTemp} from './helpers/private-temp';
import {closeTestApp} from './helpers/close-app';

const binding={accountId:crypto.randomUUID(),brainId:crypto.randomUUID()},sessionId=crypto.randomUUID();
const origin='https://owner.example.test',basePath='/computers/'+binding.brainId,base=origin+basePath+'/';
const input={action:'challenge',change:{kind:'host',enabled:false}},operation={action:'agent-access',input},body={binding,sessionId,operation};

it('requires a fresh matching proof, keeps the website schema closed and never retries an uncertain write',async()=>{
  const calls:string[]=[],proof={...binding,sessionId,csrfToken:'fixture'};
  let match=false;
  const request=async(_url:string,init:RequestInit)=>{
    calls.push(init.method??'GET');
    if(!init.method)return Response.json(match?proof:{...proof,sessionId:crypto.randomUUID()});
    expect(JSON.parse(String(init.body))).toEqual(body);
    return Response.json({error:'fixture-only'},{status:409});
  };
  expect(webPasswordCall.safeParse({binding,operation}).success).toBe(false);
  await expect(callPasswordHost(base,binding,sessionId,operation as unknown as WebPasswordOperation,request)).rejects.toThrow();
  await expect(callAgentAccessHost(base,binding,sessionId,input,request)).rejects.toThrow();
  expect(calls.splice(0)).toEqual(['GET']);
  match=true;
  await expect(callAgentAccessHost(base,binding,sessionId,input,request)).rejects.toMatchObject({status:409});
  expect(calls).toEqual(['GET','POST']);
});

it('pins phone access to the signed-in development origin and stops on loss of focus or a session switch',async()=>{
  const developmentUrl=origin+':8445/',location=new URL(developmentUrl);
  const session={id:sessionId},traffic:string[]=[];
  let focused=true,blur=false;
  vi.doMock('../src/client/api',()=>({captureAccessCheck:()=>()=>{}}));
  vi.stubGlobal('window',{location});vi.stubGlobal('location',location);
  vi.stubGlobal('document',{visibilityState:'visible',hasFocus:()=>focused});
  vi.stubGlobal('fetch',async(url:string,init:RequestInit)=>{
    if(url==='/api/account/session')return Response.json({
      account:{id:binding.accountId,brainId:binding.brainId,username:'fixture'},session,hostId:binding.brainId,
      csrfToken:'fixture',accountOrigin:origin,development:true,hosts:[{id:binding.brainId,name:'Brain',url:base,developmentUrl}],
    });
    expect(url).toBe(developmentUrl+'api/credentials/website-passwords');
    traffic.push(init.method??'GET');
    if(!init.method){
      if(blur)focused=false;
      return Response.json({...binding,sessionId,csrfToken:'fixture'});
    }
    expect(JSON.parse(String(init.body))).toEqual(body);
    return Response.json({updated:true});
  });
  try{
    const {keyringConnection}=await import('../src/client/web-passwords/connection');
    const owner=await keyringConnection();
    expect(await owner.agentAccess(input)).toEqual({updated:true});
    expect(traffic.splice(0)).toEqual(['GET','POST']);
    blur=true;
    await expect(owner.agentAccess(input)).rejects.toThrow();
    expect(traffic.splice(0)).toEqual(['GET']);
    focused=true;session.id=crypto.randomUUID();
    await expect(owner.agentAccess(input)).rejects.toThrow();
    expect(traffic).toEqual([]);
  }finally{
    vi.unstubAllGlobals();vi.doUnmock('../src/client/api');
  }
});

it('only dispatches a live, same-owner account grant bound to the selected brain and the exact session',async()=>{
  const root=privateTemp(join(tmpdir(),'agent-access-host-')),store=new Store(join(root,'state.sqlite'));
  await writeFile(join(root,'cloud-inbox.json'),JSON.stringify({origin,basePath,secret:'t'.repeat(43)}),{mode:0o600});
  const access=new PublicAccess({dataDir:root,origin,basePath});
  const user={accountId:binding.accountId,sessionId,deviceName:'fixture'},grant=access.accountGrant(user);
  const other=access.accountGrant({...user,accountId:crypto.randomUUID(),sessionId:crypto.randomUUID()});
  let primary=true,mode:'ok'|'conflict'|'revoke'='ok';
  const directory={identity:()=>({...binding,hostId:binding.brainId}),
    registeredBrain:async()=>({...binding,hostId:primary?binding.brainId:crypto.randomUUID()})};
  const agentAccess=vi.fn(async(_owner:PasswordBinding,_session:string,_input:unknown,check:()=>void)=>{
    if(mode==='conflict')throw Object.assign(Error('private-fixture-error'),{status:409});
    if(mode==='revoke')access.revokeAccountGrant(user);
    check();return {updated:true};
  });
  const app=createApp({store,publicAccess:access,roomInferenceDevice:directory as AppOptions['roomInferenceDevice'],
    credentialVault:{agentAccess} as unknown as AppOptions['credentialVault'],adapter:new CodexAdapter({codexHome:join(root,'empty')}),
    projectRoot:root,dataDir:root,credentialConfigured:false,token:'test-token',
    runtime:{send:async()=>{throw Error('unused');},stop:async()=>{},close:async()=>{}}});
  const server=createPublicServer(app);
  try{
    await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
    const request=(init:RequestInit,owner=grant)=>new Promise<Response>((resolve,reject)=>{
      const req=httpRequest({host:'127.0.0.1',port:(server.address() as {port:number}).port,path:'/api/credentials/website-passwords',
        method:init.method,headers:{Host:new URL(origin).host,Origin:origin,Cookie:publicSessionCookie(owner.token).split(';')[0],
          ...Object.fromEntries(new Headers(init.headers))}},
        res=>{let data='';res.on('data',chunk=>data+=chunk);res.on('end',()=>resolve(new Response(data,{status:res.statusCode})));});
      req.on('error',reject);req.end(init.body);
    });
    const post=(payload:unknown,owner=grant,csrf=owner.session.csrfToken)=>request({method:'POST',
      headers:{'Content-Type':'application/json','X-Butler-Token':csrf},body:JSON.stringify(payload)},owner);
    expect((await post({binding,operation})).status).toBe(400);
    expect((await post({...body,extra:true})).status).toBe(400);
    expect((await post({...body,sessionId:crypto.randomUUID()})).status).toBe(403);
    expect((await post({...body,binding:{...binding,brainId:crypto.randomUUID()}})).status).toBe(403);
    expect((await post(body,grant,'invalid')).status).toBe(403);
    expect((await post(body,other)).status).toBe(403);
    primary=false;expect((await post(body)).status).toBe(403);primary=true;
    expect(agentAccess).not.toHaveBeenCalled();
    const result=await callAgentAccessHost(base,binding,sessionId,input,(_url,init)=>request(init));
    expect(result).toEqual({updated:true});
    expect(agentAccess).toHaveBeenCalledWith(binding,sessionId,input,expect.any(Function));
    mode='conflict';
    const response=await post(body);
    expect(response.status).toBe(409);expect(await response.text()).not.toContain('private-fixture-error');
    mode='revoke';expect((await post(body)).status).toBe(403);
    expect((await post(body)).status).toBe(401);
    expect(agentAccess).toHaveBeenCalledTimes(3);
  }finally{
    server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));
    await app.locals.closeBrainMessages();await app.locals.directManager.close();await closeTestApp(app);await app.locals.officeDocuments?.close();
    store.close();await rm(root,{recursive:true,force:true,maxRetries:5});
  }
},20000);
