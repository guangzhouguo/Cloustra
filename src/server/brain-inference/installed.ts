import {resolveCodexReceiver} from './receiver.js';
import {createHash} from 'node:crypto';
import {existsSync} from 'node:fs';import {join} from 'node:path';import {homedir,userInfo} from 'node:os';
import {watchNativeConfiguration} from './native-configuration-watch.js';import {fileURLToPath} from 'node:url';
import {NativeInferenceProcess} from './native-process.js';import {NativeCodexSupply} from './native-supply.js';
import {nativeInferenceProxy} from './native-network.js';
import {ExistingCodexSupply} from './existing-codex.js';import {InferenceHost} from './rpc.js';
import {OwnerInferenceDevice,type DeviceInferenceInventory} from './device.js';import {requestOwnerInferenceHub} from './hub.js';
import type {OwnerInferencePolicy} from '../../shared/brain-inference.js';
type Connector={origin:string;secret:string;basePath?:string};
/** The native executable and its helpers are part of the sealed build. */
export function installedOwnerInference(o:{directory:string;connector:()=>Connector|null;inventory:()=>DeviceInferenceInventory;transitionInventory?:()=>Promise<DeviceInferenceInventory>;prepare:(p:OwnerInferencePolicy)=>Promise<void>;restoreLocal?:()=>Promise<void>;publishDeviceSource?:(policy:OwnerInferencePolicy)=>Promise<void>;readAccount:()=>Promise<unknown>;nativeExecutable?:string;localCodex?:string|null}){
 const call=async(operation:string,input:unknown,signal?:AbortSignal)=>{const c=o.connector();if(!c)throw Object.assign(Error('本人设备尚未接入账号。'),{status:503});return requestOwnerInferenceHub(c,operation,input,fetch,signal);};
 const directory=join(o.directory,'brain-inference');
 const device=new OwnerInferenceDevice({directory:join(directory,'device'),paired:()=>!!o.connector(),connectorStamp:()=>{
  const c=o.connector();return c?createHash('sha256').update(JSON.stringify([c.origin,c.basePath,c.secret])).digest('hex'):null;
 },call,inventory:o.inventory,transitionInventory:o.transitionInventory,prepare:o.prepare,restoreLocal:o.restoreLocal,publishDeviceSource:o.publishDeviceSource});
 const executable=o.nativeExecutable??fileURLToPath(new URL('./cloustra-native-inference'+(process.platform==='win32'?'.exe':''),import.meta.url));
 let watchHealthy=false;
 const native=existsSync(executable)?new NativeInferenceProcess({executable,cacheAllowed:()=>watchHealthy,proxy:()=>nativeInferenceProxy(directory)}):undefined;
 const supply=native?new NativeCodexSupply({native,cacheAllowed:()=>watchHealthy,ownerAccountId:()=>{const id=device.identity();return id?.hostId===id?.brainId?id?.accountId??null:null;}}):new ExistingCodexSupply(o.readAccount);
 const invalidateSupply=()=>{native?.invalidate();if(supply instanceof NativeCodexSupply)supply.invalidate();};
 const home=process.env.CODEX_HOME??join(homedir(),'.codex');
 const stopWatching=native?watchNativeConfiguration([
  home,join(home,'auth.json'),join(home,'config.toml'),
  '/etc/codex','/etc/codex/config.toml','/etc/codex/managed_config.toml','/etc/codex/requirements.toml',
  ...(process.platform==='darwin'?[
   '/Library/Managed Preferences',
   '/Library/Managed Preferences/com.openai.codex.plist',
   `/Library/Managed Preferences/${userInfo().username}/com.openai.codex.plist`,
   join(homedir(),'Library/Preferences/com.openai.codex.plist'),
  ]:[]),
 ],invalidateSupply,ready=>{watchHealthy=ready;if(!ready)invalidateSupply();}):()=>{};
 const host=new InferenceHost({dataDir:o.directory,supply,applyDeviceSource:(actor,deviceId,revision)=>device.applySourceChange(actor,deviceId,revision),responseStopped:native&&(signal=>native.responseStopped(signal)),authorize:e=>call('authorize',e),authorizeScopedReservation:(envelope,revision)=>call('authorize-scoped-reservation',{envelope,revision})});
 const receiverDirectory=fileURLToPath(new URL('./',import.meta.url));
 return {device,host,invalidateSupply,bodyExecutable:()=>resolveCodexReceiver(receiverDirectory,home,o.localCodex??null),start:()=>device.start(),close:async()=>{stopWatching();native?.invalidate();await device.close();await host.close();}};
}
