import {mkdtempSync,mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
// @ts-ignore Node publication tooling.
import {sealDirectory} from '../../scripts/release-lib.mjs';

export function clientRelease(root:string,buildId:string,channel='development'){
 const directory=mkdtempSync(join(root,'client-'));
 const build={format:1,application:'mac-butler',version:'1.2.3',buildId,builtAt:'2026-10-16T00:00:00.000Z',revision:'a'.repeat(40),apiVersion:1};
 mkdirSync(join(directory,'assets'));
 writeFileSync(join(directory,'index.html'),`<html><script type="module" src="./assets/app.js"></script><link rel="stylesheet" href="/assets/app.css"><body>${buildId}</body></html>`);
 writeFileSync(join(directory,'assets/app.js'),`import './chunk.js'; console.log('${buildId}');`);
 writeFileSync(join(directory,'assets/chunk.js'),`export const version='${buildId}';`);
 writeFileSync(join(directory,'assets/app.css'),`/* ${buildId} */`);
 mkdirSync(join(directory,'tools/viewer'),{recursive:true});
 writeFileSync(join(directory,'tools/viewer/index.html'),'<script src="./worker.js"></script>');
 writeFileSync(join(directory,'tools/viewer/worker.js'),'console.log("viewer")');
 writeFileSync(join(directory,'build-info.json'),JSON.stringify(build));
 writeFileSync(join(directory,'release-info.json'),JSON.stringify({...build,channel,tag:channel==='stable'?'v1.2.3':null}));
 sealDirectory(directory);
 return directory;
}
