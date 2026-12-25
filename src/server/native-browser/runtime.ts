import {randomBytes,randomUUID} from 'node:crypto';
import {readFile,lstat,writeFile,rename,unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {privatePath,secureDirectory} from '../../shared/private-files.mjs';
import {DailyChromeBridge} from '../browser/daily-chrome/bridge.js';
import {NATIVE_BROWSER_CLIENT_ID,nativeBrowserConnectionSchema} from '../../shared/native-browser-source.js';
import {PageGateway} from './page-gateway.js';
import {NativeSessionGateway} from './session-gateway.js';
export async function prepareNativeSessionGateway(dataDir:string){
 const path=join(dataDir,'native-browser.json'),info=await lstat(path);
 if(!info.isFile()||info.nlink!==1||info.size>8192||!privatePath(path,info))throw Error('Native browser credential is not private');
 const config=nativeBrowserConnectionSchema.parse(JSON.parse(await readFile(path,'utf8')));return new NativeSessionGateway({token:config.token});
}
export async function prepareNativePageGateway(dataDir:string){
 const path=join(dataDir,'native-browser.json'),info=await lstat(path);
 if(!info.isFile()||info.nlink!==1||info.size>8192||!privatePath(path,info))throw Error('Native browser credential is not private');
 const config=nativeBrowserConnectionSchema.parse(JSON.parse(await readFile(path,'utf8')));return new PageGateway({token:config.token});
}
export async function prepareNativeBrowserBridge({dataDir,port}:{dataDir:string;port:number}){
 if(!Number.isSafeInteger(port)||port<1||port>65535)throw Error('Invalid native browser port');
 const path=join(dataDir,'native-browser.json');let token:string,previous:ReturnType<typeof nativeBrowserConnectionSchema.parse>|undefined;
 try{const info=await lstat(path);if(!info.isFile()||info.nlink!==1||info.size>8192||!privatePath(path,info))throw Error('Native browser credential is not private');previous=nativeBrowserConnectionSchema.parse(JSON.parse(await readFile(path,'utf8')));token=previous.token;}
 catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;token=randomBytes(32).toString('hex');}
 const config=nativeBrowserConnectionSchema.parse({format:1,clientId:NATIVE_BROWSER_CLIENT_ID,token,endpoint:`ws://127.0.0.1:${port}/api/native/desktop-browser`});secureDirectory(dataDir);const temporary=path+'.tmp-'+randomUUID();
 // The desktop watches this credential during reconnect. Keep an unchanged
 // registration in place rather than replacing a file it may be reading on Windows.
 if(previous?.endpoint===config.endpoint)return new DailyChromeBridge({extensionId:NATIVE_BROWSER_CLIENT_ID,token});
 try{await writeFile(temporary,JSON.stringify(config)+'\n',{mode:0o600,flag:'wx'});if(!privatePath(temporary))throw Error('Native browser credential is not private');await rename(temporary,path);}finally{await unlink(temporary).catch(error=>{if(error.code!=='ENOENT')throw error;});}
 return new DailyChromeBridge({extensionId:NATIVE_BROWSER_CLIENT_ID,token});
}
