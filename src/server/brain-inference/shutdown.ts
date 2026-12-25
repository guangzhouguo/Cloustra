export async function closeInferenceBodies(device:{close:()=>Promise<void>},bodies:Array<()=>unknown|Promise<unknown>>){
 // Start all body shutdowns, but retain the authorization/receipt service until
 // every driver has settled. A failed body leaves a durable unknown lease.
 const outcomes=await Promise.allSettled(bodies.map(close=>Promise.resolve().then(close)));
 await device.close();
 const errors=outcomes.flatMap(result=>result.status==='rejected'?[result.reason]:[]);
 if(errors.length)throw new AggregateError(errors,'部分原任务仍需核对，未释放未知调用。');
}
