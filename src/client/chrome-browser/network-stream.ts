import type {DailyPreviewPage} from '../../shared/daily-chrome-preview';
type Post=(path:string,body:unknown,timeout?:number,signal?:AbortSignal)=>Promise<DailyPreviewPage>;
export async function readDailyNetwork(scope:{tabId:string;documentId:string;leaseId:string},post:Post,deliver:(page:DailyPreviewPage)=>void,signal:AbortSignal,cursor=0){
 while(!signal.aborted){const page=await post('/api/browser/chrome/network',{...scope,cursor,waitMs:20000},25000,signal);signal.throwIfAborted();if(page.version!==1||page.documentId!==scope.documentId||!Number.isSafeInteger(page.cursor)||page.cursor<cursor||!Array.isArray(page.events)||page.events.length>20000||JSON.stringify(page).length>350000)throw Error('并联数据的文档或顺序已变化。');if(page.events.length){deliver(page);cursor=page.cursor;}}
}
