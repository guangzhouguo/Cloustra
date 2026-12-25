import {BrowserNetworkPolicy,getPinnedResponse} from '../browser/network.js';
import {browserUpstreamFromEnv} from '../browser/upstream.js';
import {remoteFileUrl} from '../../shared/remote-file-links.js';

const MAX_BYTES=50*1024*1024;
const failure=(status:number,message:string)=>Object.assign(new Error(message),{status});
function decodeOnce(value:string):string|null{try{return decodeURIComponent(value);}catch{return null;}}
function filename(disposition:string,url:URL):string {
  const encoded=/filename\*\s*=\s*UTF-8'[^']*'([^;]+)/i.exec(disposition)?.[1]?.trim();
  const extended=encoded===undefined?null:decodeOnce(encoded);
  const plain=/filename\s*=\s*(?:"([^"]*)"|([^;]*))/i.exec(disposition);
  const plainName=plain?.[1]??plain?.[2]?.trim();
  const queryName=url.searchParams.get('filename')??undefined;
  const pathName=decodeOnce(url.pathname.split('/').at(-1)??'')??url.pathname.split('/').at(-1)??'';
  let name=extended??plainName??queryName??pathName??'download';
  name=name.split(/[\\/]/).at(-1)!.replace(/[\u0000-\u001f\u007f]/gu,'').trim().slice(0,200);
  return name&&name!=='.'&&name!=='..'?name:'download';
}

/** Explicit downloads only: no browser cookies, checked redirects and pinned DNS. */
export async function downloadRemoteFile(value:string,network?:BrowserNetworkPolicy,signal=AbortSignal.timeout(30000)):Promise<{bytes:Buffer;name:string}>{
  let url=remoteFileUrl(value);if(!url)throw failure(400,'请输入不含账号密码的 HTTP(S) 文件链接。');
  const policy=network??new BrowserNetworkPolicy([],{upstreamProxy:browserUpstreamFromEnv()});
  try{
    for(let redirects=0;redirects<=5;redirects++){
      const response=await getPinnedResponse(policy,url,{'Accept':'*/*','Accept-Encoding':'identity'},signal);
      try{
        const status=response.statusCode??502;
        if([301,302,303,307,308].includes(status)){
          if(!response.headers.location||redirects===5)throw failure(502,'文件链接重定向过多或无效。');
          const next=remoteFileUrl(new URL(response.headers.location,url).href);
          if(!next)throw failure(400,'文件链接跳转到了不支持的地址。');
          url=next;continue;
        }
        if(status===401||status===403)throw failure(status,'此链接需要网站登录或下载权限，请先在浏览器下载，再加入 M 空间。');
        if(status!==200)throw failure(502,`文件下载未完成（HTTP ${status}）。`);
        const disposition=response.headers['content-disposition']??'';
        if(/^(?:text\/html|application\/xhtml\+xml)(?:;|$)/i.test(response.headers['content-type']??'')&&!/^attachment(?:;|$)/i.test(disposition))
          throw failure(415,'此地址返回网页，可能是下载介绍或登录页面。请打开原链接取得文件下载地址。');
        if(response.headers['content-encoding']&&!/^identity$/i.test(response.headers['content-encoding']))throw failure(415,'网站未返回原始文件，请先在浏览器下载再加入。');
        if(Number(response.headers['content-length'])>MAX_BYTES)throw failure(413,'仅支持不超过 50 MB 的文件。');
        const chunks:Buffer[]=[];let size=0;
        for await(const chunk of response){size+=chunk.length;if(size>MAX_BYTES)throw failure(413,'仅支持不超过 50 MB 的文件。');chunks.push(Buffer.from(chunk));}
        if(!size)throw failure(415,'文件下载为空，请检查原链接。');
        const bytes=Buffer.concat(chunks);
        const name=filename(disposition,new URL(url));
        const pdf=/^application\/pdf(?:;|$)/i.test(response.headers['content-type']??'')&&bytes.subarray(0,1024).includes(Buffer.from('%PDF-'));
        return {bytes,name:pdf&&!/\.pdf$/i.test(name)?name+'.pdf':name};
      }finally{response.destroy();}
    }
    throw failure(502,'文件下载未完成。');
  }finally{if(!network)policy.close();}
}
