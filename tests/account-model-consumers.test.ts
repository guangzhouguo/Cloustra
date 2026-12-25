import {randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach,expect,it,vi} from 'vitest';
import {AccountModelClient} from '../src/server/account-model-client.js';
import {ModelService} from '../src/server/model-service.js';
import {SocialAgent} from '../src/server/social-agent/core.js';
import {callDeepSeek} from '../src/server/social-agent/model.js';
import {ManagedRoomRouter,DeepSeekRoomRouter} from '../src/server/room-coordinator/router.js';
import {createFileSearchPlanner} from '../src/server/file-search-planner.js';
import {fixtureKeys} from './model-service-fixture.js';

const cleanup:Array<()=>Promise<void>|void>=[];
afterEach(async()=>{for(const clean of cleanup.splice(0).reverse())await clean();vi.restoreAllMocks();});
async function fixture(official=true){
 const dataDir=await mkdtemp(join(tmpdir(),'account-model-consumers-'));
 cleanup.push(()=>rm(dataDir,{recursive:true,force:true,maxRetries:5}));
 const requireKeeper=vi.fn(async():Promise<string>=>{throw Error('not the keeper');});
 const models=await ModelService.open({dataDir,keyStore:fixtureKeys(),legacyModel:'deepseek-flash',requireKeeper,currentKeeper:()=>null});
 cleanup.push(()=>models.close());
 const identity={accountId:randomUUID(),hostId:randomUUID(),brainId:randomUUID()};
 const status={configured:true,model:'deepseek-flash',revision:'legacy',officialDeepSeek:official?true:undefined};
 const responses:Response[]=[];
 const messages=vi.fn((body:unknown)=>responses.shift()??Response.json({error:'unexpected'},{status:400}));
 const client=new AccountModelClient({
  identity:()=>identity,onChange:()=>{},
  connector:()=>({origin:'https://hub.example.test',basePath:'/computers/'+identity.hostId,secret:'connector-fixture'}),
  send:async(_url,init)=>new Headers(init?.headers).get('X-Model-Action')==='status'
   ?Response.json(status.configured?status:{configured:false}):messages(JSON.parse(String(init?.body))),
 });
 const begin=vi.spyOn(client,'begin');
 models.configureAccountModels(client);
 await models.refreshAccountModel();
 const social=new SocialAgent({directory:join(dataDir,'social'),configured:()=>models.textAvailable('social'),modelName:()=>models.defaultModel(),connection:()=>models.textConnection('social')});
 cleanup.push(async()=>{await social.close();});
 return {dataDir,models,begin,status,requireKeeper,social,messages,responses,router:new ManagedRoomRouter(models)};
}
function reply(text:string){
 return Response.json({stop_reason:'end_turn',content:[{type:'text',text}]});
}

it('uses one verified account turn for a social chat and its memory pass, then retires it',async()=>{
 const f=await fixture();
 f.responses.push(reply('你好'),reply('{"memories":[]}'));
 expect(f.social.view().configured).toBe(true);
 f.social.startChat(randomUUID(),'测试');
 const view=await f.social.settled();
 expect(view.operation?.status).toBe('completed');
 expect(f.messages).toHaveBeenCalledTimes(2);
 expect(f.requireKeeper).not.toHaveBeenCalled();
 expect(f.begin).toHaveBeenCalledOnce();
 await expect((await f.begin.mock.results[0].value).assertActive()).rejects.toThrow();
});

it('allows room decisions on the verified account Messages route, and revokes them on loss of verification',async()=>{
 const f=await fixture();
 f.responses.push(reply('摘要'));
 const original=f.router.snapshot(),turn=await f.router.begin(randomUUID(),randomUUID(),'disambiguation');
 expect(await turn.router.summarize!('测试',new AbortController().signal)).toBe('摘要');
 expect(f.messages).toHaveBeenCalledWith(expect.objectContaining({model:f.status.model,stream:false}));
 f.status.officialDeepSeek=undefined;
 await f.models.refreshAccountModel(true);
 expect(f.models.managedRevision()).not.toBe(original.revision);
 await expect(turn.assertActive!()).rejects.toThrow();
 await turn.finish('unknown');
 expect(f.models.inferenceInventory().inFlight).toBe(0);
 expect(()=>f.router.snapshot()).toThrow('DeepSeek');
 await expect(f.router.begin(randomUUID(),randomUUID())).rejects.toThrow('DeepSeek');
 expect(f.social.view().configured).toBe(false);
 expect(()=>f.social.startChat(randomUUID(),'测试')).toThrow('DeepSeek');
 await expect(f.models.textConnection('social')).rejects.toThrow();
 expect(f.begin).toHaveBeenCalledOnce();
 expect(f.messages).toHaveBeenCalledOnce();
});

