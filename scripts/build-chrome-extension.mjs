import {build} from 'vite';
import {mkdir,readFile,copyFile,writeFile} from 'node:fs/promises';
import {resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..'),out=resolve(root,process.env.BUTLER_CHROME_EXTENSION_OUT??'dist/chrome-extension');
await mkdir(out,{recursive:true});
await build({configFile:false,root,publicDir:false,logLevel:'warn',build:{outDir:out,emptyOutDir:true,target:'es2022',minify:true,rollupOptions:{input:{background:resolve(root,'extensions/daily-chrome/background.ts'),popup:resolve(root,'extensions/daily-chrome/popup.ts')},output:{format:'es',entryFileNames:'[name].js',chunkFileNames:'chunks/[name]-[hash].js'}}}});
await copyFile(resolve(root,'extensions/daily-chrome/manifest.json'),resolve(out,'manifest.json'));await copyFile(resolve(root,'extensions/daily-chrome/popup.html'),resolve(out,'popup.html'));
const manifest=JSON.parse(await readFile(resolve(out,'manifest.json'),'utf8'));await writeFile(resolve(out,'build.json'),JSON.stringify({version:manifest.version,protocol:'daily-chrome/1'})+'\n');console.log('Daily Chrome extension: '+out);
