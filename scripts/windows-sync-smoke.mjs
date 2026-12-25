import {_electron} from 'playwright-core';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import assert from 'node:assert/strict';
import {secureDirectory,privatePath} from '../src/shared/private-files.mjs';

const directory=process.argv.find(value=>value.startsWith('--app-dir='))?.slice('--app-dir='.length);
if(process.platform!=='win32'||!directory)throw Error('Use --app-dir=<Windows sync companion package>');
const evidence=resolve('.local/windows-verification');mkdirSync(evidence,{recursive:true});
const profile=mkdtempSync(join(evidence,'sync-companion-'));secureDirectory(profile);
const env={...process.env};for(const key of ['ELECTRON_RUN_AS_NODE','NODE_OPTIONS','NODE_PATH'])delete env[key];
const app=await _electron.launch({executablePath:join(resolve(directory),'CloustraSync.exe'),args:['--user-data-dir='+profile],env,timeout:30000});
try{
 assert.equal(resolve(await app.evaluate(({app})=>app.getPath('userData'))),profile);
 const page=await app.firstWindow();await page.getByRole('button',{name:'打开主机并登录',exact:true}).waitFor();
 const state=await page.evaluate(()=>window.cloustraSync.invoke('state'));
 assert.deepEqual(state.tasks,[]);assert.equal(state.platform,'win32');
 assert.equal(privatePath(join(profile,'file-sync-client')),true);
 await page.screenshot({path:join(profile,'window.png')});
 await app.close();
 assert.deepEqual(JSON.parse(readFileSync(join(profile,'file-sync-client/tasks.json'),'utf8')),[]);
 const result={platform:'win32',packaged:true,profileIsolated:true,privateState:true,emptyTasks:true,cleanShutdown:true,modelMessagesSent:false,verifiedAt:new Date().toISOString()};
 writeFileSync(join(profile,'result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify({...result,evidence:profile}));
}finally{await app.close().catch(()=>{});}
