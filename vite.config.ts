import {build as bundleInbox} from 'esbuild';
import { defineConfig, normalizePath } from 'vite';
import type {ChunkingContext} from 'rolldown';
import react from '@vitejs/plugin-react';
import {workspaceBrowserTargets} from './scripts/workspace-browser-targets.ts';
// @ts-ignore Build and development servers serve the same pinned PS package.
import {paintPackagePlugin} from './scripts/paint-package-plugin.mjs';
// @ts-ignore Build tooling copies PDF.js display assets.
import {pdfjsAssetsPlugin} from './scripts/pdfjs-assets-plugin.mjs';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
// @ts-ignore Shared test tooling only reclaims caches owned by exited processes.
import {pruneTestViteCache} from './scripts/test-vite-cache.mjs';
// @ts-ignore Node build tooling shares validation with the publication command.
import {createRelease,legacyBuildInfo,releaseSchema} from './scripts/release-lib.mjs';
// @ts-ignore Node build tooling emits documentation only for development releases.
import {developmentGuidePlugin} from './scripts/development-guide-plugin.mjs';
const release=process.env.BUTLER_BUILD_RELEASE?releaseSchema.parse(JSON.parse(process.env.BUTLER_BUILD_RELEASE)):createRelease(fileURLToPath(new URL('.',import.meta.url)));
const build=legacyBuildInfo(release);
const appearanceFile=new URL('./native/desktop/appearance.css',import.meta.url);
const guestAppearance='spaces/appearance.css';
// Test fixtures use many Vite servers and worktrees can share node_modules.
// Separate optimizers prevent another server invalidating in-flight React imports.
if(process.env.VITEST)pruneTestViteCache(fileURLToPath(new URL('.',import.meta.url)));
const testCache=process.env.VITEST?fileURLToPath(new URL(`./.local/test-vite-cache/${process.pid}-${randomUUID()}/`,import.meta.url)):undefined;
// Pack the workspace's static imports together for the first phone visit. Leave
// other entry points and their shared dependencies independent of the workspace.
function workspaceGroup(){
 const groups=new Map<string,string|null>();
 return (id:string,graph:ChunkingContext)=>{
  if(!groups.size){
   function visit(key:string,group:string|null){
    if(groups.has(key))return;
    groups.set(key,group);
    for(const dep of graph.getModuleInfo(key)?.importedIds??[])visit(dep,group);
   }
   const client=(path:string)=>normalizePath(fileURLToPath(new URL('./src/client/'+path,import.meta.url)));
   for(const entry of ['startup.ts','account-social/entry.tsx','meetings/conference-entry.tsx'])visit(client(entry),null);
   visit(client('App.tsx'),'workspace');
  }
  return groups.get(id);
 };
}
// The dev server still serves both entries; discover editor dependencies before the first iframe opens.
export default defineConfig({base:'./',cacheDir:testCache,server:{watch:{ignored:['**/.local/**','**/.worktrees/**']}},optimizeDeps:{entries:['index.html','office.html']},plugins:[react(),paintPackagePlugin(),pdfjsAssetsPlugin(),developmentGuidePlugin(release.channel),{
 name:'guest-appearance',
 configureServer(server) {
  // These public directory indexes are also served directly by the host.
  server.middlewares.use((req,_res,next)=>{
   if(req.url && /^\/(spaces|mspace|agent-share)\/(?:\?|$)/.test(req.url))
    req.url=req.url.replace(/^\/([^/]+)\//,'/$1/index.html');
   next();
  });
  server.middlewares.use('/'+guestAppearance,(req,res,next)=>{
   if(req.method!=='GET'&&req.method!=='HEAD')return next();
   res.setHeader('Content-Type','text/css; charset=utf-8');
   res.end(req.method==='HEAD'?undefined:readFileSync(appearanceFile));
  });
 },
 generateBundle(){this.emitFile({type:'asset',fileName:guestAppearance,source:readFileSync(appearanceFile)});}
},{name:'account-inbox-start',async generateBundle(){
 const entry=fileURLToPath(new URL('./src/client/account-social/auto-start.ts',import.meta.url));
 const result=await bundleInbox({entryPoints:[entry],format:'esm',platform:'browser',target:'es2020',bundle:true,minify:true,write:false});
 this.emitFile({type:'asset',fileName:'assets/inbox-start-v2.js',source:result.outputFiles[0].contents});
 this.emitFile({type:'asset',fileName:'assets/inbox-start-v2.html',source:'<!doctype html><meta charset="utf-8"><script type="module" src="./inbox-start-v2.js"></script>'});
}},{name:'butler-build-info',generateBundle(){
 this.emitFile({type:'asset',fileName:'build-info.json',source:JSON.stringify(build,null,2)+'\n'});
 this.emitFile({type:'asset',fileName:'release-info.json',source:JSON.stringify(release,null,2)+'\n'});
}}],define:{__BUTLER_BUILD__:JSON.stringify(build),__BUTLER_RELEASE__:JSON.stringify(release)},build:{target:workspaceBrowserTargets,outDir:'dist/client',rolldownOptions:{
 input:{main:fileURLToPath(new URL('./index.html',import.meta.url))},
 output:{codeSplitting:{groups:[{name:workspaceGroup(),includeDependenciesRecursively:false}]}}
}}});
