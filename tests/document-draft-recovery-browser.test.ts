import {expect,it} from 'vitest';
import {createServer} from 'vite';
import {chromium,webkit} from 'playwright-core';
import {existsSync} from 'node:fs';
import sharp from 'sharp';
const thread='11111111-1111-4111-8111-111111111111',id='22222222-2222-4222-8222-222222222222',base=`/api/uw/codex/sessions/${thread}/documents/${id}`;
for(const [name,engine] of [['Chrome',chromium],['WebKit',webkit]] as const)for(const scenario of ['failed missing draft','never received','undo all'] as const){
 it.skipIf(name==='WebKit'&&!existsSync(webkit.executablePath()))(`${name}: recovers draft sends after ${scenario}`,async()=>{
  const server=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await server.listen();const browser=await engine.launch({headless:true,...(name==='Chrome'?{channel:'chrome'}:{})});
  try{
   const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});page.setDefaultTimeout(4000);
   const image=await sharp({create:{width:300,height:200,channels:3,background:'white'}}).png().toBuffer(),posts:any[]=[];let showFailed=false;
   await page.route('**/api/**',route=>{
   if(new URL(route.request().url()).pathname==='/api/workspace/directory')return route.fulfill({status:404,json:{error:'Legacy fixture does not implement the directory'}});
    const path=new URL(route.request().url()).pathname;
    if(path.endsWith('/send')){const body=route.request().postDataJSON();posts.push(body);return scenario==='undo all'?route.fulfill({json:{id:'receipt',threadId:thread,requestId:body.requestId,status:'accepted'}}):route.abort('failed');}
    if(path.endsWith('/deliveries'))return route.fulfill({json:showFailed?[{id:'receipt',threadId:thread,requestId:posts[0].requestId,status:'failed'}]:[]});
    if(path.endsWith('/image'))return route.fulfill({contentType:'image/png',body:image});
    let body:any={id,threadId:thread,name:'photo.png',kind:'image',pageCount:1,revision:0,backgroundRevision:0,inkVersion:1,documentFormat:'ink-v1',ink:{version:1,objects:[]},marks:[],comments:[],downloadUrl:base+'/download?revision=0'};
    if(path.endsWith('/page-sizes'))body={pages:[{page:1,width:300,height:200}]};
    if(path.endsWith('/pages/1'))body={page:1,width:300,height:200,blocks:[],imageUrl:base+'/background/pages/1/image?revision=0'};
    return route.fulfill({json:body});
   });
   const open=async()=>{await page.getByRole('button',{name:'打开文档',exact:true}).click();await page.waitForFunction(()=>document.querySelector<HTMLImageElement>('.uw-document-page>img')?.naturalWidth===300);};
   await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/document-toolbar.html`);await open();
   await page.getByRole('button',{name:'自由画笔',exact:true}).click();const box=(await page.locator('.uw-document-page').boundingBox())!;
   await page.mouse.move(box.x+box.width*.2,box.y+box.height*.3);await page.mouse.down();await page.mouse.move(box.x+box.width*.7,box.y+box.height*.4,{steps:6});await page.mouse.up();
   await expect.poll(()=>page.locator('.uw-document-ink').count()).toBe(1);await page.getByRole('button',{name:'发给 Codex',exact:true}).click();
   if(scenario==='undo all'){
    await page.getByRole('button',{name:'已发送',exact:true}).waitFor();await page.getByRole('button',{name:'撤销',exact:true}).click();await page.getByRole('button',{name:'发给 Codex',exact:true}).click();
    await expect.poll(()=>posts.length).toBe(2);expect(posts[1].draft).toBeUndefined();expect(posts[1].requestId).not.toBe(posts[0].requestId);
   }else{
    await page.getByRole('button',{name:'刷新发送状态',exact:true}).waitFor();await page.reload();showFailed=scenario==='failed missing draft';await open();
    if(showFailed){await page.getByRole('button',{name:'重试发送',exact:true}).click();await page.getByText('之前未保存的批注已不在当前画面，请重新批注后发送。',{exact:true}).waitFor();}
    else{await page.getByRole('button',{name:'停止查询',exact:true}).click();await page.getByRole('button',{name:'自由画笔',exact:true}).click();expect(await page.getByRole('button',{name:'自由画笔',exact:true}).getAttribute('aria-pressed')).toBe('true');}
    expect(posts).toHaveLength(1);expect(posts[0].draft.ink.objects).toHaveLength(1);
   }
  }finally{await browser.close();await server.close();}
 },30000);
}
