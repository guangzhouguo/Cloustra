const rejected=(code:string)=>Object.assign(Error('Feedback receipt is no longer valid'),{code});
/** Tiny completed results plus a monotonic source/lease fence. Evicting a
 * result cannot make an earlier native write executable again. */
export class SourceFeedbackJournal {
 private leaseId?:string;private seq=0;private entries=new Map<string,{digest:string;value:Promise<unknown>}>();
 constructor(private limit=512){}
 prime(leaseId:unknown,seq:unknown){if(typeof leaseId==='string'&&Number.isSafeInteger(seq)&&Number(seq)>=0){if(this.leaseId===undefined||this.leaseId===leaseId){this.leaseId=leaseId;this.seq=Math.max(this.seq,Number(seq));}}}
 run<T>(input:{requestId:string;digest:string;leaseId:string;seq:number},work:()=>Promise<T>):Promise<T>{const old=this.entries.get(input.requestId);if(old)return old.digest===input.digest?old.value as Promise<T>:Promise.reject(rejected('REQUEST_REUSED'));if(this.leaseId===input.leaseId&&input.seq<=this.seq)return Promise.reject(rejected('REQUEST_EXPIRED'));this.leaseId=input.leaseId;this.seq=input.seq;const value=Promise.resolve().then(work);this.entries.set(input.requestId,{digest:input.digest,value});while(this.entries.size>this.limit)this.entries.delete(this.entries.keys().next().value!);return value;}
}
