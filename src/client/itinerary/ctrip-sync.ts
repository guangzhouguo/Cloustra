import {apiGet,apiPost,captureAccessCheck} from '../api';
import {readTabDocument} from '../chrome-browser/read-document';
import type {ChromeAction,ChromeReceipt,ChromeTabView} from '../../shared/chrome-browser';
import {ctripOrderId,ctripOrders,ctripPageControls,ctripPageRows,type CtripImport} from './ctrip-orders';
import {ctripOrdersUrl} from './web-pages';

export interface CtripCursor {tabId?:string;lease?:string;lastPage?:string;seq?:number;pages:number}
export const newCursor=():CtripCursor=>({pages:0});
const base='/api/browser/chrome/';
const controlled=(t:ChromeTabView)=>!!t.leaseId&&(!t.interaction||t.interaction.isController);
function orderPage(url:string) {
  try {const u=new URL(url);return u.origin==='https://my.ctrip.com'&&!u.username&&!u.password&&u.pathname.replace(/\/$/,'')==='/myinfo/all';}
  catch{return false;}
}
function pause(signal:AbortSignal){
  return new Promise<void>((done,fail)=>{
    signal.throwIfAborted();
    const cancel=()=>{clearTimeout(timer);fail(signal.reason);};
    const timer=setTimeout(()=>{signal.removeEventListener('abort',cancel);done();},500);
    signal.addEventListener('abort',cancel,{once:true});
  });
}
export async function syncCtrip(mode:'web'|'export',cursor:CtripCursor,signal:AbortSignal,
  progress:(text:string)=>void,savePage:(batch:CtripImport)=>Promise<void>){
  const authorized=captureAccessCheck(signal);
  const status=async()=>{authorized();const s=await apiGet<{tabs:ChromeTabView[]}>(base+'status',signal);authorized();return s.tabs;};
  const tabs=await status();
  if(!cursor.tabId){
    const matches=tabs.filter(t=>controlled(t)&&orderPage(t.url));
    const tab=matches.length===1?matches[0]:await apiPost<ChromeTabView>(base+'tabs/open',{url:ctripOrdersUrl,requestId:crypto.randomUUID()},30000,signal);
    cursor.tabId=tab.tabId;cursor.lease=tab.leaseId;
  }
  async function current(){
    const tab=(await status()).find(t=>t.tabId===cursor.tabId);
    if(!tab||!controlled(tab)||cursor.lease&&cursor.lease!==tab.leaseId)throw Error('携程标签已关闭或控制权已变化，请重新开始同步。');
    cursor.lease=tab.leaseId;
    if(!tab.loading&&tab.url!=='about:blank'&&!orderPage(tab.url))throw Error('请在云舱的携程网页完成登录或验证，进入「全部订单」后继续。');
    return tab;
  }
  async function act(tab:ChromeTabView,action:ChromeAction){
    const fresh=await current();
    if(fresh.documentId!==tab.documentId||!orderPage(fresh.url)||fresh.loading)throw Error('携程页面已切换，请继续同步。');
    const seq=Math.max(cursor.seq??0,fresh.view?.lastSeq??0)+1;
    cursor.seq=seq;
    const receipt=await apiPost<ChromeReceipt>(base+'command',{tabId:fresh.tabId,documentId:fresh.documentId,leaseId:fresh.leaseId,
      ...(fresh.view?{viewId:fresh.view.viewId}:{}),seq,requestId:crypto.randomUUID(),action},15000,signal);
    if(receipt.phase!=='dispatched')throw Error('网页操作结果待确认，请查看携程页面后继续。');
  }
  const seen=new Set<string>();
  let reset=false,awaitingPage='',openedExport=false,until=Date.now()+15000;
  progress(mode==='export'?'正在打开携程官方历史导出…':'正在读取携程全部订单页…');
  for(;;){
    if(Date.now()>until)throw Error(openedExport?'携程尚未显示全部年份的下载按钮，可在原网页完成导出。':'携程尚未显示可核对的订单列表，请查看登录状态或继续同步。');
    const tab=await current();
    if(tab.loading||!orderPage(tab.url)){await pause(signal);continue;}
    const doc=await readTabDocument(tab,false,apiPost,signal,authorized);
    if(!orderPage(doc.url))throw Error('携程页面已变化，请查看原网页。');
    const controls=ctripPageControls(doc.nodes);
    if(mode==='export'){
      if(controls.download!==undefined){await act(tab,{kind:'click',nodeId:controls.download});return '已请求携程下载全部预订年份。保存后在这里选择官方 Excel 文件。';}
      if(controls.exportOpen)throw Error('请在携程导出窗口选择「全部」预订年份，完成下载后选择文件。');
      if(!openedExport&&controls.exportLink!==undefined){await act(tab,{kind:'click',nodeId:controls.exportLink});openedExport=true;}
      await pause(signal);continue;
    }
    const rows=ctripPageRows(doc.nodes);
    if(!cursor.pages&&!reset&&(controls.page&&controls.page!==1||controls.filter&&controls.filter!=='全部订单')){
      reset=true;await act(tab,{kind:'navigate',url:ctripOrdersUrl});await pause(signal);continue;
    }
    if(!rows.length){
      if(controls.noOrders&&!awaitingPage&&(!controls.filter||controls.filter==='全部订单'))return '携程显示当前网页范围内没有订单。';
      await pause(signal);continue;
    }
    if(controls.filter&&controls.filter!=='全部订单'||!cursor.pages&&controls.page&&controls.page!==1){await pause(signal);continue;}
    const signature=JSON.stringify(rows.map(row=>ctripOrderId(row.order)??row.title));
    if(signature===awaitingPage){await pause(signal);continue;}
    if(seen.has(signature))throw Error('携程重复返回已读取的页面。已保存的订单可在历史记录中查看。');
    seen.add(signature);
    if(signature!==cursor.lastPage){
      progress('正在核对第 '+(cursor.pages+1)+' 页的携程订单…');
      await savePage(ctripOrders(rows));authorized();cursor.lastPage=signature;cursor.pages++;
    }
    if(!controls.pagerKnown)return '已读取当前页。携程未显示可识别的翻页控件，覆盖范围为当前页。';
    if(controls.next===undefined)return '已读完本次网页列表，共 '+cursor.pages+' 页。更早的记录可从官方历史导出补入。';
    if(seen.size>=100)throw Error('本批页面已保存，可以继续读取下一批。');
    await act(tab,{kind:'click',nodeId:controls.next});
    awaitingPage=signature;until=Date.now()+15000;await pause(signal);
  }
}
