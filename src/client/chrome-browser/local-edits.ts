/** Self-contained so the same rules can run inside the opaque surface frame. */
export function createLocalEdits(){
 const pending=new Map<number,{leaseId:string|null;seq:number}>();
 return {draft:(id:number)=>pending.set(id,{leaseId:null,seq:Infinity}),mark:(id:number,leaseId:string,seq:number)=>pending.set(id,{leaseId,seq}),protect:(id:number,leaseId:string|null,seq:number)=>{const p=pending.get(id);return !!p&&(p.leaseId!==leaseId||p.seq>seq);},clear:()=>pending.clear()};
}
