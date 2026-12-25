import {defineConfig} from 'vite';
import appConfig from './vite.config.ts';
import react from '@vitejs/plugin-react';
import {workspaceBrowserTargets} from './scripts/workspace-browser-targets.ts';
import {brotliCompressSync,constants} from 'node:zlib';
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

// The editor lives in its own document. Building it separately keeps the main
// application lazy and avoids a fan-out of shared JS requests through the phone relay.
export default defineConfig({
 // office.html can also bootstrap the authenticated session or tool window.
 // Use the exact application release flags and keep the existing public assets.
 base:'./',define:appConfig.define,publicDir:false,plugins:[react(),{
  name:'word-startup-assets',apply:'build',
  writeBundle(options,bundle){
   if(!options.dir)throw Error('Word assets require an output directory');
   for(const chunk of Object.values(bundle))if(chunk.type==='chunk'&&chunk.facadeModuleId?.endsWith('/office/frame.tsx')){
    // Vite finalizes dynamic imports after generateBundle. Compress the exact served bytes.
    const file=join(options.dir,chunk.fileName);
    writeFileSync(file+'.br',brotliCompressSync(readFileSync(file),{params:{[constants.BROTLI_PARAM_QUALITY]:11}}));
   }
  },
 }],
 build:{target:workspaceBrowserTargets,outDir:'dist/client',emptyOutDir:false,modulePreload:{polyfill:false,
   // A failed preload of the entry followed by import() downloads it twice.
   // Let import() own the big file; preload only its dependencies.
   resolveDependencies:(name,deps)=>deps.filter(dep=>dep!==name),
  },
  rollupOptions:{input:{office:fileURLToPath(new URL('./office.html',import.meta.url))}}},
});
