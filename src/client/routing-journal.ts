/** The read/modify/write is one browser-wide IndexedDB transaction. localStorage
 * renderer snapshots are not a serializable admission journal, even with Web Locks. */
export interface JournalChange<T> {value:unknown;result:T}
export interface RoutingJournal {
  read(key:string):Promise<unknown>;
  transact<T>(key:string,change:(current:unknown)=>JournalChange<T>):Promise<JournalChange<T>>;
}
export class IndexedDbRoutingJournal implements RoutingJournal {
  private opening?:Promise<IDBDatabase>;
  constructor(private readonly factory?:IDBFactory, private readonly databaseName='butler-message-routing-v2'){}
  private database():Promise<IDBDatabase>{
    if(this.opening)return this.opening;
    const opening=new Promise<IDBDatabase>((resolve,reject)=>{
      let request:IDBOpenDBRequest;
      try{const factory=this.factory??globalThis.indexedDB;if(!factory)throw Error('routing-storage-unavailable');request=factory.open(this.databaseName,1);}catch(error){reject(error);return;}
      request.onupgradeneeded=()=>{request.result.createObjectStore('journals');};
      request.onerror=()=>reject(request.error??Error('routing-storage-unavailable'));
      request.onsuccess=()=>{const db=request.result;db.onversionchange=()=>{db.close();this.opening=undefined;};resolve(db);};
    });
    this.opening=opening;
    void opening.catch(()=>{if(this.opening===opening)this.opening=undefined;});
    return opening;
  }
  async read(key:string):Promise<unknown>{
    const db=await this.database();
    return new Promise((resolve,reject)=>{
      const tx=db.transaction('journals','readonly'),request=tx.objectStore('journals').get(key);
      let value:unknown;request.onsuccess=()=>{value=request.result;};
      tx.oncomplete=()=>resolve(value);
      tx.onabort=tx.onerror=()=>reject(tx.error??Error('routing-storage-read-failed'));
    });
  }
  async transact<T>(key:string,change:(current:unknown)=>JournalChange<T>):Promise<JournalChange<T>>{
    const db=await this.database();
    return new Promise((resolve,reject)=>{
      const tx=db.transaction('journals','readwrite'),store=tx.objectStore('journals'),request=store.get(key);
      let outcome:JournalChange<T>|undefined,error:unknown;
      request.onsuccess=()=>{try{outcome=change(request.result);store.put(outcome.value,key);}catch(value){error=value;tx.abort();}};
      // Admission becomes visible only after the write transaction commits.
      tx.oncomplete=()=>outcome?resolve(outcome):reject(Error('routing-storage-write-failed'));
      tx.onabort=tx.onerror=()=>reject(error??tx.error??Error('routing-storage-write-failed'));
    });
  }
}
