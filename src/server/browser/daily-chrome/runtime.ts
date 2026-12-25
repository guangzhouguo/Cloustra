import {privatePath} from '../../../shared/private-files.mjs';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {readFile,writeFile,stat,mkdir,rename} from 'node:fs/promises';
import {join} from 'node:path';
import {DailyChromeBridge} from './bridge.js';
import {validateNativeConnection} from './native-host.js';
export async function prepareDailyChromeBridge(options:{dataDir:string;manifestPath:string;port:number}){
 const manifest=JSON.parse(await readFile(options.manifestPath,'utf8'));if(typeof manifest.key!=='string')throw Error('Daily Chrome extension identity is missing');
 const bytes=createHash('sha256').update(Buffer.from(manifest.key,'base64')).digest().subarray(0,16),extensionId=[...bytes].map(b=>String.fromCharCode(97+(b>>4),97+(b&15))).join(''),path=join(options.dataDir,'daily-chrome-native.json');let token:string;
 try{const info=await stat(path);if(!info.isFile()||info.size>8192||!privatePath(path,info))throw Error('Native bridge configuration is not private');const config=validateNativeConnection(JSON.parse(await readFile(path,'utf8')),`chrome-extension://${extensionId}/`,extensionId);token=config.token;}
 catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;token=randomBytes(32).toString('hex');}
 const config=validateNativeConnection({version:'daily-chrome/1',endpoint:`ws://127.0.0.1:${options.port}/api/native/daily-chrome`,token},`chrome-extension://${extensionId}/`,extensionId);await mkdir(options.dataDir,{recursive:true,mode:0o700});const temporary=path+'.tmp-'+randomUUID();await writeFile(temporary,JSON.stringify(config)+'\n',{mode:0o600,flag:'wx'});await rename(temporary,path);return new DailyChromeBridge({extensionId,token});
}
