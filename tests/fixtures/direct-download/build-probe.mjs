// Synthetic, static-only probe. This prepares files; it never publishes/selects a build.
import {build} from 'vite';
import {mkdir,copyFile,writeFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../../../',import.meta.url));
const out=resolve(process.argv[2]||join(root,'.local/task6-download-probe'));
await mkdir(out,{recursive:true});
await build({root,configFile:false,publicDir:false,logLevel:'silent',build:{outDir:out,emptyOutDir:false,lib:{entry:join(root,'tests/fixtures/direct-download/probe.ts'),formats:['es'],fileName:()=> 'probe.js'}}});
await copyFile(join(root,'tests/fixtures/direct-download/index.html'),join(out,'index.html'));
await mkdir(join(out,'tools/direct-download/1'),{recursive:true});
for(const name of ['bridge.html','worker.js'])await copyFile(join(root,'public/tools/direct-download/1',name),join(out,'tools/direct-download/1',name));
await writeFile(join(out,'probe-info.json'),JSON.stringify({syntheticOnly:true,filename:'中文合成下载🙂.bin',large:{bytes:104857600,sha256:'6928f6813359a1829125d59916ec425ead3075561d0e58737c4f38468d1738b8'},small:{bytes:120001,sha256:'8ad3a7480403a5e8aa2f72786a77dfca7447d64934099b788135fe133a5e648a'},instructions:'Tap save, finish native browser save, then choose that saved file in the file picker. Record device/OS/browser, size/name/SHA256 and verified=true. No business APIs.'},null,2)+'\n');
console.log(out);
