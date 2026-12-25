import {uiText} from './language';
import type {FileSearchSnapshot, FileSearchStreamEvent, SearchResponse} from '../shared/unified-search';
import {ApiResponseError, captureAccessCheck, isLocalContentAccess, getAccessSignal, getToken, requirePairing} from './api';
import {computerUrl} from './computer-scope';

/** A single local POST serves both streaming hosts and older JSON-only hosts. */
export async function streamFileSearch(body:unknown, signal:AbortSignal, onProgress:(snapshot:FileSearchSnapshot)=>void):Promise<SearchResponse> {
  if(!isLocalContentAccess()) throw Error('文件查找需要本机连接。');
  const token=getToken();
  if(!token) throw Error('尚未建立安全连接，请刷新后重试。');
  const active=AbortSignal.any([signal,getAccessSignal(),AbortSignal.timeout(120_000)]);
  const check=captureAccessCheck(active);
  check();
  const response=await fetch(computerUrl('/api/unified-search/query'),{
    method:'POST',credentials:'same-origin',signal:active,
    headers:{'Content-Type':'application/json',Accept:'application/x-ndjson','X-Butler-Token':token},
    body:JSON.stringify(body),
  });
  check();
  if(!response.ok){
    const detail=await response.json().catch(()=>null);
    check();
    if(response.status===401 && detail?.code==='PAIRING_REQUIRED') requirePairing();
    if(response.status===403 && detail?.code==='CONNECTION_REJECTED') requirePairing('connection-rejected');
    throw new ApiResponseError(detail?.error || detail?.message || uiText('搜索请求失败（{0}）。',response.status),response.status);
  }
  if(response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase()!=='application/x-ndjson'){
    const value:SearchResponse=await response.json();
    check();
    return value;
  }
  if(!response.body) throw Error('没有收到搜索结果。');
  const reader=response.body.pipeThrough(new TextDecoderStream()).getReader();
  let pending='';
  try{
    while(true){
      const {done,value}=await reader.read();
      check();
      pending+=value??'';
      const lines=pending.split('\n');
      pending=done?'':lines.pop()!;
      for(const line of lines){
        if(!line.trim()) continue;
        const event:FileSearchStreamEvent=JSON.parse(line);
        switch(event.type){
          case 'progress': onProgress(event.snapshot);break;
          case 'complete': return event.result;
          case 'error': throw Error(event.message);
          default: throw Error('收到无法识别的搜索结果。');
        }
      }
      if(done) throw Error('搜索连接在最终排序返回前中断。');
    }
  }finally{
    void reader.cancel().catch(()=>{});
    reader.releaseLock();
  }
}

// Keep wire labels and ranking evidence intact. Never rewrite the matched
// search term, snippet, path, or title.
export function fileIndexText(label:string){
  return label.replace(/^(Spotlight) (?=正文索引命中|索引|图片)/,'本机')
    .replace(/^(当前 |此候选没有可在本机核对的 |这台设备无法使用 |部分目录在 |部分搜索目录在 |该轮在可用目录的 |部分 |)Spotlight(?= |$)/,'$1本机文件索引')
    .replace('但 Spotlight 没有将其标记为图片','但本机文件索引没有将其标记为图片');
}
