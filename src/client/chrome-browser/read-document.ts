import {apiPost} from '../api';
import {CHROME_LIMITS,type ChromeSnapshot,type ChromeSnapshotPage,type ChromeTabView} from '../../shared/chrome-browser';
import {unpackChromeWire} from '../../shared/chrome-wire';
import {readChromeBlocks} from './parallel-read';

/** Validate every chunk against one leased document before making its contents available. */
export async function readTabDocument(tab:ChromeTabView,compact:boolean,post:typeof apiPost,signal:AbortSignal,check:()=>void){
  if(!tab.leaseId)throw Error('请先接管这个标签。');
  const scope={tabId:tab.tabId,documentId:tab.documentId,leaseId:tab.leaseId,...(compact?{format:'compact-v1' as const}:{})};
  let revision=-1,snapshotId='',pageCount:number|undefined,received=0;
  async function read(index:number){
    check();
    const page=await post<ChromeSnapshotPage>('/api/browser/chrome/snapshot',index?{...scope,snapshotId,cursor:index}:scope,15000,signal);
    check();
    if(index===0){
      ({snapshotId,revision,pageCount}=page);
      if(pageCount!==undefined&&(!Number.isSafeInteger(pageCount)||pageCount<1||pageCount>256))throw Error('网页结构分页无效。');
    }
    const sameDocument=page.format===scope.format&&page.documentId===scope.documentId&&!!snapshotId&&snapshotId===page.snapshotId
      &&Number.isSafeInteger(revision)&&revision>=0&&revision===page.revision;
    const validCursor=index<256&&page.pageCount===pageCount&&(page.cursor===undefined||page.cursor===index+1)
      &&(pageCount===undefined||(page.cursor!==undefined)===(index+1<pageCount));
    if(!sameDocument||!validCursor||typeof page.data!=='string'||page.data.length>CHROME_LIMITS.pageBytes)throw Error('网页结构版本或大小无效。');
    const binary=atob(page.data);
    received+=binary.length;
    if(received>CHROME_LIMITS.snapshotBytes)throw Error('网页结构过大。');
    return {binary,cursor:page.cursor};
  }
  let page=await read(0);
  const chunks=[page.binary];
  if(pageCount!==undefined){
    const rest=await readChromeBlocks(1,pageCount,read,check);
    for(const part of rest)chunks.push(part.binary);
  }else{
    while(page.cursor!==undefined){page=await read(page.cursor);chunks.push(page.binary);}
  }
  check();
  const bytes=new Uint8Array(received);
  let offset=0;
  for(const chunk of chunks)for(let i=0;i<chunk.length;i++)bytes[offset++]=chunk.charCodeAt(i);
  const parsed=JSON.parse(new TextDecoder().decode(bytes));
  const doc=compact?unpackChromeWire<ChromeSnapshot>(parsed):parsed as ChromeSnapshot;
  if(doc.documentId!==scope.documentId||doc.revision!==revision||!Array.isArray(doc.nodes))throw Error('网页结构不完整。');
  return doc;
}
