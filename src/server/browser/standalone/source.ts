import {windowsBrowser} from '../executable.js';
import {mkdir} from 'node:fs/promises';
import {OwnedBrowserSource} from './source-core.js';
export interface StandaloneChromiumOptions {profileDir:string;executablePath?:string;headless?:boolean;proxy?:{server:string;bypass?:string};searchUrl?:string}
/** Isolated task/developer runtime. Ordinary native browsing supplies its own
 * Electron context to OwnedBrowserSource instead of using this launcher. */
export class StandaloneChromiumSource extends OwnedBrowserSource {
 constructor(options:StandaloneChromiumOptions){super({searchUrl:options.searchUrl,openContext:async()=>{
  await mkdir(options.profileDir,{recursive:true,mode:0o700});
  const {chromium}=await import('playwright-core');
  return chromium.launchPersistentContext(options.profileDir,{channel:'chromium',headless:options.headless??true,executablePath:options.executablePath??windowsBrowser(),proxy:options.proxy,hasTouch:true,viewport:{width:1280,height:900},args:['--mute-audio','--disable-features=Translate','--disable-background-timer-throttling','--disable-renderer-backgrounding']});
 }});}
}
