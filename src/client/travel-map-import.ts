// A user-selected local backup may contain unrelated credentials. Extract only
// the one named service, and never include parser details in user-facing errors.
export async function selectedMapKey(file:File,id:'amap'|'baidu'){
  if(file.name!=='travel-services.json'||file.size>16384||!file.size)return;
  try{
    const value:unknown=JSON.parse(await file.text());
    if(!value||typeof value!=='object'||!('keys' in value)||!value.keys||typeof value.keys!=='object'||!Object.hasOwn(value.keys,id))return;
    const key=(value.keys as Record<string,unknown>)[id];
    if(typeof key==='string'&&/^[!-~]{6,512}$/u.test(key))return key;
  }catch{/* The file might be encrypted, corrupt or no longer present. */}
}
