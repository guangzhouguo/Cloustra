import {it,expect} from 'vitest';
import {DeepSeekHarness} from '@deepseek-ai/dsh-sdk-client';
import {writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {privateTemp} from './helpers/private-temp';
import {createPrivateDirectory} from '../src/server/orchestration/private-storage.js';
import {dshLeadPatch} from '../src/server/orchestration/dsh-lead-driver.js';
it.skipIf(process.platform!=='win32')('initializes and closes the pinned DSH process without submitting a model turn',async()=>{
 const root=privateTemp(join(tmpdir(),'cloustra-dsh-')),home=join(root,'home'),workspace=join(root,'workspace');createPrivateDirectory(home);createPrivateDirectory(workspace);
 const patch=join(root,'leader.patch.json');writeFileSync(patch,JSON.stringify(dshLeadPatch(workspace,'deepseek-chat')));
 const harness=new DeepSeekHarness({profile:'sdk-minimal',dshHome:home,patches:[patch],cwd:workspace,processCwd:workspace,provider:'deepseek-official',model:'deepseek-chat',initializeTimeoutMs:20000,env:{PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,TEMP:home,TMP:home,HOME:home,USERPROFILE:home,APPDATA:home,LOCALAPPDATA:home,MAC_BUTLER_DEEPSEEK_API_KEY:'isolated-initialization-fixture',DSH_TELEMETRY_DISABLED:'1'}});
 try{await expect(harness.start()).resolves.toBeUndefined();}finally{await harness.close();rmSync(root,{recursive:true,force:true});}
},30000);
