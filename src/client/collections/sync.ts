import {apiGet,apiPost,captureAccessCheck} from '../api';
import {readTabDocument} from '../chrome-browser/read-document';
import type {ChromeAction,ChromeReceipt,ChromeTabView} from '../../shared/chrome-browser';
import {collectionHome,collectionWork,type CollectionSource,type Coverage} from '../../shared/collections';
import {parseFavorites,personalFavorites,type WorkCard} from './douyin-collection';

const root='/api/browser/chrome/';
export const controlled=(t:ChromeTabView)=>!!t.leaseId&&(!t.interaction||t.interaction.isController);
export interface SyncCursor {tabId?:string;lease?:string;seq:number}
const wait=(ms:number,signal:AbortSignal)=>new Promise<void>((ok,fail)=>{
  signal.throwIfAborted();
  const cancel=()=>{clearTimeout(timer);fail(signal.reason);};
  const timer=setTimeout(()=>{signal.removeEventListener('abort',cancel);ok();},ms);
  signal.addEventListener('abort',cancel,{once:true});
});
export async function syncFavorites(cursor:SyncCursor,signal:AbortSignal,save:(items:CollectionSource[])=>Promise<void>,progress:(message:string)=>void){
  const check=captureAccessCheck(signal);
  const status=async()=>{check();const result=await apiGet<{tabs:ChromeTabView[]}>(root+'status',signal);check();return result.tabs;};
  let tabs=await status(),tab=tabs.find(t=>t.tabId===cursor.tabId&&t.leaseId===cursor.lease&&controlled(t)&&personalFavorites(t.url));
  if(!tab){
    const candidates=tabs.filter(t=>controlled(t)&&personalFavorites(t.url));
    tab=candidates.at(-1)??await apiPost<ChromeTabView>(root+'tabs/open',{url:collectionHome,requestId:crypto.randomUUID()},30000,signal);
    check();cursor.tabId=tab.tabId;cursor.lease=tab.leaseId;cursor.seq=0;
  }
  const current=async()=>{
    const fresh=(await status()).find(t=>t.tabId===cursor.tabId&&t.leaseId===cursor.lease&&controlled(t));
    if(!fresh)throw Error('收藏页已关闭或已交还控制。请重新同步。');
    return fresh;
  };
  async function act(view:ChromeTabView,action:ChromeAction){
    const fresh=await current();
    if(fresh.documentId!==view.documentId||fresh.url!==view.url||fresh.loading)throw Error('抖音页面已变化，请继续同步。');
    const seq=Math.max(cursor.seq,fresh.view?.lastSeq??0)+1;cursor.seq=seq;
    return apiPost<ChromeReceipt>(root+'command',{tabId:fresh.tabId,leaseId:fresh.leaseId,documentId:fresh.documentId,
      ...(fresh.view?{viewId:fresh.view.viewId}:{}),seq,requestId:crypto.randomUUID(),action},15000,signal);
  }
  // Some host versions deliver anchors as inert placeholders. Following an actual
  // work link obtains its official permalink without guessing a title-based ID.
  async function followWork(card:WorkCard,view:ChromeTabView){
    if(!card.linkNode||!personalFavorites(view.url))return;
    const before=new Set((await status()).map(t=>t.tabId));
    await act(view,{kind:'click',nodeId:card.linkNode});
    for(let i=0;i<10;i++){
      await wait(260,signal);tabs=await status();
      const source=tabs.find(t=>t.tabId===view.tabId&&t.leaseId===view.leaseId&&controlled(t));
      if(!source)throw Error('网页控制已变化，请继续同步。');
      const children=tabs.filter(t=>!before.has(t.tabId)&&t.openerTabId===view.tabId&&controlled(t)&&collectionWork(t.url));
      if(children.length>1)throw Error('收藏页打开了多个作品，请回到收藏列表继续。');
      const child=children[0];
      if(child){
        const work=collectionWork(child.url);
        await apiPost(root+'tabs/close',{tabId:child.tabId,requestId:crypto.randomUUID()},15000,signal);check();return work?.url;
      }
      const work=collectionWork(source.url);
      if(work&&!source.loading){
        await act(source,{kind:'back'});
        for(let turn=0;turn<18;turn++){await wait(250,signal);const restored=await current();if(!restored.loading&&personalFavorites(restored.url))return work.url;}
        throw Error('已打开作品。请回到抖音个人收藏页后继续同步。');
      }
      if(!source.loading&&!personalFavorites(source.url)&&source.url!==view.url)throw Error('当前页已离开个人收藏，请返回抖音收藏页。');
    }
  }
  const seen=new Set<string>(),resolved=new Set<string>(),skipped=new Set<string>();
  let freshUntil=Date.now()+14000,lastSignature='',quiet=0,reads=0,structureSkipped=0;
  const finish=(coverage:Coverage)=>({coverage,recognized:seen.size,skipped:skipped.size+structureSkipped});
  while(reads<180){
    check();const view=await current();
    if(view.loading||view.url==='about:blank'){if(Date.now()>freshUntil)throw Error('抖音网页尚未载入，请稍后继续。');await wait(450,signal);continue;}
    const doc=await readTabDocument(view,false,apiPost,signal,check);
    if(doc.url!==view.url){if(Date.now()>freshUntil)throw Error('抖音页面正在切换，请继续同步。');await wait(350,signal);continue;}
    const page=parseFavorites(doc);
    if(page.state==='login'||page.state==='verify')throw Error('抖音要求本人'+(page.state==='verify'?'完成网页验证':'登录后查看个人收藏')+'。完成后可继续同步。');
    if(!personalFavorites(doc.url))throw Error('请在抖音进入「我 → 收藏 → 视频」，然后继续同步。');
    if(page.state==='unknown'||!page.cards.length&&!page.empty&&!page.end){
      if(Date.now()>freshUntil){if(seen.size)return finish('partial');throw Error('未识别到个人收藏作品列表。请核对抖音原页后重试。');}
      await wait(550,signal);continue;
    }
    reads++;structureSkipped=Math.max(structureSkipped,page.skipped);
    const batch:CollectionSource[]=[];
    for(const card of page.cards){
      const work=card.url&&collectionWork(card.url);
      if(work&&!seen.has(work.id)){seen.add(work.id);batch.push({...card.fields,url:work.url});}
    }
    for(let i=0;i<batch.length;i+=30){await save(batch.slice(i,i+30));check();}
    progress('已核对 '+seen.size+' 个作品。');
    const missing=page.cards.find(c=>!c.url&&!resolved.has(c.key));
    if(missing){
      resolved.add(missing.key);
      const ambiguous=page.cards.filter(c=>c.key===missing.key).length>1;
      const url=ambiguous?undefined:await followWork(missing,view);
      const work=url&&collectionWork(url);
      if(work&&!seen.has(work.id)){await save([{...missing.fields,url:work.url}]);check();seen.add(work.id);}else if(!work)skipped.add(missing.key);
      freshUntil=Date.now()+12000;continue;
    }
    if(page.empty&&!seen.size)return finish('empty');
    if(page.end)return finish('end');
    const signature=JSON.stringify(page.cards.map(c=>c.url??c.key));
    quiet=signature===lastSignature?quiet+1:0;lastSignature=signature;
    if(quiet>=3||!page.scrollNode&&!page.next)return finish('partial');
    const receipt=await act(view,page.next?{kind:'click',nodeId:page.next}:{kind:'scroll',nodeId:page.scrollNode,top:page.top+700,left:0});
    if(receipt.phase==='unknown')return finish('partial');
    freshUntil=Date.now()+12000;await wait(850,signal);
  }
  return finish('partial');
}
