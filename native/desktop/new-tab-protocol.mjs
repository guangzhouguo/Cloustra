import {protocol} from 'electron';
import {readFile} from 'node:fs/promises';
const base=new URL('./new-tab/',import.meta.url),sessions=new WeakSet();
protocol.registerSchemesAsPrivileged([{scheme:'cloustra',privileges:{standard:true,secure:true}}]);
let language='zh-CN';
export function setNewTabLanguage(value){language=value==='en'?'en':'zh-CN';}
const files=new Map([['/shell-language.js',['../shell-language.js','text/javascript; charset=utf-8']],['/', ['index.html','text/html; charset=utf-8']],['/appearance.css',['../appearance.css','text/css; charset=utf-8']],['/home.css',['home.css','text/css; charset=utf-8']],['/home.js',['home.js','text/javascript; charset=utf-8']],['/search-label.svg',['search-label.svg','image/svg+xml']]]);
export function installNewTabProtocol(session){
 if(sessions.has(session))return;sessions.add(session);
 session.protocol.handle('cloustra',async request=>{
  const url=new URL(request.url),file=files.get(url.pathname);
  if(request.method!=='GET'||url.hostname!=='newtab'||url.port||url.username||url.password||url.search||!file)return new Response(null,{status:404});
  try{
   const body=await readFile(new URL(file[0],base));
   const content=url.pathname==='/'?body.toString().replace('lang="zh-CN"', 'lang="'+language+'"'):body;
   return new Response(content,{headers:{'Content-Type':file[1],'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'none'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",'X-Content-Type-Options':'nosniff','Cache-Control':'no-store'}});}catch{return new Response(null,{status:404});}
 });
}
