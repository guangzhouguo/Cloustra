import {afterEach,expect,it,vi} from 'vitest';
import {existsSync,mkdtempSync,readFileSync,readdirSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {build,createServer,loadConfigFromFile} from 'vite';

const roots:string[]=[];
const release={format:1,application:'mac-butler',version:'1.2.3',buildId:'guide-fixture',builtAt:'2026-10-20T00:00:00.000Z',revision:'0123456789abcdef0123456789abcdef01234567',apiVersion:1};
afterEach(()=>{vi.unstubAllEnvs();for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});

async function buildGuide(channel:'development'|'stable',documents=true,renderLink=false){
 const root=mkdtempSync(join(tmpdir(),'butler-guide-'));roots.push(root);
 writeFileSync(join(root,'index.html'),'<script type="module" src="/main.js"></script>');
 writeFileSync(join(root,'main.js'),'globalThis.guideFixture = true;');
 if(renderLink){
  symlinkSync(resolve('node_modules'),join(root,'node_modules'),'dir');
  writeFileSync(join(root,'render.tsx'),`import {createElement} from 'react';import {renderToStaticMarkup} from 'react-dom/server';import {DevelopmentGuideLink} from ${JSON.stringify(resolve('src/client/DevelopmentGuideLink.tsx'))};export const markup=renderToStaticMarkup(createElement(DevelopmentGuideLink));`);
 }
 if(documents){
  writeFileSync(join(root,'AGENTS.md'),'# Shared development guide\n\nAGENT-SOURCE-ONLY\n\n<script>alert("source")</script>\n\n<img src=x onerror="alert(1)">\n\n[unsafe](javascript:alert%281%29)\n\n[协作开发](CONTRIBUTING.md)');
  writeFileSync(join(root,'CONTRIBUTING.md'),'# Collaboration\n\nCONTRIBUTING-SOURCE-ONLY & private\n\n[共同规则](AGENTS.md)');
 }
 vi.stubEnv('BUTLER_BUILD_RELEASE',JSON.stringify({...release,channel,tag:channel==='stable'?'v1.2.3':null}));
 vi.stubEnv('NODE_ENV','production');
 const config=await loadConfigFromFile({command:'build',mode:'production'},resolve('vite.config.ts'));
 expect(config).not.toBeNull();
 const outDir=join(root,'output');
 await build({...config!.config,root,configFile:false,logLevel:'silent',publicDir:false,build:{outDir,...renderLink?{ssr:join(root,'render.tsx'),rollupOptions:{output:{entryFileNames:'assets/render.mjs'}}}:{rollupOptions:{input:join(root,'index.html')}}}});
 return {root,outDir,config:config!.config};
}

it('emits the two current repository documents as one mobile readable development guide',async()=>{
 const {outDir}=await buildGuide('development');
 const file=join(outDir,'assets/development-guide.html');
 expect(existsSync(file)).toBe(true);
 const html=readFileSync(file,'utf8');
 for(const text of ['AGENT-SOURCE-ONLY','CONTRIBUTING-SOURCE-ONLY &amp; private','AGENTS.md','CONTRIBUTING.md'])expect(html).toContain(text);
 expect(html).toContain('name="viewport"');
 expect(html).toContain('href="#agents"');
 expect(html).toContain('href="#contributing"');
 expect(html).not.toMatch(/<script\b|<img\b|<[^>]+\sonerror=/i);
 expect(html).toContain('&lt;script&gt;');
 expect(html).not.toContain('href="javascript:');
},20000);

it.each(['development','stable'] as const)('renders a working guide link only in a %s release using real Vite replacement and SSR',async channel=>{
 const {outDir}=await buildGuide(channel,channel==='development',true);
 const moduleUrl=pathToFileURL(join(outDir,'assets/render.mjs')).href;
 const {markup}=await import(/* @vite-ignore */moduleUrl);
 if(channel==='stable'){
  expect(markup).toBe('');
  expect(readFileSync(join(outDir,'assets/render.mjs'),'utf8')).not.toContain('development-guide.html');
 }else{
  const documentUrl=pathToFileURL(join(outDir,'assets/development-guide.html')).href;
  expect(markup).toContain(`href="${documentUrl}"`);
  expect(markup).toContain('aria-label="开发规则"');
  const source=readFileSync(join(outDir,'assets/render.mjs'),'utf8');
  expect(source).not.toContain('/assets/development-guide.html');
  for(const prefix of ['/_developer-preview/r/saved-build/','/computers/11111111-1111-4111-8111-111111111111/_client/saved-build/']){
   const scopedModule=new URL('assets/render.mjs',`https://example.invalid${prefix}`);
   expect(new URL('development-guide.html',scopedModule).pathname).toBe(`${prefix}assets/development-guide.html`);
  }
 }
},20000);

it('does not emit or read development documentation for a stable build',async()=>{
 const {outDir}=await buildGuide('stable',false);
 expect(existsSync(join(outDir,'assets/development-guide.html'))).toBe(false);
 const assets=readdirSync(join(outDir,'assets'));
 expect(assets.some(name=>/development-guide/.test(name))).toBe(false);
 // The signed-in inbox has one standalone bootstrap page in both channels.
 expect(assets.filter(name=>/\.html$/.test(name))).toEqual(['inbox-start-v2.html']);
 expect(readFileSync(join(outDir,'assets/inbox-start-v2.html'),'utf8')).toContain('src="./inbox-start-v2.js"');
 for(const name of readdirSync(join(outDir,'assets'),{withFileTypes:true}).filter(entry=>entry.isFile()).map(entry=>entry.name))expect(readFileSync(join(outDir,'assets',name),'utf8')).not.toMatch(/AGENT-SOURCE-ONLY|CONTRIBUTING-SOURCE-ONLY/);
},20000);

it('serves the current read-only guide during Vite development without caching source changes',async()=>{
 const {root,config}=await buildGuide('development');
 const server=await createServer({...config,root,configFile:false,logLevel:'silent',publicDir:false,cacheDir:join(root,'vite-cache'),server:{host:'127.0.0.1',port:0}});
 try{
  await server.listen();
  const url=`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/assets/development-guide.html`;
  const first=await fetch(url);expect(first.status).toBe(200);expect(first.headers.get('content-type')).toContain('text/html');expect(first.headers.get('cache-control')).toBe('no-store');
  expect(await first.text()).toContain('AGENT-SOURCE-ONLY');
  writeFileSync(join(root,'AGENTS.md'),'# Updated rules\n\nLATEST-SOURCE-ONLY');
  expect(await (await fetch(url)).text()).toContain('LATEST-SOURCE-ONLY');
  const head=await fetch(url,{method:'HEAD'});expect(head.status).toBe(200);expect(await head.text()).toBe('');
 }finally{await server.close();}
},20000);
