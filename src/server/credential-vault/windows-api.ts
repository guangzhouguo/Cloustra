import type {CredentialRecord} from '../../shared/credential-vault.js';

// A JSON response can escape slashes, quotes or Unicode in an echoed token.
// Preserve the response verbatim unless an escaped form needs redaction.
function redactBody(text:string,password:string){
 if(text.includes('\\')){
  let json:unknown;
  try{json=JSON.parse(text);}catch{return text.replaceAll(password,'[凭据已隐藏]');}
  const normalized=JSON.stringify(json),token=JSON.stringify(password).slice(1,-1);
  if(normalized.includes(token))return normalized.replaceAll(token,'[凭据已隐藏]');
 }
 return text.replaceAll(password,'[凭据已隐藏]');
}

/** Fixed read-only operations; never forward a credential across redirects. */
export async function windowsCredentialApi(record:CredentialRecord,operation:'github-issues'|'deepseek-models',request:typeof fetch=fetch){
 if(record.kind!=='api'||!record.agentEnabled||!record.password||record.password!==record.password.trim())throw Error('此凭据未允许 Agent 使用 API。');
 if(record.provider==='github'&&(!record.resource||!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(record.resource)||record.resource.split('/').some(v=>v==='.'||v==='..')))throw Error('请核对仓库地址。');
 const url=record.provider==='github'&&operation==='github-issues'
  ?`https://api.github.com/repos/${record.resource}/issues`
  :record.provider==='deepseek'&&operation==='deepseek-models'?'https://api.deepseek.com/models':null;
 if(!url)throw Error('此凭据不支持该操作。');
 const response=await request(url,{method:'GET',redirect:'error',credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(20000),headers:{Authorization:'Bearer '+record.password,'User-Agent':'Cloustra-Credential-Broker',Accept:'application/json'}});
 const limit=process.platform==='darwin'?65536:262144;
 const reader=response.body?.getReader(),chunks:Uint8Array[]=[];let size=0;
 try{
  if(reader)for(;;){const {value,done}=await reader.read();if(done)break;size+=value.length;chunks.push(value);if(size>limit)throw Error('凭据 API 响应过大。');}
  const bytes=Buffer.concat(chunks);
  try{
   const body=redactBody(bytes.toString('utf8'),record.password);
   if(Buffer.byteLength(body)>limit)throw Error('凭据 API 响应过大。');
   return {ok:response.ok,status:response.status,body};
  }finally{bytes.fill(0);}
 }finally{await reader?.cancel().catch(()=>{});for(const chunk of chunks)chunk.fill(0);}
}
