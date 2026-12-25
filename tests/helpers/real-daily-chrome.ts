import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {createHash,randomBytes} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {WebSocketServer} from 'ws';
import {chromium} from 'playwright-core';
import {expect} from 'vitest';
import {DailyChromeBridge} from '../../src/server/browser/daily-chrome/bridge';
import {DailyChromeHost} from '../../src/server/browser/daily-chrome/host';
import {DailyChromeBrowserService} from '../../src/server/browser/daily-chrome/service';
/** Real extension/native process, only a fresh disposable Chrome profile. */
export async function realDailyChrome(options:{headless?:boolean;backForwardCache?:boolean}={}){
 const directory=await mkdtemp(join(tmpdir(),'daily-chrome-acceptance-')),profile=join(directory,'profile'),extension=join(directory,'extension'),token=randomBytes(32).toString('hex');let context:Awaited<ReturnType<typeof chromium.launchPersistentContext>>|undefined,bridge:DailyChromeBridge|undefined,wss:WebSocketServer|undefined,service:DailyChromeBrowserService|undefined;
 const close=async()=>{await service?.close();bridge?.dispose();await context?.close();if(wss){for(const client of wss.clients)client.terminate();await new Promise<void>(r=>wss!.close(()=>r()));}await rm(directory,{recursive:true,force:true});};
 try{await promisify(execFile)(process.execPath,['scripts/build-chrome-extension.mjs'],{cwd:resolve('.'),env:{...process.env,BUTLER_CHROME_EXTENSION_OUT:extension}});const manifest=JSON.parse(await readFile(join(extension,'manifest.json'),'utf8')),extensionId=[...createHash('sha256').update(Buffer.from(manifest.key,'base64')).digest().subarray(0,16)].map(b=>String.fromCharCode(97+(b>>4),97+(b&15))).join('');bridge=new DailyChromeBridge({extensionId,token});wss=new WebSocketServer({host:'127.0.0.1',port:0});await new Promise<void>(r=>wss!.once('listening',r));wss.on('connection',(socket,req)=>bridge!.attach(socket,{authorization:req.headers.authorization,origin:req.headers.origin}));
  const config=join(directory,'native.json'),launcher=join(directory,'native-host'),hosts=join(profile,'NativeMessagingHosts');await mkdir(hosts,{recursive:true});await writeFile(config,JSON.stringify({version:'daily-chrome/1',endpoint:`ws://127.0.0.1:${(wss.address() as {port:number}).port}/api/native/daily-chrome`,token}),{mode:0o600});const quote=(s:string)=>"'"+s.replaceAll("'","'\\''")+"'";await writeFile(launcher,'#!/bin/sh\nexec '+[process.execPath,'--import',resolve('node_modules/tsx/dist/loader.mjs'),resolve('src/server/browser/daily-chrome/native-host-entry.ts'),'--config',config,'--extension',extensionId].map(quote).join(' ')+' "$@" 2>>'+quote(join(directory,'native-errors.log'))+'\n',{mode:0o700});await writeFile(join(hosts,'com.mac_butler.daily_chrome.json'),JSON.stringify({name:'com.mac_butler.daily_chrome',description:'isolated acceptance test',path:launcher,type:'stdio',allowed_origins:[`chrome-extension://${extensionId}/`]}));
  context=await chromium.launchPersistentContext(profile,{channel:'chrome',headless:options.headless??true,ignoreDefaultArgs:['--disable-extensions',...(options.backForwardCache?['--disable-back-forward-cache']:[])],args:['--enable-unsafe-extension-debugging','--autoplay-policy=no-user-gesture-required']});const cdp=await context.browser()!.newBrowserCDPSession();await cdp.send('Extensions.loadUnpacked',{path:extension});const setup=await context.newPage();await setup.goto('chrome-extension://'+extensionId+'/popup.html');await expect.poll(()=>bridge!.state.connected,{timeout:15000}).toBe(true);await setup.close();service=new DailyChromeBrowserService(new DailyChromeHost(bridge));return {directory,context,bridge,service,disconnectNative:()=>{for(const client of wss!.clients)client.terminate();},close};
 }catch(error){await close();throw error;}
}
