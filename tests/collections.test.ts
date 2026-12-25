import {createHash,randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {afterEach,expect,it,vi} from 'vitest';
import {ItineraryStore,itineraryHandlers} from '../src/server/itinerary';
import {createCollectionAssistant} from '../src/server/collection-assistant';
import type {RemoteContext} from '../src/server/remote/types';
import {isAllowedPublicRequest} from '../src/server/public-policy';
import {collectionHome,collectionWork,labelCollection,tripDestinations,type CollectionSource,type CollectionsPage} from '../src/shared/collections';
import {openWorkSource,parseFavorites} from '../src/client/collections/douyin-collection';
import type {ChromeNode,ChromeSnapshot} from '../src/shared/chrome-browser';

const hash=(v:string)=>createHash('sha256').update(v).digest('hex');
const first:CollectionSource={url:'https://www.douyin.com/video/7471234567',title:'杭州散步',author:'作者甲',excerpt:'杭州的周末攻略',savedDate:''};
const other:CollectionSource={...first,url:'https://www.douyin.com/note/7471234568',title:'咖啡教程',author:'',excerpt:''};
const databases:DatabaseSync[]=[];
afterEach(()=>{for(const db of databases.splice(0))db.close();});
function setup(assistant?:ReturnType<typeof createCollectionAssistant>){
  const db=new DatabaseSync(':memory:');databases.push(db);
  const store=new ItineraryStore(db),account=randomUUID(),own=randomUUID(),phone=randomUUID(),stranger=randomUUID();
  const host={registration:'https://fixture.example/computers/local',accountId:undefined as string|undefined};
  const handlers=itineraryHandlers(()=>store,id=>id===own?account:id===stranger?'other':undefined,undefined,()=>host,assistant);
  async function call<T=CollectionsPage>(session:string,operation='collections.list',body?:unknown,query:Record<string,string>={}){
    const context:RemoteContext={accessMode:session==='local'?'local':'public',principal:{computerId:'fixture',sessionId:session,origin:'https://fixture.example',preview:false},csrfToken:'fixture',signal:new AbortController().signal,assertAuthorized(){}};
    const result=await handlers[operation]({operation,params:{},query,body},context);return (result as {body:T}).body;
  }
  const change=(value:unknown,id=randomUUID(),owner='local')=>store.collections.change(owner,{archive:hash(owner),requestId:id,change:value},store.list(owner).entries);
  const add=(items=[first,other])=>change({kind:'import',origin:'favorites',items});
  return {store,host,account,own,phone,stranger,call,change,add};
}

it('deduplicates canonical works, preserves edits and source dates, and reports partial coverage without removing records',()=>{
  const {store,change,add}=setup(),records=store.collections;
  expect(add()).toEqual({added:2,updated:0,unchanged:0});expect(add()).toEqual({added:0,updated:0,unchanged:2});
  const id=collectionWork(first.url)!.id,edit={kind:'edit',id,later:true,city:'绍兴',wantToGo:true},request=randomUUID();
  const result=change(edit,request);expect(change(edit,request)).toEqual(result);
  expect(()=>change({...edit,later:false},request)).toThrow('变化');
  expect(change({kind:'import',origin:'page',items:[{...first,title:'页面标题'}]}).unchanged).toBe(1);
  add([{...first,title:'杭州周末',author:'',excerpt:''}]);
  expect(records.list('local',{q:'周末 作者',city:'绍兴',state:'want-to-go'}).items[0]).toMatchObject({id,later:true,title:'杭州周末',cityEdited:true,author:first.author,savedDate:'',excerpt:first.excerpt});
  change({kind:'edit',id,visited:true});expect(records.list('local',{state:'want-to-go'}).matches).toBe(0);
  change({kind:'sync',coverage:'partial',recognized:1,skipped:2});expect(records.list('local',{})).toMatchObject({total:2,sync:{coverage:'partial',recognized:1,skipped:2}});
  expect(()=>records.change('other',{archive:hash('local'),requestId:randomUUID(),change:edit},[])).toThrow('归属');
  expect(records.list('other',{}).total).toBe(0);
  expect(labelCollection({...first,title:'北京和上海',excerpt:''},[]).city).toBe('');
});

it('binds the verified owner, serves the same archive on two devices, and grants collections independently from trips',async()=>{
  const {call,host,own,phone,stranger,account,add}=setup();add();host.accountId=account;
  const local=await call('local'),accountPage=await call(own);
  expect(accountPage).toMatchObject({archive:local.archive,canSync:true,total:2});expect(await call(stranger)).toMatchObject({canSync:false,total:0});
  const issue=(op:string)=>call<{code:string}>('local',op,{action:'issue',requestId:randomUUID()});
  const trip=await issue('itinerary.device');await call(phone,'itinerary.device',{action:'view',code:trip.code});
  expect(await call(phone)).toMatchObject({access:'device',total:0,canSync:false});
  const share=await issue('collections.device');await call(phone,'collections.device',{action:'view',code:share.code});
  expect(await call(phone)).toMatchObject({access:'shared',archive:local.archive,total:2,canSync:false});
  await expect(call(phone,'collections.change',{archive:local.archive,requestId:randomUUID(),change:{kind:'edit',id:'7471234567',seen:true}})).rejects.toThrow();
  await call('local','collections.device',{action:'revoke'});expect((await call(phone)).total).toBe(0);
  expect(isAllowedPublicRequest('GET','/api/collections')).toBe(true);
  expect(isAllowedPublicRequest('POST','/api/collections/assistant')).toBe(true);
  expect(isAllowedPublicRequest('DELETE','/api/collections')).toBe(false);
});

it('keeps trip links through first-account merges and removes a link when its trip is removed',async()=>{
  const {store,host,account,change,add,call}=setup();
  const fields={title:'杭州 → 成都',start:'2026-05-08',time:'',end:'',location:''};
  const save=(owner:string)=>store.change(owner,{requestId:randomUUID(),change:{kind:'save',sourceId:'ctrip',fields}}).entries[0];
  const local=save('local'),remote=save('account:'+account);expect(local.id).not.toBe(remote.id);
  expect(tripDestinations(local)).toEqual(['成都']);
  expect(tripDestinations({...local,title:'北京到成都'})).toEqual(['成都']);
  expect(tripDestinations({...local,location:'成都 → 杭州'})).toEqual(['杭州']);add();change({kind:'edit',id:'7471234567',tripId:local.id});
  host.accountId=account;expect((await call('local')).items.find(i=>i.id==='7471234567')?.tripId).toBe(remote.id);
  store.change('account:'+account,{requestId:randomUUID(),change:{kind:'remove',id:remote.id}});
  expect(store.collections.selected('account:'+account,'7471234567')?.tripId).toBe('');
});

it('organizes only supplied records with text-only model input, original evidence and idempotent replies',async()=>{
  const send=vi.fn(async(_url:unknown,options?:RequestInit)=>{
    const body=JSON.parse(String(options?.body)),payload=JSON.parse(body.messages[0].content);
    expect(body.tools).toBeUndefined();expect(Object.keys(payload.items[0]).sort()).toEqual(['excerpt','ref','title']);
    return Response.json({stop_reason:'end_turn',content:[{type:'text',text:JSON.stringify([{ref:1,topic:'生活',city:'杭州',evidence:'杭州散步'},{ref:2,topic:'学习',city:'北京',evidence:'北京咖啡教程'}])}]});
  });
  const assistant=createCollectionAssistant({defaultModel:()=> 'fixture',beginCopilotTextTurn:async()=>({connection:{baseUrl:'https://fixture.example',model:'fixture',apiKey:'fixture',revision:'fixture'},assertActive:async()=>{},finish:async()=>{}})} as Parameters<typeof createCollectionAssistant>[0],send);
  const {call,add}=setup(assistant);add();
  const input={archive:hash('local'),requestId:randomUUID(),ids:['7471234567','7471234568']};
  const result=await call('local','collections.assist',input);expect(await call('local','collections.assist',input)).toEqual(result);expect(send).toHaveBeenCalledTimes(1);
  const {items}=await call('local');expect(items.find(i=>i.id===input.ids[0])).toMatchObject({topic:'生活',city:'杭州',evidence:'杭州散步'});
  expect(items.find(i=>i.id===input.ids[1])).toMatchObject({topic:'学习',city:'',evidence:''});
});

it('distinguishes the personal collection grid from recommendations, other profiles, login, empty and verification',()=>{
  const card:ChromeNode={id:2,tag:'li',children:[{id:3,tag:'a',attrs:{href:'/video/7455555555'},children:[{id:4,tag:'img',attrs:{alt:'杭州美食'}}]}]};
  const children:ChromeNode[]=[card,{id:5,tag:'div',attrs:{'data-e2e':'recommend-list'},children:[{...card,id:6}]},{id:7,text:'没有更多了'}];
  const doc:ChromeSnapshot={url:collectionHome,title:'收藏',revision:1,documentId:'doc',nodes:[{id:1,tag:'ul',attrs:{'data-e2e':'user-favorite-list'},children}]};
  expect(parseFavorites(doc)).toMatchObject({state:'ready',end:true,cards:[{url:'https://www.douyin.com/video/7455555555',fields:{title:'杭州美食',savedDate:''}}]});
  expect(parseFavorites({...doc,url:'https://www.douyin.com/user/other?showTab=favorite_collection'}).cards).toEqual([]);
  expect(parseFavorites({...doc,nodes:[{id:80,text:'登录后即可查看'}]}).state).toBe('login');
  expect(parseFavorites({...doc,title:'验证码中间页'}).state).toBe('verify');
  expect(parseFavorites({...doc,nodes:[{id:80,text:'暂无收藏'}]})).toMatchObject({empty:true,cards:[]});
  expect(collectionWork('https://www.douyin.com.example/video/7455555555')).toBeUndefined();
  expect(openWorkSource({...doc,url:collectionHome+'&modal_id=7455555555',title:'本人的个人主页 - 抖音'})).toBeUndefined();
  expect(openWorkSource({...doc,url:first.url,title:'杭州散步 - 抖音'})).toMatchObject({url:first.url,title:'杭州散步'});
  expect(openWorkSource({...doc,url:first.url,title:'验证码中间页'})).toBeUndefined();
});
