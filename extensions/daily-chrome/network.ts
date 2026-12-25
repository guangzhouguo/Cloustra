import type {DailyChromeApi} from './api';
import type {DailyChromeEvent} from '../../src/shared/daily-chrome';
import {BrowserSourceNetwork} from '../../src/server/browser/chrome/source-network';
export class SourceNetwork extends BrowserSourceNetwork {
 constructor(api:DailyChromeApi,tabId:number,mainFrame:()=>string|undefined,emit:(event:DailyChromeEvent)=>void){super((method,params)=>api.debugger.sendCommand({tabId},method,params),mainFrame,emit);}
}
