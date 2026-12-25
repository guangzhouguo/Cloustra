import type {Page} from 'playwright-core';

// Test the platform separately from the product. A failed app request, a timeout
// or any other IndexedDB error must never be mistaken for a platform limitation.
export async function supportsInboxKeys(page:Page){
 return page.evaluate(async()=>{
  const name='inbox-storage-probe-'+crypto.randomUUID();
  const result=<T>(request:IDBRequest<T>)=>new Promise<T>((resolve,reject)=>{
   request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);
  });
  const key=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['wrapKey','unwrapKey']);
  const request=indexedDB.open(name,1);
  request.onupgradeneeded=()=>request.result.createObjectStore('test');
  const db=await result(request);
  try{
   const store=db.transaction('test','readwrite').objectStore('test');
   try{await result(store.add(key,1));}
   catch(e){if(e instanceof DOMException&&e.name==='DataCloneError')return false;throw e;}
   const restored=await result(db.transaction('test').objectStore('test').get(1));
   if(!(restored instanceof CryptoKey)||restored.extractable)throw Error('Invalid restored CryptoKey');
   return true;
  }finally{db.close();indexedDB.deleteDatabase(name);}
 });
}
