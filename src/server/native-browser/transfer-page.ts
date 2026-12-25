// One commit point for a takeover, a send and a return. The transports own
// their document format and authorization. Never discard a prepared target
// after a close with an unknown outcome, or undo a confirmed source close.
export async function transferPage<T>(steps:{
 prepare:()=>Promise<T>;
 validate:(target:T)=>Promise<void>|void;
 release:()=>Promise<void>;
 commit:(target:T)=>void;
 discard:(target:T|undefined)=>Promise<void>;
 uncertain:(target:T,error:unknown)=>void;
}){
 let target:T|undefined;
 try{
  target=await steps.prepare();
  await steps.validate(target);
 }catch(error){
  await steps.discard(target);
  throw error;
 }
 try{await steps.release();}
 catch(error){
  steps.uncertain(target,error);
  return {state:'uncertain' as const,target};
 }
 steps.commit(target);
 return {state:'committed' as const,target};
}
