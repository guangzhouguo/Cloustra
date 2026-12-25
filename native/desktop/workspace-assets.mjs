import {readFile} from 'node:fs/promises';
import {join,extname} from 'node:path';
import {pathToFileURL} from 'node:url';

const bundlePath = '_cloustra/desktop-ui/';
const packageFile = /^(?:assets\/|icons\/|manifest\.webmanifest$)/;
const extensions = {'.js':'text/javascript', '.mjs':'text/javascript', '.css':'text/css', '.html':'text/html', '.webmanifest':'application/manifest+json', '.svg':'image/svg+xml'};

export function desktopWorkspaceAssets(directory) {
  let inventory;
  return async function read(path) {
    if (path !== 'index.html' && !packageFile.test(path)) return new Response(null,{status:404});
    inventory ??= readFile(join(directory,'release-files.json'),'utf8').then(JSON.parse).catch(error=>{inventory=undefined;throw error;});
    if (!Object.hasOwn(await inventory,path)) return new Response(null,{status:404});
    const {net}=await import('electron');
    const file = await net.fetch(pathToFileURL(join(directory,path)).href);
    const headers = new Headers(file.headers);
    const mime = extensions[extname(path)];
    if (mime) headers.set('Content-Type',mime);
    headers.set('Cache-Control','no-cache');
    headers.set('X-Content-Type-Options','nosniff');
    return new Response(file.body,{status:file.status,headers});
  };
}

function installedDocument(html,entry,remoteHTML) {
  const base = entry.pathname+bundlePath;
  // Keep the selected host's immutable tool/worker scope. Only copy a validated
  // release path from its metadata; markup, scripts and styles come from disk.
  const candidate = remoteHTML.match(/<meta name="butler-client-base" content="([^"]+)">/i)?.[1];
  const prefix = entry.pathname === '/' ? '/_developer-preview/r/' : entry.pathname+'_client/';
  if (candidate?.startsWith(prefix) && /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(candidate.slice(prefix.length))) {
    html=html.replace(/<head\b[^>]*>/i,head=>head+'<meta name="butler-client-base" content="'+candidate+'">');
  }
  return html.replace(/(\b(?:src|href)\s*=\s*["'])(?:\.\/|\/)(?=(?:assets|icons)\/|manifest\.webmanifest)/g,'$1'+base);
}

/** Keep Chromium's real first-party network path, including cookies, original
 * Origin headers, uploads, tool frames, service workers, downloads and sockets. */
export async function installDesktopWorkspaceAssets(contents,targetURL,read,relayOrigin) {
  const entry = new URL(targetURL);
  const assets = entry.pathname+bundlePath;
  const social = entry.pathname === '/social/';
  const debug = contents.debugger;
  debug.attach('1.3');
  const paused = async (_event,method,{requestId,request,responseStatusCode,responseHeaders=[]}) => {
    if (method !== 'Fetch.requestPaused') return;
    try {
      const url = new URL(request.url);
      // The installed startup module selects the meeting UI from the original
      // location. Both lobby and room use the same /social/ asset root.
      const conference = social && /^\/social\/conferences(?:\/[0-9]{9})?\/?$/.test(url.pathname);
      const document = url.origin === entry.origin && (url.pathname === entry.pathname || conference);
      const bundled = url.origin === entry.origin && url.pathname.startsWith(assets);
      const contentType=responseHeaders.find(h=>h.name.toLowerCase()==='content-type')?.value;
      const htmlResponse=responseStatusCode===200 && contentType?.split(';')[0].trim().toLowerCase()==='text/html';
      // Preserve login challenges, forbidden/expired sessions, offline errors and redirects.
      if ((!document && !bundled) || !['GET','HEAD'].includes(request.method) || (document && !htmlResponse)) {
        await debug.sendCommand('Fetch.continueRequest',{requestId});
        return;
      }
      const file = await read(document?'index.html':url.pathname.slice(assets.length));
      const headers = new Headers(file.headers);
      let body;
      if (document) {
        let source='';
        if (!conference && request.method==='GET') {
          const remote=await debug.sendCommand('Fetch.getResponseBody',{requestId});
          source=remote.base64Encoded?Buffer.from(remote.body,'base64').toString('utf8'):remote.body;
        }
        body=Buffer.from(installedDocument(await file.text(),entry,source));
        const policy=responseHeaders.find(h=>h.name.toLowerCase()==='content-security-policy')?.value;
        const frame=relayOrigin?" frame-src 'self' "+relayOrigin+";":'';
        headers.set('Content-Security-Policy',policy??("default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self' "+entry.origin.replace(/^http/,'ws')+";"+frame+" object-src 'none'; frame-ancestors 'none'; base-uri 'none'"));
        headers.set('Referrer-Policy','no-referrer');
        headers.set('X-Frame-Options','DENY');
      } else {
        body=Buffer.from(await file.arrayBuffer());
      }
      headers.delete('content-length');
      const outgoing=Array.from(headers,([name,value])=>({name,value}));
      if(document)outgoing.push(...responseHeaders.filter(h=>h.name.toLowerCase()==='set-cookie'));
      await debug.sendCommand('Fetch.fulfillRequest',{requestId,responseCode:file.status,responseHeaders:outgoing,body:request.method==='HEAD'?'':body.toString('base64')});
    } catch {
      if (!contents.isDestroyed()) await debug.sendCommand('Fetch.failRequest',{requestId,errorReason:'Failed'}).catch(()=>{});
    }
  };
  debug.on('message',paused);
  contents.once('destroyed',()=>debug.removeListener('message',paused));
  const patterns = [entry.href,entry.href+'\\?*'].map(urlPattern=>({urlPattern,resourceType:'Document',requestStage:'Response'}));
  if (social) patterns.push({urlPattern:entry.href+'conferences*',resourceType:'Document',requestStage:'Response'});
  patterns.push({urlPattern:entry.href+bundlePath+'*',requestStage:'Request'});
  await debug.sendCommand('Fetch.enable',{patterns});
}
