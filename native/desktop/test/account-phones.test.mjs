import {test} from 'node:test';
import assert from 'node:assert/strict';
import {accountPhoneForTab,loadAccountDirectory,renameAccountDevice} from '../account-phones.mjs';
const host='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',id='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
test('identifies a phone only on its enrolled account and host conversation',()=>{
 const origin='https://one.example',base=origin+'/computers/'+host+'/',accounts={origin,data:{account:{id:'owner'}}};
 const phone={phoneId:id,owner:'owner',hostId:host},target={url:base,id:base,accountId:'owner'};
 const tab={url:base+'api/phone-devices/'+id+'/conversation',gateway:true,context:{mode:'connected',target}};
 const resolve=value=>accountPhoneForTab(value,accounts,[phone]);
 assert.equal(resolve(tab),phone);
 assert.equal(resolve({...tab,loadFailed:true,url:'chrome-error://chromewebdata/',phoneURL:tab.url}),phone);
 assert.equal(resolve({...tab,loadFailed:true,url:'chrome-error://chromewebdata/',phoneURL:'https://other.example/'+tab.url.slice(base.length)}),undefined);
 assert.equal(resolve({...tab,url:tab.url+'#history'}),phone);
 for(const other of [{...tab,gateway:false},{...tab,url:tab.url+'/more'},{...tab,url:'https://other.example/'+tab.url.slice(base.length)},
  {...tab,context:{...tab.context,target:{...target,id:origin+'/computers/'+id+'/'}}},{...tab,context:{...tab.context,target:{...target,accountId:'other'}}},
  {...tab,context:{...tab.context,outdated:true}},{...tab,context:{target,mode:'local'}}])assert.equal(resolve(other),undefined);
 assert.equal(accountPhoneForTab(tab,{origin,data:null},[phone]),undefined);
 assert.equal(accountPhoneForTab(tab,accounts,[]),undefined);
});
test('discovers phones through the signed-in computer URL and discards stale and foreign accounts',async()=>{
 const origin='https://one.example',url=origin+'/computers/'+host+'/',data={account:{id:'owner'},hosts:[{id:host,online:true,url},{id:host,online:true,url:'https://other.example/'}]};
 let hits=0;
 const accounts={origin,data,generation:1,credential:()=>({token:'fixture'}),fetch:async(input,options)=>{
  assert.equal(input,url+'api/phone-devices');assert.equal(options.redirect,'error');assert.equal(options.headers.Cookie,'__Host-cloustra-account=fixture');hits++;
  return Response.json({phones:[{id,name:'Android One',online:true},{id:'../other',name:'invalid'}]});
 }};
 const directory=await loadAccountDirectory(accounts),rows=directory[0].phones;assert.equal(hits,1);assert.equal(rows.length,1);assert.equal(rows[0].phoneId,id);
 accounts.data={...data,hosts:[{id:host,online:false,url}]};assert.equal((await loadAccountDirectory(accounts,directory))[0].phones[0].online,false);
 accounts.data={...accounts.data,account:{id:'someone'}};assert.deepEqual(await loadAccountDirectory(accounts,directory),[]);
 accounts.data=data;accounts.fetch=async()=>{accounts.generation++;return Response.json({phones:[{id,name:'stale'}]});};
 assert.deepEqual(await loadAccountDirectory(accounts),[]);
});
test('renames only enrolled devices on their owning host with the host grant',async()=>{
 const origin='https://one.example',url=origin+'/computers/'+host+'/',owner='owner',calls=[];
 const accounts={origin,generation:1,credential:()=>({token:'fixture'}),data:{account:{id:owner},hosts:[{id:host,url,online:true}]},
  fetch:async(path,options)=>{
   if(!options.method)return Response.json({hostDisplayName:'书桌',csrfToken:'host-token',phones:[{id,name:'手机'}]});
   calls.push(path);assert.equal(options.headers['X-Butler-Token'],'host-token');const {name}=JSON.parse(options.body);
   return Response.json(path.endsWith('/device-name')?{name}:{id,name:name??'手机'});
  }};
 const directory=await loadAccountDirectory(accounts),phone=directory[0].phones[0];
 assert.equal(directory[0].alias,'书桌');
 assert.equal(await renameAccountDevice(accounts,directory,{hostId:host},'电脑'),'电脑');
 assert.equal(await renameAccountDevice(accounts,directory,phone,null),'手机');
 assert.deepEqual(calls,[url+'api/device-name',url+'api/phone-devices/'+id+'/name']);
 await assert.rejects(renameAccountDevice(accounts,directory,{...phone,phoneId:host},null));
 accounts.data.account={id:'other'};await assert.rejects(renameAccountDevice(accounts,directory,phone,'其他'));
 assert.equal(calls.length,2);
});
