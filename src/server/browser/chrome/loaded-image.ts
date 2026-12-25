import type {CDPSession} from 'playwright-core';
import {CHROME_LIMITS} from '../../../shared/chrome-browser.js';
/** Read already received image bytes; never re-request a single-use or referer-bound URL. */
export async function readLoadedChromeImages(session:CDPSession,urls:string[]):Promise<Array<{url:string;mime:string;bytes:Uint8Array}>>{
 await session.send('Page.enable');
 const {frameTree}=await session.send('Page.getResourceTree'),result:Array<{url:string;mime:string;bytes:Uint8Array}>=[];let total=0;
 for(const url of [...new Set(urls)].slice(0,128)){
  const resource=frameTree.resources.find(r=>r.url===url),size=resource?.contentSize,mime=resource?.mimeType.split(';')[0].toLowerCase();
  if(!resource||!mime||!['image/png','image/jpeg','image/webp','image/gif'].includes(mime)||!Number.isFinite(size)||size!<1||size!>CHROME_LIMITS.resourceBytes||total+size!>CHROME_LIMITS.resourcesBytes)continue;
  try{const body=await session.send('Page.getResourceContent',{frameId:frameTree.frame.id,url});if(!body.base64Encoded||body.content.length>Math.ceil(CHROME_LIMITS.resourceBytes/3)*4)continue;const bytes=Buffer.from(body.content,'base64');if(bytes.length<1||bytes.length>CHROME_LIMITS.resourceBytes||total+bytes.length>CHROME_LIMITS.resourcesBytes)continue;total+=bytes.length;result.push({url,mime,bytes});}catch{/* Evicted or incomplete source content retains the existing fallback. */}
 }return result;
}
