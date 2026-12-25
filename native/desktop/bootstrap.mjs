// This signed entry remains byte-for-byte fixed across ordinary content updates.
import {app,dialog} from 'electron';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {resolveRuntime} from './updates/runtime.mjs';
import {recoverPendingUpdate} from './updates/manager.mjs';
import {readRuntimeProbe} from './updates/probe-config.mjs';
import {captureStartupEvents} from './updates/startup-events.mjs';

const releaseStartupEvents=captureStartupEvents(app);
try{
 const resourcesPath=process.resourcesPath;
 const descriptor=JSON.parse(await readFile(join(resourcesPath,'cloustra-bootstrap.json')));
 const host=JSON.parse(await readFile(join(resourcesPath,'cloustra-host.json')));
 const probePath=process.argv.find(value=>value.startsWith('--cloustra-runtime-probe='))?.slice('--cloustra-runtime-probe='.length);
 const probe=probePath?await readRuntimeProbe(probePath):null;
 if(descriptor.format!=='cloustra-fixed-shell-v1'||descriptor.compatibility?.electron!==process.versions.electron)throw Error('固定启动程序与浏览器内核不兼容。');
 app.setName('云舱 Cloustra·开发版');
 app.setPath('userData',probe?.profile??join(app.getPath('appData'),'Butler Browser Dev'));
 // Recovery runs from trusted bundled code even if an interrupted update left
 // an external slot that cannot yet be loaded. Smoke processes own no recovery.
 if(!probe&&!process.argv.some(value=>value.startsWith('--cloustra-update-smoke=')))await recoverPendingUpdate(join(app.getPath('appData'),'Cloustra Updates'),host.node);
 const runtime=await resolveRuntime({root:probe?.runtimeRoot??host.root,resourcesPath,publicKey:await readFile(join(resourcesPath,'cloustra-update-public.pem')),compatibility:descriptor.compatibility});
 const metadata=runtime.metadata??JSON.parse(await readFile(join(runtime.resources,'cloustra-runtime-version.json')));
 Object.defineProperty(globalThis,Symbol.for('cloustra.runtime'),{value:Object.freeze({...runtime,metadata,compatibility:descriptor.compatibility}),writable:false,configurable:false});
 app.setAboutPanelOptions({applicationVersion:metadata.version});
 if(probe)Object.defineProperty(globalThis,Symbol.for('cloustra.runtime.probe'),{value:probe,writable:false,configurable:false});
 await import(pathToFileURL(join(runtime.resources,'app.asar',probe?'runtime-probe-entry.mjs':'main.mjs')).href);
 releaseStartupEvents();
}catch(error){dialog.showErrorBox('云舱模块校验未通过',error.message);app.exit(1);}
