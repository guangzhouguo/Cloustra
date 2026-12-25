export const SESSION_PROTOCOL='cloustra-native-session-v1';
export const SESSION_BYTES=8*1024*1024;
export const SESSION_COOKIES=10000;
const fail=()=>Error('网站登录资料格式无效');
export function normalizedCookie(value){
 if(!value||typeof value!=='object')throw fail();
 const {name,value:text,domain,path}=value;
 if(typeof name!=='string'||typeof text!=='string'||Buffer.byteLength(name+text)>8192||typeof domain!=='string'||domain.length>253||!domain||/[\s/\\@?#]/.test(domain)||typeof path!=='string'||!path.startsWith('/')||path.length>4096||/[\r\n\0]/.test(path))throw fail();
 const host=domain.replace(/^\./,'');try{if(new URL('https://'+host+'/').hostname!==host)throw fail();}catch{throw fail();}
 if(typeof value.hostOnly!=='boolean'||value.hostOnly===domain.startsWith('.')||typeof value.httpOnly!=='boolean'||typeof value.secure!=='boolean'||!['unspecified','no_restriction','lax','strict'].includes(value.sameSite))throw fail();
 if(value.partitionKey!==undefined||value.partitioned===true)throw Error('此网站的分区登录资料暂不支持同步');
 const expirationDate=value.expirationDate;if(expirationDate!==undefined&&(!Number.isFinite(expirationDate)||expirationDate<0))throw fail();
 return {name,value:text,domain,path,hostOnly:value.hostOnly,httpOnly:value.httpOnly,secure:value.secure,sameSite:value.sameSite,session:expirationDate===undefined,...(expirationDate===undefined?{}:{expirationDate})};
}
export const cookieKey=c=>JSON.stringify([c.domain,c.path,c.name]);
export const fingerprint=c=>c===null?'null':JSON.stringify(normalizedCookie(c));
export function cookieDetails(raw,{remove=false}={}){
 const c=normalizedCookie(raw),host=c.domain.replace(/^\./,'');
 // This URL supplies Chromium's mutation context; it does not issue a request.
 // HTTPS may set a non-Secure cookie. HTTP may not update/remove one whose
 // name overlaps a Secure cookie at another scope. Keep Secure itself intact.
 return {url:`https://${host}${c.path}`,name:c.name,value:remove?'':c.value,path:c.path,...(c.hostOnly?{}:{domain:c.domain}),secure:c.secure,httpOnly:c.httpOnly,sameSite:c.sameSite,...(remove?{expirationDate:1}:c.expirationDate===undefined?{}:{expirationDate:c.expirationDate})};
}
export async function reconcileCookie(cookies,key,cookie){
 if(cookie!==null){const desired=normalizedCookie(cookie);if(cookieKey(desired)!==key)throw fail();await cookies.set(cookieDetails(desired));return;}
 // Cookie.remove(url,name) can select a same-name cookie at another scope.
 // Expire the exact existing domain/path/host-only key instead.
 const current=(await cookies.get({})).map(normalizedCookie).find(c=>cookieKey(c)===key);
 if(current)await cookies.set(cookieDetails(current,{remove:true}));
}
export function checkedSnapshot(value){
 if(!value||typeof value.epoch!=='string'||value.epoch.length>100||!Number.isSafeInteger(value.version)||value.version<0||!Array.isArray(value.entries)||value.entries.length>SESSION_COOKIES||Buffer.byteLength(JSON.stringify(value))>SESSION_BYTES)throw fail();
 const keys=new Set();for(const e of value.entries){if(!e||typeof e.key!=='string'||keys.has(e.key)||!Number.isSafeInteger(e.revision)||e.revision<0||e.revision>value.version)throw fail();keys.add(e.key);if(e.cookie!==null&&cookieKey(normalizedCookie(e.cookie))!==e.key)throw fail();}
 return value;
}
