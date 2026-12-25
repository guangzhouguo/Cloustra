import type {DailyChromeApi} from './api';
import {BrowserSourceMedia} from '../../src/shared/browser-source/media';
export class SourceMediaAgent extends BrowserSourceMedia {
 constructor(api:DailyChromeApi,tabId:number){super({command:(method,params)=>api.debugger.sendCommand({tabId},method,params),getMuted:async()=>!!(await api.tabs.get(tabId)).mutedInfo?.muted,setMuted:muted=>api.tabs.update(tabId,{muted})});}
}
