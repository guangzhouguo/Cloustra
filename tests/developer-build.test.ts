import {expect,it} from 'vitest';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync,readFileSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve,dirname} from 'node:path';
import {build,loadConfigFromFile} from 'vite';
import {DeveloperVersions} from '../src/server/developer-versions';

it('keeps real Vite CSS, fonts and lazy chunk dependencies within a saved release after rebuilding',async()=>{
 const root=mkdtempSync(join(tmpdir(),'preview-build-'));
 try{
  const config=await loadConfigFromFile({command:'build',mode:'production'},resolve('vite.config.ts'));
  expect(config).not.toBeNull();
  writeFileSync(join(root,'index.html'),'<script type="module" src="/main.js"></script>');
  writeFileSync(join(root,'AGENTS.md'),'# Build fixture development rules');writeFileSync(join(root,'CONTRIBUTING.md'),'# Build fixture collaboration');
  writeFileSync(join(root,'main.js'),"import './style.css'; window.loadChart=()=>import('./chart.js');");
  writeFileSync(join(root,'chart.js'),"import './chart.css'; export const chart='saved-chart';");
  writeFileSync(join(root,'style.css'),"@font-face{font-family:test;src:url('./font.woff2')}body{font-family:test}");
  writeFileSync(join(root,'chart.css'),'.chart{color:red}');writeFileSync(join(root,'font.woff2'),Buffer.alloc(7000,65));
  const outDir=join(root,'dist/client');
  await build({...config!.config,root,configFile:false,logLevel:'silent',publicDir:false,build:{outDir,assetsInlineLimit:0}});
  const versions=new DeveloperVersions({allowed:true,projectRoot:root,dataDir:join(root,'data')});
  const first=versions.capture();versions.select(first.buildId);versions.enable(true);
  rmSync(outDir,{recursive:true});mkdirSync(outDir);writeFileSync(join(outDir,'index.html'),'new installed build');
  const index=readFileSync(versions.file(first.buildId,'index.html'),'utf8');
  const entry=/src="([^"]+\.js)"/.exec(index)![1];expect(entry).not.toMatch(/^\//);
  const entryFile=versions.file(first.buildId,entry.replace(/^\.\//,''));
  const js=readFileSync(entryFile,'utf8');
  // Vite's relative-base preload helper resolves its dependency map from import.meta.url.
  expect(js).toContain('import.meta.url');expect(js).not.toMatch(/return\s*[`'"]\/[`'"]\s*\+/);
  const assetDir=dirname(entryFile);
  for(const name of readdirSync(assetDir).filter(name=>name.endsWith('.css'))){
   const css=readFileSync(join(assetDir,name),'utf8');
   for(const match of css.matchAll(/url\(["']?([^)'"\s]+)/g)){
    expect(match[1]).not.toMatch(/^\//);expect(readFileSync(resolve(assetDir,match[1])).length).toBeGreaterThan(0);
   }
  }
 }finally{rmSync(root,{recursive:true,force:true});}
},20000);