it('rejects ordinary loopback connections and unverified account relays for both official-only adapters',async()=>{
 const send=vi.spyOn(globalThis,'fetch').mockRejectedValue(Error('unexpected request'));
 const signal=new AbortController().signal;
 for(const connection of [
  {baseUrl:'http://127.0.0.1:1'},
  {baseUrl:'http://127.0.0.1:1',accountRelay:true as const},
  {baseUrl:'https://other.example.test',accountRelay:true as const,officialDeepSeek:true as const},
 ]){
  const c={...connection,model:'deepseek-flash',revision:'fixture',apiKey:'fixture'};
  expect(()=>new DeepSeekRoomRouter(()=>c).snapshot()).toThrow('DeepSeek');
  await expect(callDeepSeek({purpose:'chat',system:'',messages:[{role:'user',content:'fixture'}],maxTokens:8,signal},c)).rejects.toThrow('官方服务');
 }
 expect(send).not.toHaveBeenCalled();
});

it('clears availability in all three consumers when the account status is lost',async()=>{
 const f=await fixture();
 f.status.configured=false;
 await f.models.refreshAccountModel(true);
 expect(f.models.textAvailable('file-search')).toBe(false);
 expect(f.social.view().configured).toBe(false);
 expect(()=>f.router.snapshot()).toThrow('DeepSeek');
 expect(f.begin).not.toHaveBeenCalled();
});

it('runs the installed DSH file planner through an account relay and releases the turn',async()=>{
 const f=await fixture(false);
 expect(f.models.textAvailable('file-search')).toBe(true);
 const model=f.status.model,terms=['红树林复育','mangrove restoration','C++/v2'];
 const records=[
  {type:'message_start',message:{id:'msg_fixture',type:'message',role:'assistant',model,content:[],stop_reason:null,stop_sequence:null,usage:{input_tokens:12,output_tokens:0}}},
  {type:'content_block_start',index:0,content_block:{type:'text',text:''}},
  {type:'content_block_delta',index:0,delta:{type:'text_delta',text:JSON.stringify({terms})}},
  {type:'content_block_stop',index:0},
  {type:'message_delta',delta:{stop_reason:'end_turn',stop_sequence:null},usage:{output_tokens:12}},
  {type:'message_stop'},
 ];
 f.responses.push(new Response(records.map(value=>'event: '+value.type+'\ndata: '+JSON.stringify(value)+'\n\n').join(''),{headers:{'Content-Type':'text/event-stream'}}));
 const planner=createFileSearchPlanner({dataDir:f.dataDir,connection:()=>f.models.textConnection('file-search')});
 expect(await planner('帮我找描述红树林复育 C++/v2 的资料')).toEqual(expect.arrayContaining(terms));
 expect(f.messages).toHaveBeenCalledOnce();
 expect(f.messages).toHaveBeenCalledWith(expect.objectContaining({model,stream:true}));
 expect(f.requireKeeper).not.toHaveBeenCalled();
 expect(f.begin).toHaveBeenCalledOnce();
 await expect((await f.begin.mock.results[0].value).assertActive()).rejects.toThrow();
},20_000);

it('rejects managed quotas before opening a personal adapter',async()=>{
 const f=await fixture();
 f.models.configureManagedInference({view:()=>({model:'deepseek-flash',revision:'managed',models:[]}),check:()=>{},begin:async()=>{throw Error('unused');}});
 expect(f.models.textAvailable('file-search')).toBe(false);
 expect(f.models.textAvailable('social')).toBe(false);
 await expect(f.models.textConnection('file-search')).rejects.toThrow();
 expect(f.begin).not.toHaveBeenCalled();
 expect(f.requireKeeper).not.toHaveBeenCalled();
});
