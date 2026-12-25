import {StandaloneChromiumSource,type StandaloneChromiumOptions} from './source.js';
import {DailyChromeHost} from '../daily-chrome/host.js';
import {DailyChromeBrowserService} from '../daily-chrome/service.js';

/** Reuses ownership/receipts/renderer contracts, not the daily Chrome process. */
export class StandaloneBrowserService extends DailyChromeBrowserService {
 readonly source:StandaloneChromiumSource;
 constructor(options:StandaloneChromiumOptions){const source=new StandaloneChromiumSource(options);super(new DailyChromeHost(source),{source:'standalone-chromium',start:()=>source.start()});this.source=source;}
 override async close(){await super.close();await this.source.close();}
}
