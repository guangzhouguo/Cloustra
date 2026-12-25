import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {createDownloads} from '../downloads.mjs';

test('immediately completed downloads all reach the host and persist their receipts',async()=>{
 const profile=await mkdtemp(join(tmpdir(),'cloustra-downloads-'));let records=[];const metas=new Map();
 const manager=await createDownloads({profile,home:new URL('https://host.test/'),onChange:value=>{records=value;},homeSession:{fetch:async(url,options)=>{
  if(url.endsWith('/api/bootstrap'))return Response.json({csrfToken:'test'});
  if(url.endsWith('/api/upload-transfers')){const meta=JSON.parse(options.body);metas.set(meta.id,meta);return Response.json({status:'uploading',nextIndex:0});}
  const id=url.split('/api/upload-transfers/')[1].split('/')[0];
  if(url.endsWith('/complete'))return Response.json({status:'complete',savedPath:'/host/Downloads/'+metas.get(id).name});
  return Response.json({receivedBytes:metas.get(id).size});
 }}});
 try{
  for(let i=0;i<30;i++){
   const item=new EventEmitter();let saved;
   Object.assign(item,{getFilename:()=>`fast-${i}.txt`,getMimeType:()=> 'text/plain',setSavePath:path=>{saved=path;},cancel:()=>{}});
   manager.capture(null,item);await writeFile(saved,'exact bytes');item.emit('done',null,'completed');
  }
  // The renderer sees the host receipt before the queued disk write completes.
  for(let i=0;i<100&&(records.filter(r=>r.savedPath).length<30||manager.isBusy());i++)await sleep(20);
  assert.equal(manager.isBusy(),false);
  assert.equal(records.filter(r=>r.savedPath).length,30);
  for(const record of records){const disk=JSON.parse(await readFile(join(profile,'downloads',record.id+'.json'),'utf8'));assert.equal(disk.phase,'saved');assert.equal(disk.savedPath,record.savedPath);}
 }finally{await manager.close();await rm(profile,{recursive:true,force:true});}
});

test('restored downloads retain their exact target instead of the currently selected computer',async()=>{
 const profile=await mkdtemp(join(tmpdir(),'cloustra-bound-download-')),id='11111111-1111-4111-8111-111111111111';
 const target={id:'computer-b',url:'https://b.example/computers/22222222-2222-4222-8222-222222222222/',name:'B'};
 let records=[],wrongTarget=0;const requests=[];
 await mkdir(join(profile,'downloads'));await writeFile(join(profile,'downloads',id+'.bin'),'saved bytes');
 await writeFile(join(profile,'downloads',id+'.json'),JSON.stringify({id,name:'saved.txt',target,phase:'sending',destination:'host'}));
 const manager=await createDownloads({profile,home:new URL('https://a.example/'),homeSession:{fetch:async()=>{wrongTarget++;throw Error('Wrong host');}},onChange:value=>{records=value;},resolveTarget:async wanted=>{
  assert.deepEqual(wanted,target);
  return {home:new URL(target.url),homeSession:{fetch:async(url,options)=>{
   requests.push(url);
   if(url===target.url+'api/bootstrap')return Response.json({csrfToken:'fixture'});
   if(url===target.url+'api/upload-transfers'){assert.equal(JSON.parse(options.body).id,id);return Response.json({status:'uploading',nextIndex:0});}
   if(url.endsWith('/complete'))return Response.json({status:'complete',savedPath:'/B/saved.txt'});
   return Response.json({receivedBytes:11});
  }}};
 }});
 try{
  for(let i=0;i<100&&!records[0]?.savedPath&&wrongTarget===0;i++)await sleep(10);
  assert.equal(wrongTarget,0);assert.equal(records[0]?.savedPath,'/B/saved.txt');
  assert.equal(requests.length,4);assert.ok(requests.every(url=>url.startsWith(target.url)));
  assert.deepEqual(JSON.parse(await readFile(join(profile,'downloads',id+'.json'),'utf8')).target,target);
 }finally{await manager.close();await rm(profile,{recursive:true,force:true});}
});

test('unknown restored target stays pending without sending to the legacy default',async()=>{
 const profile=await mkdtemp(join(tmpdir(),'cloustra-unknown-download-')),id='11111111-1111-4111-8111-111111111111';let records=[],calls=0;
 await mkdir(join(profile,'downloads'));await writeFile(join(profile,'downloads',id+'.bin'),'bytes');
 await writeFile(join(profile,'downloads',id+'.json'),JSON.stringify({id,name:'pending.txt',target:{id:'old',url:'https://old.example/',name:'Old'},phase:'sending'}));
 const manager=await createDownloads({profile,home:new URL('https://new.example/'),homeSession:{fetch:async()=>{calls++;throw Error('Must not send');}},onChange:value=>{records=value;},resolveTarget:async()=>{throw Object.assign(Error('原下载目标尚未确认'),{code:'TARGET_UNAVAILABLE'});}});
 try{
  for(let i=0;i<100&&!records[0]?.retryable&&calls===0;i++)await sleep(10);
  assert.equal(calls,0);assert.equal(records[0]?.retryable,true);assert.match(records[0].state,/目标尚未确认/);
  assert.equal(await readFile(join(profile,'downloads',id+'.bin'),'utf8'),'bytes');
 }finally{await manager.close();await rm(profile,{recursive:true,force:true});}
});

