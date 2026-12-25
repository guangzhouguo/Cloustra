import type {ChromeAction} from '../../../shared/chrome-browser.js';
import type {DailyChromeSource} from './source.js';
import {browserError} from '../network.js';
import {chromeActionSchema} from '../../../shared/remote/chrome-browser.js';
/** One typed operation crosses the native pipe; its native steps and source
 * confirmation execute in Chrome even if the backend connection drops. */
export class DailyChromeCapture {
 constructor(private source:DailyChromeSource){}
 async apply(action:ChromeAction,leaseId:string,seq:number,guard:()=>void,requestId?:string){guard();if(action.kind==='viewport'||action.kind==='scroll'&&action.mailList!==true)return;if(!('nodeId'in action)||!this.source.nativeDocumentId)throw browserError('网页交互尚未准备好。',409);await this.source.command({kind:'feedback',documentId:this.source.nativeDocumentId,leaseId,seq,action:chromeActionSchema.parse(action)},{requestId,beforeDispatch:guard});}
}
