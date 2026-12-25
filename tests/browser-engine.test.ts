import {afterAll, beforeAll, describe, expect, it} from 'vitest';
import {createServer, type Server} from 'node:http';
import {mkdir, mkdtemp, readFile, readdir, rm, stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {BrowserEngine} from '../src/server/browser/engine.js';
import type {BrowserSnapshot} from '../src/shared/browser.js';

describe('isolated Chrome browser engine', () => {
  let server:Server, privateServer:Server, engine:BrowserEngine, directory:string, origin:string, privateOrigin:string;
  let submissions=0, privateHits=0, fieldEvents=0, enabledSubmissions=0;
  let slowStarted:()=>void=()=>{}, slowClosed:()=>void=()=>{};
  const id=(s:BrowserSnapshot,label:string)=>s.elements.find(e=>e.label===label)!.id;
  beforeAll(async () => {
    privateServer=createServer((_q,r)=>{privateHits++;r.end('PRIVATE');});
    await new Promise<void>(resolve=>privateServer.listen(0,'127.0.0.1',resolve));
    privateOrigin=`http://127.0.0.1:${(privateServer.address() as {port:number}).port}`;
    server=createServer(async (q,r)=>{
      const u=new URL(q.url!,'http://fixture');
      if(u.pathname==='/slow.pdf'||u.pathname==='/slow-headers.pdf'){r.on('close',()=>slowClosed());if(u.pathname==='/slow.pdf'){r.setHeader('Content-Type','application/pdf');r.write('%PDF-1.7\n');}slowStarted();return;}
      if(u.pathname==='/enabled-submit'){enabledSubmissions++;r.end('<h1>Enabled submission succeeded</h1>');return;}
      if(u.pathname==='/disabled-login'){r.setHeader('Content-Type','text/html');r.end(`<form action="/enabled-submit"><label>User<input name="user" oninput="document.getElementById('login').disabled=false"></label><button id="login" disabled>Login</button></form>`);return;}
      if(u.pathname==='/field-event'){fieldEvents++;r.end();return;}
      if(u.pathname==='/pdf'){r.setHeader('Content-Type','application/pdf');r.setHeader('Content-Disposition','attachment; filename="../../report.pdf"');r.end('%PDF-1.7\nfixture');return;}
      if(u.pathname==='/oversize'){r.setHeader('Content-Type','application/pdf');r.setHeader('Content-Length',String(51*1024*1024));r.end();return;}
      if(u.pathname==='/executable'){r.setHeader('Content-Type','application/x-executable');r.end('MZbad');return;}
      if(u.pathname==='/fake-pdf'){r.setHeader('Content-Type','application/pdf');r.end('<html>not a PDF</html>');return;}
      if(u.pathname==='/chunked-oversize'){r.setHeader('Content-Type','application/pdf');r.write('%PDF-1.7\n');for(let i=0;i<51;i++)r.write(Buffer.alloc(1024*1024));r.end();return;}
      if(u.pathname==='/redirect'){r.writeHead(302,{location:`${privateOrigin}/metadata`});r.end();return;}
      if(u.pathname==='/submit'){
        submissions++;let body='';for await(const chunk of q)body+=chunk;
        r.setHeader('Content-Type','text/html');r.setHeader('Set-Cookie','login=retained; Max-Age=3600; Path=/; HttpOnly');
        const secret=new URLSearchParams(body).get('password')??'';
        r.end(`<title>Signed in ${secret}</title><h1>Success ${secret}</h1><script>history.replaceState({},'', '/done?password=${secret}')</script>`);return;
      }
      if(u.pathname==='/cookie'){r.setHeader('Content-Type','text/html');r.end(`<h1>${q.headers.cookie?.includes('login=retained')?'Retained login':'No login'}</h1>`);return;}
      r.setHeader('Content-Type','text/html');
      r.end(`<title>Fixture</title><h1>Public information</h1><p hidden>HIDDEN SECRET</p><style>.hidden{display:none}</style><div class="hidden">CSS HIDDEN</div><script>/* SCRIPT SECRET */</script>
        ${u.pathname==='/navigation-heavy'?Array.from({length:150},(_,i)=>`<a href="/nav-${i}">Navigation ${i}</a>`).join(''):''}<form action="/submit" method="post"><label>Email<input name="email" value="PREEXISTING VALUE" required></label><label>Password<input name="password" type="password" value="PREEXISTING PASSWORD"></label><label>Country<select name="country"><option value="cn">China</option><option value="uk">United Kingdom</option></select></label><button type="submit">Sign in</button><button type="button" onclick="this.form.elements.email.setAttribute('name','retargeted')">Retarget</button></form>
        <label>Remember<input type="checkbox" name="remember"></label><label>Plan<input type="radio" name="plan" value="basic" onclick="document.querySelector('#radio-event').textContent='RADIO_CLICKED'"></label><p id="radio-event"></p><label>Premium<input type="radio" name="plan" value="premium"></label><button type="button" onclick="document.querySelector('#checked').textContent=String(document.querySelector('[name=remember]').checked)+'/'+String(document.querySelector('[name=plan]').checked)">Check state</button><p id="checked"></p><label>Disabled<input name="disabled" disabled></label><input type="hidden" value="HIDDEN FIELD"><textarea aria-label="Notes">TEXTAREA VALUE</textarea><div contenteditable="true">EDITOR VALUE</div><div style="opacity:0"><button>INVISIBLE BUTTON</button></div><input type="file" aria-label="Upload">
        <a href="/pdf">Report</a><a href="/oversize">Too big</a><a href="/executable">Executable</a><a href="/redirect">Private redirect</a><a href="/fake-pdf">Fake PDF</a><a href="/slow.pdf">Slow PDF</a><a href="/slow-headers.pdf">Slow headers PDF</a><a href="/chunked-oversize">Chunked oversize</a>
        <img src="${privateOrigin}/image"><script>fetch('${privateOrigin}/fetch').catch(()=>{});new WebSocket('ws://127.0.0.1:${(privateServer.address() as {port:number}).port}/socket');</script>
        <script>document.querySelectorAll('input').forEach(e=>e.addEventListener('input',()=>fetch('/field-event')))</script>
        ${u.pathname==='/mutating'?`<script>setTimeout(()=>document.querySelector('button').textContent='Delete account',500)</script>`:''}
        ${u.pathname==='/replaced'?`<script>setTimeout(()=>{const e=document.querySelector('input');e.replaceWith(e.cloneNode(true))},500)</script>`:''}
        ${u.pathname==='/long'?`<p>${'content '.repeat(6000)}</p>`:''}`);
    });
    await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
    origin=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
    directory=await mkdtemp(join(tmpdir(),'butler-browser-test-'));
    engine=new BrowserEngine({dataDir:directory,allowTestOrigins:[origin]});
  },20000);
  afterAll(async()=>{await engine?.close();server?.closeAllConnections();privateServer?.closeAllConnections();await Promise.all([new Promise<void>(r=>server?.close(()=>r())),new Promise<void>(r=>privateServer?.close(()=>r()))]);await rm(directory,{recursive:true,force:true});});
  it('captures visible form controls and bounded text without form values or page script',async()=>{
    const s=await engine.navigate('read',`${origin}/long`);
    expect(s.title).toBe('Fixture');expect(s.text).toContain('Public information');
    expect(s.elements.find(e=>e.label==='Email')).toMatchObject({kind:'input',required:true});
    expect(s.elements.find(e=>e.label==='Country')?.options).toEqual([{value:'cn',label:'China'},{value:'uk',label:'United Kingdom'}]);
    expect(JSON.stringify(s)).not.toMatch(/PREEXISTING|HIDDEN SECRET|CSS HIDDEN|SCRIPT SECRET|HIDDEN FIELD|TEXTAREA VALUE|EDITOR VALUE|INVISIBLE BUTTON/);
    expect(s.text.length).toBeLessThanOrEqual(24000);expect(s.truncated).toBe(true);expect(privateHits).toBe(0);
  },20000);
  it('retains form controls ahead of a long navigation menu and identifies multiline fields',async()=>{
    const s=await engine.navigate('nav-priority',`${origin}/navigation-heavy`);
    expect(s.elements.find(e=>e.label==='Email')?.kind).toBe('input');
    expect(s.elements.find(e=>e.label==='Notes')?.inputType).toBe('textarea');
    expect(s.elements.length).toBeLessThanOrEqual(120);expect(s.truncated).toBe(true);
    await engine.closePage('nav-priority');
  });
  it('works under the production tsx loader without leaked compiler helper dependencies',async()=>{
    const script=`import {BrowserEngine} from ${JSON.stringify(new URL('../src/server/browser/engine.ts',import.meta.url).href)};
      const engine=new BrowserEngine({dataDir:${JSON.stringify(join(directory,'tsx-runtime'))},allowTestOrigins:[${JSON.stringify(origin)}]});
      try{const s=await engine.navigate('runtime',${JSON.stringify(origin)});const id=label=>s.elements.find(e=>e.label===label).id;
      const out=await engine.act('runtime',{snapshotId:s.id,fields:{[id('Remember')]:'true',[id('Plan')]:'true'},clickId:id('Check state')});
      console.log(JSON.stringify({title:out.title,text:out.text}));}finally{await engine.close();}`;
    const {stdout}=await promisify(execFile)(process.execPath,['--import','tsx','--input-type=module','-e',script],{timeout:15000});
    const result=JSON.parse(stdout);expect(result.title).toBe('Fixture');expect(result.text).toContain('true/true');expect(result.text).toContain('RADIO_CLICKED');
  },20000);
  it('rejects an old snapshot before filling or submitting',async()=>{
    const a=await engine.navigate('stale',origin);await engine.read('stale');
    await expect(engine.act('stale',{snapshotId:a.id,fields:{[id(a,'Email')]:'bad'},clickId:id(a,'Sign in')})).rejects.toMatchObject({status:409});
    expect(submissions).toBe(0);
  });
  it('preflights every field, select option and control before applying any value',async()=>{
    const s=await engine.navigate('guard',origin);const eventsBefore=fieldEvents;
    await expect(engine.act('guard',{snapshotId:s.id,fields:{[id(s,'Email')]:'should-not-apply',unknown:'x'},clickId:id(s,'Sign in')})).rejects.toThrow();
    await expect(engine.act('guard',{snapshotId:s.id,fields:{[id(s,'Country')]:'invented'}})).rejects.toThrow();
    await expect(engine.act('guard',{snapshotId:s.id,fields:{[id(s,'Disabled')]:'x'}})).rejects.toThrow();
    await expect(engine.act('guard',{snapshotId:s.id,fields:{[id(s,'Upload')]:'/etc/passwd'}})).rejects.toThrow();
    expect(submissions).toBe(0);expect(fieldEvents).toBe(eventsBefore);
  });
  it('rejects changed labels and replacement nodes',async()=>{
    const label=await engine.navigate('label',`${origin}/mutating`);
    const replaced=await engine.navigate('replacement',`${origin}/replaced`);
    await new Promise(resolve=>setTimeout(resolve,700));
    await expect(engine.act('label',{snapshotId:label.id,fields:{[id(label,'Email')]:'x'},clickId:id(label,'Sign in')})).rejects.toMatchObject({status:409});
    await expect(engine.act('replacement',{snapshotId:replaced.id,fields:{[id(replaced,'Email')]:'x'}})).rejects.toMatchObject({status:409});
    expect(submissions).toBe(0);
  });
  it('supports checkbox/radio state and refuses deselecting a radio',async()=>{
    const s=await engine.navigate('check',origin);
    expect(s.elements.find(e=>e.label==='Plan')?.group).toBeTruthy();
    expect(s.elements.find(e=>e.label==='Plan')?.group).toBe(s.elements.find(e=>e.label==='Premium')?.group);
    await expect(engine.act('check',{snapshotId:s.id,fields:{[id(s,'Plan')]:'true',[id(s,'Premium')]:'true'}})).rejects.toThrow();
    await expect(engine.act('check',{snapshotId:s.id,fields:{[id(s,'Plan')]:'false'}})).rejects.toThrow();
    const checked=await engine.act('check',{snapshotId:s.id,fields:{[id(s,'Remember')]:'true',[id(s,'Plan')]:'true'},clickId:id(s,'Check state')});
    expect(checked.text).toContain('true/true');expect(checked.text).toContain('RADIO_CLICKED');
    const unchecked=await engine.act('check',{snapshotId:checked.id,fields:{[id(checked,'Remember')]:'false'},clickId:id(checked,'Check state')});
    expect(unchecked.text).toContain('false/true');
    await engine.closePage('check');
  });
  it('submits once, redacts password echoes from all snapshots and retains login',async()=>{
    const s=await engine.navigate('login',origin);const secret='p@ss-unique-9382';
    const result=await engine.act('login',{snapshotId:s.id,fields:{[id(s,'Email')]:'person@example.com',[id(s,'Password')]:secret,[id(s,'Country')]:'uk'},clickId:id(s,'Sign in')});
    expect(submissions).toBe(1);expect(result.text).toContain('Success');expect(JSON.stringify(result)).not.toContain(secret);expect(JSON.stringify(result)).not.toContain(encodeURIComponent(secret));
    await expect(engine.act('login',{snapshotId:s.id,fields:{},clickId:id(s,'Sign in')})).rejects.toThrow();expect(submissions).toBe(1);
    expect(JSON.stringify(await engine.read('login'))).not.toContain(secret);
    expect((await engine.navigate('cookie',`${origin}/cookie`)).text).toContain('Retained login');
    await engine.close();engine=new BrowserEngine({dataDir:directory,allowTestOrigins:[origin]});
    expect((await engine.navigate('cookie-after-restart',`${origin}/cookie`)).text).toContain('Retained login');
  },20000);
  it('streams only observed downloads into private opaque files and blocks redirects and oversized/active files',async()=>{
    const s=await engine.navigate('files',origin);
    await expect(engine.download('files',s.id,'invented')).rejects.toThrow();
    const f=await engine.download('files',s.id,id(s,'Report'));
    expect(f.name).toBe('report.pdf');expect(f.id).not.toContain('report');expect(f.mimeType).toBe('application/pdf');expect(await readFile(f.path,'utf8')).toBe('%PDF-1.7\nfixture');expect((await stat(f.path)).mode&0o777).toBe(0o600);
    await expect(engine.download('files',s.id,id(s,'Private redirect'))).rejects.toThrow();
    await expect(engine.download('files',s.id,id(s,'Too big'))).rejects.toMatchObject({status:413});
    await expect(engine.download('files',s.id,id(s,'Executable'))).rejects.toThrow(/type|MIME|format/i);
    await expect(engine.download('files',s.id,id(s,'Fake PDF'))).rejects.toThrow(/type|MIME|format/i);
    await expect(engine.download('files',s.id,id(s,'Chunked oversize'))).rejects.toMatchObject({status:413});
    expect(privateHits).toBe(0);
  });
  it('closing one job leaves other pages intact and rejects local navigation',async()=>{
    await engine.navigate('one',origin);await engine.navigate('two',origin);await engine.closePage('one');
    await expect(engine.read('one')).rejects.toThrow();expect((await engine.read('two')).title).toBe('Fixture');
    await expect(engine.navigate('two',`${privateOrigin}/blocked`)).rejects.toThrow();expect(privateHits).toBe(0);
  });
  it('does not corrupt snapshot structure when a password contains JSON punctuation',async()=>{
    const s=await engine.navigate('quoted-secret',origin);
    const result=await engine.act('quoted-secret',{snapshotId:s.id,fields:{[id(s,'Password')]:'"'},clickId:id(s,'Retarget')});
    expect(result.elements.length).toBeGreaterThan(0);expect(result.elements.find(e=>e.label==='Password')?.kind).toBe('input');
    await engine.closePage('quoted-secret');
  });
  it('fills valid fields before checking whether the same submit button becomes enabled',async()=>{
    const s=await engine.navigate('disabled-login',`${origin}/disabled-login`);
    const out=await engine.act('disabled-login',{snapshotId:s.id,fields:{[id(s,'User')]:'fixture-user'},clickId:id(s,'Login')});
    expect(enabledSubmissions).toBe(1);expect(out.text).toContain('Enabled submission succeeded');await engine.closePage('disabled-login');
  });
  it.each(['Slow PDF','Slow headers PDF'])('cancels %s when its job page closes and removes partial files',async label=>{
    const s=await engine.navigate('cancel-download',origin);
    await mkdir(join(directory,'browser','downloads'),{recursive:true});const before=await readdir(join(directory,'browser','downloads'));
    const started=new Promise<void>(r=>{slowStarted=r;});const closed=new Promise<void>(r=>{slowClosed=r;});
    const outcome=engine.download('cancel-download',s.id,id(s,label)).then(()=> 'fulfilled',()=> 'cancelled');
    await started;
    if(label==='Slow PDF')await expect.poll(async()=> (await readdir(join(directory,'browser','downloads'))).length,{timeout:2000}).toBe(before.length+1);
    await engine.closePage('cancel-download');
    expect(await Promise.race([outcome,new Promise(r=>setTimeout(()=>r('pending'),500))])).toBe('cancelled');
    await Promise.race([closed,new Promise((_,reject)=>setTimeout(()=>reject(new Error('download connection still open')),1000))]);
    expect(await readdir(join(directory,'browser','downloads'))).toEqual(before);
  });
  it('cancels in-progress downloads when the whole engine closes',async()=>{
    const s=await engine.navigate('shutdown-download',origin);
    const started=new Promise<void>(r=>{slowStarted=r;});slowClosed=()=>{};
    const outcome=engine.download('shutdown-download',s.id,id(s,'Slow PDF')).then(()=> 'fulfilled',()=> 'cancelled');
    await started;await engine.close();
    expect(await Promise.race([outcome,new Promise(r=>setTimeout(()=>r('pending'),500))])).toBe('cancelled');
    engine=new BrowserEngine({dataDir:directory,allowTestOrigins:[origin]});
  });
  it('enforces the page cap under concurrent launches and gives a missing page status',async()=>{
    await engine.close();engine=new BrowserEngine({dataDir:directory,allowTestOrigins:[origin]});
    await expect(engine.read('missing')).rejects.toMatchObject({status:410});
    const results=await Promise.allSettled(Array.from({length:11},(_,i)=>engine.navigate(`parallel-${i}`,origin)));
    expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(10);
    expect((results.find(r=>r.status==='rejected') as PromiseRejectedResult).reason.status).toBe(429);
  },20000);
});
