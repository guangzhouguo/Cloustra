import {afterAll,beforeAll,expect,it,vi} from 'vitest';
import {chromium} from 'playwright-core';
import {createServer,type Server} from 'node:http';
import {mkdtemp,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ChatGptBrowserHost} from '../src/server/browser/chatgpt/host.js';
import {allowChatGptUrl} from '../src/server/browser/chatgpt/policy.js';
import {observeChatGptPage} from '../src/server/browser/chatgpt/page.js';
import {BrowserEngine} from '../src/server/browser/engine.js';

let server:Server,privateServer:Server,origin:string,privateOrigin:string,directory:string,host:ChatGptBrowserHost;
let privateHits=0;
beforeAll(async()=>{
 privateServer=createServer((_q,r)=>{privateHits++;r.end('private');});
 await new Promise<void>(r=>privateServer.listen(0,'127.0.0.1',r));
 privateOrigin=`http://127.0.0.1:${(privateServer.address() as {port:number}).port}`;
 server=createServer((q,r)=>{
  r.setHeader('Content-Type','text/html');
  if(q.url==='/login'){r.setHeader('Set-Cookie','login=retained; Max-Age=3600; Path=/; HttpOnly');r.end('<h1>Login complete</h1>');return;}
  if(q.url==='/cookie'){r.end(`<h1>${q.headers.cookie?.includes('login=retained')?'Retained login':'No login'}</h1>`);return;}
  if(q.url==='/escape'){r.writeHead(302,{location:privateOrigin});r.end();return;}
  r.end(`<nav aria-label="Chat mode"><button aria-pressed="true">Chat</button><button aria-pressed="false">Work</button></nav><button data-testid="accounts-profile-button">Account</button><div id="prompt-textarea" contenteditable="true"></div><article>Work Chat /c/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa</article><a id="popup" target="_blank" href="${privateOrigin}">Popup</a><img src="${privateOrigin}/pixel"><script>fetch('${privateOrigin}/fetch').catch(()=>{});new WebSocket('${privateOrigin.replace('http:','ws:')}/socket')</script>`);
 });
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 origin=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
 directory=await mkdtemp(join(tmpdir(),'butler-chatgpt-'));
 host=new ChatGptBrowserHost({dataDir:directory,allowTestOrigins:[origin]});
});
afterAll(async()=>{await host?.close();server?.closeAllConnections();privateServer?.closeAllConnections();await Promise.all([new Promise<void>(r=>server?.close(()=>r())),new Promise<void>(r=>privateServer?.close(()=>r()))]);await rm(directory,{recursive:true,force:true});});

it('retains its own login across restart without sharing research login',async()=>{
 await host.withPage(async p=>{await p.goto(origin+'/login');});await host.close();
 host=new ChatGptBrowserHost({dataDir:directory,allowTestOrigins:[origin]});
 expect(await host.withPage(async p=>{await p.goto(origin+'/cookie');return p.locator('h1').innerText();})).toBe('Retained login');
 const research=new BrowserEngine({dataDir:directory,allowTestOrigins:[origin]});
 try{expect((await research.navigate('isolation',origin+'/cookie')).text).toBe('No login');}finally{await research.close();}
 expect((await stat(join(directory,'browser/chatgpt/profile'))).mode&0o777).toBe(0o700);
},30000);
it('rejects lookalikes, credentials, nonstandard ports and socket escapes',()=>{
 for(const url of ['https://chatgpt.com.evil.test/','https://user:secret@chatgpt.com/','http://chatgpt.com/','https://chatgpt.com:8443/','https://127.0.0.1/','file:///etc/passwd'])expect(allowChatGptUrl(url,'navigation')).toBe(false);
 expect(allowChatGptUrl('https://chatgpt.com/','navigation')).toBe(true);
 expect(allowChatGptUrl('wss://chatgpt.com/','socket')).toBe(true);
 expect(allowChatGptUrl('ws://chatgpt.com/','socket')).toBe(false);
 expect(allowChatGptUrl('wss://evil.test/','socket')).toBe(false);
 expect(allowChatGptUrl('https://challenges.cloudflare.com/turnstile/v0/api.js','resource')).toBe(true);
 expect(allowChatGptUrl('https://challenges.cloudflare.com/','navigation')).toBe(false);
 expect(allowChatGptUrl('https://challenges.cloudflare.com.evil.test/','resource')).toBe(false);
});
it('blocks private resources, popups and top-level redirect before they connect',async()=>{
 await host.withPage(async p=>{await p.goto(origin);await p.locator('#popup').click();const response=await p.goto(origin+'/escape').catch(()=>null);if(response)expect(response.status()).toBe(403);});
 expect(privateHits).toBe(0);
});
it('permits the observed Google sign-in origins without allowing other providers or sockets',()=>{
 expect(allowChatGptUrl('https://accounts.google.com/v3/signin/identifier','navigation')).toBe(true);
 for(const url of ['https://accounts.google.com/gsi/client','https://www.gstatic.com/_/mss/boq-identity/','https://fonts.gstatic.com/s/googlesans/'])expect(allowChatGptUrl(url,'resource')).toBe(true);
 for(const url of ['https://www.gstatic.com/','https://fonts.gstatic.com/','https://google.com/','https://accounts.google.com.evil.test/','https://accounts.google.com:8443/','https://user:secret@accounts.google.com/','https://github.com/login/oauth/authorize','https://appleid.apple.com/'])expect(allowChatGptUrl(url,'navigation')).toBe(false);
 for(const url of ['wss://accounts.google.com/','wss://www.gstatic.com/','https://evil.gstatic.com/'])expect(allowChatGptUrl(url,url.startsWith('wss:')?'socket':'resource')).toBe(false);
});
it('serializes page ownership and derives mode outside the conversation body',async()=>{
 const events:string[]=[];
 await Promise.all([host.withPage(async p=>{events.push('first');await p.goto(origin);await p.waitForTimeout(40);events.push('first-end');}),host.withPage(async p=>{events.push('second');expect(await observeChatGptPage(p)).toMatchObject({mode:'chat',threadId:null,origin});await p.locator('nav').evaluate(el=>el.remove());expect((await observeChatGptPage(p)).mode).toBe('unknown');})]);
 expect(events).toEqual(['first','first-end','second']);
});
it.skipIf(process.platform!=='darwin')('honors a visible native Chrome request while retaining its isolated profile and capture access',async()=>{
 const launch=vi.spyOn(chromium,'launchPersistentContext'),settings={dataDir:join(directory,'native-window'),allowTestOrigins:[origin],headless:false},nativeHost=new ChatGptBrowserHost(settings);
 try{
  await nativeHost.withPage(async page=>{
   await page.goto(origin);
   expect(await page.locator('#prompt-textarea').count()).toBe(1);
   const session=await page.context().newCDPSession(page);
   try{expect((await session.send('Page.captureScreenshot',{format:'jpeg',fromSurface:true})).data.length).toBeGreaterThan(100);}finally{await session.detach();}
  });
  expect(launch.mock.calls.at(-1)?.[1]?.headless).toBe(false);
  expect(launch.mock.calls.at(-1)?.[0]).toBe(join(settings.dataDir,'browser/chatgpt/profile'));
 }finally{await nativeHost.close();launch.mockRestore();}
});
