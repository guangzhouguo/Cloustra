import assert from 'node:assert/strict';
import test from 'node:test';
import {chromium} from '../../../node_modules/playwright-core/index.mjs';

test('only the displayed website has the tinted tab and selection line',async()=>{
 const browser=await chromium.launch({headless:true,...(process.platform==='win32'?{channel:'msedge'}:{})});
 try{
  const page=await browser.newPage();
  await page.addInitScript(()=>{
   const local={id:'local',local:true,name:'Ubuntu',available:true};
   const tabs=[{id:'room',workspace:true,home:true},{id:'news',title:'腾讯网',url:'https://news.example/'},{id:'search',title:'百度',url:'https://search.example/'}];
   let render;
   const select=id=>render({devices:[local],selectedDevice:local,unified:true,hasLocalHost:true,localWorkspace:true,workspaceSide:'local',workspaceStatus:'ready',downloads:[],visibleTabIds:tabs.map(t=>t.id),tabs:tabs.map(t=>({...t,deviceId:'local',active:t.id===id}))});
   window.butlerBrowser={onAddress(){},onState(fn){render=fn;},action({type,id}){if(type==='state')select('room');if(type==='select')select(id);}};
  });
  await page.goto(new URL('../shell.html',import.meta.url).href);
  const strip=page.locator('#tabs');
  for(const colorScheme of ['light','dark']){
   await page.emulateMedia({colorScheme});
   const headerColor=await page.locator('body>header').evaluate(header=>getComputedStyle(header).backgroundColor);
   for(const [title,url] of [['腾讯网','https://news.example/'],['百度','https://search.example/']]){
    const button=strip.getByRole('button',{name:title,exact:true});
    await button.click();await page.mouse.move(0,200);
    assert.equal(await page.locator('#address').inputValue(),url);
    assert.equal(await strip.locator('[aria-current="page"]').textContent(),title);
    for(const tab of await strip.locator('.tab').all()){
     const {current,fill,line,ink}=await tab.evaluate(el=>({
      current:el.firstElementChild.hasAttribute('aria-current'),fill:getComputedStyle(el).backgroundColor,
      line:getComputedStyle(el,'::after').borderBottomWidth,ink:getComputedStyle(el,'::after').borderBottomColor,
     }));
     assert.equal(line,current?'2px':'0px');
     if(current){assert.notEqual(fill,headerColor);assert.notEqual(fill,'rgba(0, 0, 0, 0)');assert.notEqual(ink,fill);}
     else assert.equal(fill,'rgba(0, 0, 0, 0)');
    }
   }
   await page.evaluate(()=>window.butlerBrowser.action({type:'select',id:'room'}));
   assert.equal(await strip.locator('[aria-current]').count(),0);
  }
 }finally{await browser.close();}
});
