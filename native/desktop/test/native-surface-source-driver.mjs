import {app,BrowserWindow} from 'electron';
import {createInterface} from 'node:readline';
import {join} from 'node:path';
import {createWebsiteSession} from '../engine.mjs';
import {BrowserTabs} from '../tabs.mjs';
import {createNativeBrowserRuntime} from '../native-browser/runtime.mjs';
const directory=process.argv[2];app.setPath('userData',join(directory,'profile'));app.on('window-all-closed',()=>{});
async function main(){let window,runtime,tabs;
try{
 await app.whenReady();window=new BrowserWindow({show:false,width:1280,height:900});const context={id:'local',mode:'local',session:await createWebsiteSession('persist:fixture')};
 tabs=new BrowserTabs({window,websiteSession:context.session,defaultContext:context});
 runtime=await createNativeBrowserRuntime({tabs,context,configPath:join(directory,'native-browser.json')});
 console.log(JSON.stringify({ready:true}));
 if(process.argv[3]){while(!(await (await fetch(process.argv[3])).json()).close)await new Promise(resolve=>setTimeout(resolve,100));}
 else for await(const line of createInterface({input:process.stdin}))if(line==='close')break;
}catch(error){console.error(error.stack);process.exitCode=1;}finally{await runtime?.close();tabs?.destroy();window?.destroy();app.exit(process.exitCode??0);}}
void main().catch(error=>{console.error(error.stack);app.exit(1);});
