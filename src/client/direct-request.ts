import {directOperationSchema,type DirectOperation} from '../shared/direct-protocol';

/** Exact browser routes only. This never forwards arbitrary HTTP authority. */
export function mapDirectOperation(path:string,method:string,body?:unknown):DirectOperation|null {
  if(!path.startsWith('/')||path.includes('#')||path.includes('\\'))return null;
  const [pathname,search='']=path.split('?');if(path.split('?').length>2)return null;
  const params=new URLSearchParams(search),query:Record<string,string>={};
  for(const [key,value] of params){if(Object.hasOwn(query,key))return null;query[key]=value;}
  let operation:unknown;
  if(method==='GET'){
    if(pathname==='/api/bootstrap'&&!params.size)operation={type:'bootstrap'};
    if(pathname==='/api/apps/codex/bridge'&&!params.size)operation={type:'bridge'};
    if(pathname==='/api/apps/codex/sessions')operation={type:'sessions',query};
    if(pathname==='/api/apps/codex/sidebar')operation={type:'sidebar',query};
    const match=pathname.match(/^\/api\/apps\/codex\/sessions\/([a-f0-9-]{36})(?:\/(history|sync|deliveries))?$/i);
    if(match)operation={type:match[2]??'session',sessionId:match[1],query};
  }else if(method==='POST'&&!params.size){
    const match=pathname.match(/^\/api\/apps\/codex\/sessions\/([a-f0-9-]{36})\/messages$/i);
    if(match)operation={type:'send',sessionId:match[1],request:body};
  }
  // Validate, but retain the wire input: deliveries CSV must be parsed only once by the host.
  return directOperationSchema.safeParse(operation).success?operation as DirectOperation:null;
}
