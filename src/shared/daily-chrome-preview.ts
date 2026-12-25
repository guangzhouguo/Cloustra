import type {ChromeSnapshot,ChromeDelta} from './chrome-browser.js';
export interface DailyStyleSheet {id:string;url:string;text:string;href?:string;media?:string;disabled?:boolean}
export type DailyPreviewToken={kind:'start';tag:string;namespace?:'svg';attrs:Record<string,string>;resources?:Record<string,string>;void:boolean}|{kind:'end';tag:string}|{kind:'text';text:string}|{kind:'style';id:string;text:string;url:string}|{kind:'stylesheet';url:string};
export type FramePreview={kind:'frame';sequence?:number;documentId:string;snapshot?:ChromeSnapshot;delta?:ChromeDelta;styles?:DailyStyleSheet[];closed?:true};
export type DailyPreviewData=FramePreview|{kind:'html';tokens:DailyPreviewToken[]}|{kind:'resource';id:string;url:string;mime:string;charset?:string;sha256?:string;data:string;offset:number;size:number}|{kind:'inline-styles';sequence?:number;manifest?:true;styles:DailyStyleSheet[]};
export type DailyPreviewEvent=DailyPreviewData|{kind:'fragment';id:string;part:number;total:number;data:string;styleBytes?:number};
export interface DailyPreviewPage {version:1;documentId:string;cursor:number;events:DailyPreviewEvent[];more:boolean;reset?:boolean}