test('a denied host save pauses once, survives restart and resumes only on manual retry',async()=>{
 const profile=await mkdtemp(join(tmpdir(),'cloustra-denied-')),directory=join(profile,'downloads'),id='11111111-1111-4111-8111-111111111111';
 let records=[],attempts=0,requests=0,manager;
 const options={profile,home:new URL('https://host.test/'),onChange:value=>{records=value;},homeSession:{fetch:async(url,options)=>{
  requests++;
  if(url.endsWith('/api/bootstrap'))return Response.json({csrfToken:'fixture'});
  if(url.endsWith('/api/upload-transfers')){
   assert.equal(JSON.parse(options.body).id,id);
   return Response.json({status:'uploading',nextIndex:1});
  }
  assert.ok(url.endsWith('/'+id+'/complete'));
  if(++attempts===1)return Response.json({code:'DOWNLOAD_ACCESS_DENIED',error:'下载文件夹拒绝访问。'},{status:403});
  return Response.json({status:'complete',savedPath:'/host/saved.txt'});
 }}};
 try{
  await mkdir(directory);await writeFile(join(directory,id+'.bin'),'original');
  await writeFile(join(directory,id+'.json'),JSON.stringify({id,name:'saved.txt',phase:'sending',destination:'host'}));
  manager=await createDownloads(options);
  for(let i=0;i<200&&manager.isBusy();i++)await sleep(10);
  assert.equal(attempts,1);assert.equal(records[0].retryable,true);
  assert.equal(await readFile(join(directory,id+'.bin'),'utf8'),'original');
  await manager.close();const previous=requests;
  manager=await createDownloads(options);
  assert.equal(manager.isBusy(),false);assert.equal(records[0].retryable,true);assert.equal(requests,previous);
  manager.retry(id);
  for(let i=0;i<200&&manager.isBusy();i++)await sleep(10);
  assert.equal(attempts,2);assert.equal(records[0].savedPath,'/host/saved.txt');
  await assert.rejects(readFile(join(directory,id+'.bin')),{code:'ENOENT'});
 }finally{await manager?.close();await rm(profile,{recursive:true,force:true});}
});

test('active receiving downloads report only their own target as busy',async()=>{
 const profile=await mkdtemp(join(tmpdir(),'cloustra-download-busy-'));let records=[];
 const manager=await createDownloads({profile,onChange:value=>{records=value;}});
 try{
  assert.equal(typeof manager.isBusy,'function');
  const item=new EventEmitter();Object.assign(item,{getFilename:()=> 'file.txt',getMimeType:()=> 'text/plain',setSavePath:()=>{},cancel:()=>item.emit('done',null,'cancelled')});
  manager.capture(null,item,'host',{id:'B',url:'https://b.example/',name:'B'});
  assert.equal(manager.isBusy('B'),true);assert.equal(manager.isBusy('A'),false);
  item.emit('done',null,'cancelled');assert.equal(manager.isBusy('B'),false);
  assert.equal(records[0].target.name,'B');
 }finally{await manager.close();await rm(profile,{recursive:true,force:true});}
});

test('host originals larger than 100 MiB save on this device without upload or cancellation',async()=>{
 const profile=await mkdtemp(join(tmpdir(),'cloustra-original-'));let records=[],cancelled=false,forcedPath;
 const selected=join(profile,'original.zip');await writeFile(selected,'native saved bytes');
 const manager=await createDownloads({profile,home:new URL('https://host.test/'),onChange:value=>{records=value;},homeSession:{fetch:async()=>{throw Error('A host original must not be uploaded back to its source');}}});
 try{
  const item=new EventEmitter();Object.assign(item,{getFilename:()=> 'original.zip',getMimeType:()=> 'application/zip',getReceivedBytes:()=>119609017,getTotalBytes:()=>119609017,getSavePath:()=>selected,setSavePath:path=>{forcedPath=path;},cancel:()=>{cancelled=true;}});
  manager.capture(null,item,'client');item.emit('updated',null,'progressing');
  assert.equal(cancelled,false,'the upload limit must not cancel a download from the host');assert.equal(forcedPath,undefined,'the native local save destination must remain available');
  item.emit('done',null,'completed');await manager.close();
  assert.equal(records[0].savedPath,selected);assert.equal(records[0].retryable,false);assert.equal(await readFile(selected,'utf8'),'native saved bytes');
  const restored=await createDownloads({profile,home:new URL('https://host.test/'),onChange:value=>{records=value;},homeSession:{fetch:async()=>{throw Error('Do not upload restored local receipts');}}});
  try{assert.equal(records[0].savedPath,selected);}finally{await restored.close();}
 }finally{await manager.close();await rm(profile,{recursive:true,force:true});}
});

test('account-bound downloads keep account identity and cancel without affecting local downloads',async()=>{
 const profile=await mkdtemp(join(tmpdir(),'cloustra-account-download-'));let records=[],cancelled=0;
 const manager=await createDownloads({profile,onChange:value=>records=value});
 try{
  const accountId='11111111-1111-4111-8111-111111111111',target={id:'B',url:'https://b.example/',name:'B',accountId};
  const item=new EventEmitter();Object.assign(item,{getFilename:()=> 'private.txt',getMimeType:()=> 'text/plain',setSavePath:()=>{},cancel:()=>{cancelled++;item.emit('done',null,'cancelled');}});
  manager.capture(null,item,'host',target);assert.equal(records[0].target.accountId,accountId);
  const local=new EventEmitter();Object.assign(local,{getFilename:()=> 'local.txt',getMimeType:()=> 'text/plain',cancel:()=>{throw Error('unrelated local download cancelled');}});manager.capture(null,local,'client');
  manager.cancelAccount(accountId);assert.equal(cancelled,1);local.emit('done',null,'cancelled');
 }finally{await manager.close();await rm(profile,{recursive:true,force:true});}
});
