import {expect,it} from 'vitest';
import {createServer} from 'vite';
import {chromium} from 'playwright-core';
import type {WebmailPart} from '../src/shared/webmail';

it('keeps notification headers readable and the archived action clickable on both screen sizes',async()=>{
 const href='https://github.com/example/project/actions/runs/42';
 const rich:WebmailPart[]=[{kind:'div',layout:{
  maxWidth:'512px',borderTopStyle:'solid',borderLeftStyle:'solid',borderRightStyle:'solid',borderBottomStyle:'solid',
 },children:[
  {kind:'link',href,layout:{backgroundColor:'#1f883d',display:'inline-block',color:'white'},children:['View workflow run']},
  {kind:'table',layout:{width:'100%',borderCollapse:'collapse'},children:[{kind:'tbody',children:[
   {kind:'tr',children:[
    {kind:'th',layout:{width:'24px',paddingLeft:'16px'},children:['Status']},
    {kind:'th',layout:{width:'100%',paddingLeft:'16px',paddingRight:'16px'},children:['Job']},
    {kind:'th',layout:{paddingRight:'16px'},children:['Annotations']},
   ]},
   {kind:'tr',children:[
    {kind:'td',children:['×']},
    {kind:'td',layout:{width:'100%'},children:['CI / check failed in 5 minutes and 8 seconds']},
    {kind:'td',children:[{kind:'link',href:href+'/job/7',children:['17']}]},
   ]},
  ]}]},
 ]}];
 const vite=await createServer({server:{host:'127.0.0.1',port:0,hmr:false,watch:null},logLevel:'silent'});
 try{
  await vite.listen();
  const origin='http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port;
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
   const page=await browser.newPage();
   page.setDefaultTimeout(8000);
   await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname!=='/card.html')return route.continue();
    return route.fulfill({contentType:'text/html',body:await vite.transformIndexHtml(url.pathname,`
     <meta name="viewport" content="width=device-width,initial-scale=1">
     <main class="mail-reading"><article class="mail-reader"></article></main>
     <script type="module">
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import '/src/client/mail/mail.css';
      import '/src/client/mail/inbox.css';
      import {WebmailText} from '/src/client/mail/WebmailText';
      const reader=document.querySelector('article');
      reader.addEventListener('click',event=>{
       event.preventDefault();
       reader.dataset.clicked=event.target.closest('a')?.href??'';
      });
      createRoot(reader).render(React.createElement(WebmailText,{text:'Fallback',rich:${JSON.stringify(rich)}}));
     </script>`)});
   });
   for(const width of [1440,390]){
    await page.setViewportSize({width,height:844});
    await page.goto(origin+'/card.html');
    const action=page.getByRole('link',{name:/View workflow run/});
    await action.waitFor();
    const headings=page.getByRole('columnheader');
    expect(await headings.allTextContents()).toEqual(['Status','Job','Annotations']);
    for(const heading of await headings.all()){
     const lines=await heading.evaluate(el=>{
      const range=document.createRange();
      range.selectNodeContents(el);
      return range.getClientRects().length;
     });
     expect(lines).toBe(1);
    }
    const reader=page.getByRole('article');
    expect(await reader.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
    expect(await action.innerText()).toContain('github.com');
    expect((await action.boundingBox())!.height).toBeGreaterThanOrEqual(32);
    await action.click();
    expect(await reader.getAttribute('data-clicked')).toBe(href);
    await page.getByRole('link',{name:/17/}).click();
    expect(await reader.getAttribute('data-clicked')).toBe(href+'/job/7');
   }
  }finally{await browser.close();}
 }finally{await vite.close();}
},30000);
