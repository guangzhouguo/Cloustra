// A stalled connection must not consume the entire account request timeout.
// Only a pending read can start one more identical request. The first reply,
// including a denial, settles the operation. Never follow an error with a retry.
export async function readWebsiteGateway(operation,request,live,sessionSignal){
 if(!['status','list'].includes(operation.action))throw Error('此通道只用于读取网页账号。');
 const running=[];
 const run=async()=>{
  const stop=new AbortController();
  running.push(stop);
  const signal=sessionSignal?AbortSignal.any([sessionSignal,stop.signal]):stop.signal;
  signal.throwIfAborted();
  if(!live())throw Error('网页账号查找已结束。');
  return {stop,value:await request(signal)};
 };
 let timer,winner;
 try{
  const primary=run();
  const second=new Promise(resolve=>{timer=setTimeout(()=>resolve(run()),850);});
  winner=await Promise.race([primary,second]);
  return winner.value;
 }finally{
  clearTimeout(timer);
  // A successful HTTP response may still have an unread response body.
  for(const stop of running)if(stop!==winner?.stop)stop.abort();
 }
}
