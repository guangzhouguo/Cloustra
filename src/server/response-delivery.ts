import compression from 'compression';
import type { Request, Response, RequestHandler } from 'express';
import type { ServerResponse } from 'node:http';
import { basename, dirname } from 'node:path';
import { constants } from 'node:zlib';

function compressibleResponse(req:Request,res:Response):boolean {
  if(req.method!=='GET'||req.headers.range||res.statusCode<200||res.statusCode>=300)return false;
  // Filters run when headers are sent, while an Express router may have
  // temporarily stripped its mount prefix from req.path.
  const path=req.originalUrl.split('?',1)[0];
  const type=String(res.getHeader('Content-Type')??'').split(';',1)[0].trim().toLowerCase();
  const staticPath=path.replace(/^\/_developer-preview\/r\/[A-Za-z0-9][A-Za-z0-9._-]{0,95}(?=\/)/,'');
  const asset=(/^\/assets\/[^/]+\.(?:js|css|ttf|otf)$/.test(staticPath)&&
    ['text/javascript','application/javascript','text/css','font/ttf','font/otf','application/font-sfnt','application/x-font-ttf','application/x-font-opentype'].includes(type))||
    (/^\/tools\/photocraft\/0\.7\.0\/photocraft-web-[a-f0-9]+(?:_bg\.wasm|\.js)$/.test(path)&&['application/wasm','text/javascript','application/javascript'].includes(type));
  // Opt in only read-only conversation payloads. Bootstrap, access, settings,
  // upload receipts and other token-bearing responses stay out of compression.
  const session=type==='application/json'&&(
    /^\/api\/apps\/(?:codex|zcode)\/sessions(?:\/[^/]+(?:\/(?:sync|interactions|queue|deliveries))?)?$/.test(path)||
    /^\/api\/uw\/codex\/sessions\/[^/]+(?:\/artifacts)?$/.test(path)||
    /^\/api\/sessions(?:\/[^/]+)?$/.test(path)||path==='/api/apps/codex/sidebar');
  return (asset||session)&&compression.filter(req,res);
}

/** Established middleware owns encoding negotiation, Vary, streaming and
 * disconnect cleanup. Moderate levels bound CPU work on large mobile reads. */
export function createResponseCompression():RequestHandler {
  return compression({threshold:1024,level:4,brotli:{params:{[constants.BROTLI_PARAM_QUALITY]:4}},filter:compressibleResponse});
}

/** Pass to express.static({setHeaders}), and call for the SPA index fallback.
 * Vite's content hash changes with each build; HTML must revalidate instead. */
export function setClientCacheHeaders(res:ServerResponse,path:string):void {
  const asset=basename(dirname(path))==='assets',name=basename(path);
  const paint=/\/tools\/photocraft\/0\.7\.0\/photocraft-web-[a-f0-9]+(?:_bg\.wasm|\.js)$/.test(path);
  const hashed=paint||asset&&/[-.][A-Za-z0-9_-]{8}\.[A-Za-z0-9]+$/.test(name);
  res.setHeader('Cache-Control',hashed?'public, max-age=31536000, immutable':'no-cache');
  if(hashed)res.setHeader('ETag',`W/"asset-${Buffer.from(name).toString('base64url')}"`);
  if(paint||asset&&/\.(?:js|css|ttf|otf)$/.test(name)){
    // Static 304/HEAD responses must retain the same cache variation as their
    // compressed 200 response, even without a body or Content-Type header.
    const vary=String(res.getHeader('Vary')??'').split(',').map(value=>value.trim()).filter(Boolean);
    if(!vary.some(value=>value==='*'||value.toLowerCase()==='accept-encoding'))res.setHeader('Vary',[...vary,'Accept-Encoding'].join(', '));
  }
}
