import {expect,it} from 'vitest';
import {createServer} from 'vite';
import {chromium} from 'playwright-core';

it('reopens a saved document and unsent text after destroying the page, never submits or overwrites another draft',async()=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});
 await server.listen();
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage(),posts:string[]=[];
  page.on('request',request=>{if(request.method()==='POST')posts.push(request.method());});
  await page.addInitScript(`window.cloustraUpdateWork={listen:handle=>{window.fixture=handle;return ()=>{};}}`);
  await page.goto(server.resolvedUrls!.local[0]+'tests/fixtures/update-work.html');
  await page.getByLabel('Message').fill('Unsent message');
  await page.getByText('Open',{exact:true}).click();
  await page.getByLabel('Document').fill('Unsaved document');
  const capture=()=>page.evaluate("window.fixture({action:'capture'}).catch(()=>null)");
  expect(await capture()).toBeNull();
  await page.getByText('本机草稿已保存',{exact:true}).waitFor();
  const work=await capture();
  if(!work||typeof work!=='object')throw Error('Missing saved work');
  expect(work).toMatchObject({texts:[['fixture','Unsent message']],documents:[{active:true,draft:{kind:'text'}}]});
  expect(JSON.stringify(work)).not.toContain('Unsaved document');
  await page.reload();await page.getByLabel('Message').waitFor();
  const restore=(saved:unknown)=>page.evaluate(async value=>{
   const api=window as unknown as {fixture:(value:unknown)=>Promise<unknown>};
   return api.fixture({action:'restore',work:value}).catch(()=>false);
  },saved);
  expect(await restore({...work,scope:'different'})).toBe(false);
  expect(await restore(work)).toBe(true);
  expect(await page.getByLabel('Message').inputValue()).toBe('Unsent message');
  expect(await page.getByLabel('Document').inputValue()).toBe('Unsaved document');
  const next=await capture();
  expect(next).toEqual(work);
  await page.reload();await page.getByLabel('Message').waitFor();
  expect(await restore(next)).toBe(true);
  expect(await page.getByLabel('Document').inputValue()).toBe('Unsaved document');
  expect(await capture()).toEqual(work);
  // A different payload, even under the same key, timestamp and size, cannot
  // prove that the editor is recoverable. Re-opening alone made no new copies.
  const count=await page.evaluate(async()=>new Promise<number>((resolve,reject)=>{
   const open=indexedDB.open('cloustra-document-drafts');
   open.onerror=()=>reject(open.error);
   open.onsuccess=()=>{
    const db=open.result,tx=db.transaction('drafts','readwrite'),store=tx.objectStore('drafts');
    const drafts=store.getAll();
    drafts.onsuccess=()=>{
     const [record]=drafts.result;
     record.payload.text='Changed document';
     store.put(record);
    };
    tx.oncomplete=()=>{db.close();resolve(drafts.result.length);};
    tx.onabort=()=>reject(tx.error);
   };
  }));
  expect(count).toBe(1);
  expect(await capture()).toBeNull();
  await page.getByLabel('Document').fill('My second edit');
  expect(await capture()).toBeNull();
  await page.getByText('本机草稿已保存',{exact:true}).waitFor();
  const edited=await capture();
  expect(edited).toMatchObject({documents:[{active:true,draft:{kind:'text'}}]});
  expect(edited).not.toEqual(work);
  expect(JSON.stringify(edited)).not.toContain('My second edit');
  await page.getByLabel('Message').fill('New draft');
  expect(await restore(work)).toBe(false);
  expect(await page.getByLabel('Message').inputValue()).toBe('New draft');
  await page.evaluate("const input=document.createElement('input');input.type='password';input.value='fixture';document.body.append(input)");
  expect(await capture()).toBeNull();
  expect(posts).toEqual([]);
 }finally{await browser.close();await server.close();}
},30000);
