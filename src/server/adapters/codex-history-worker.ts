import {parentPort,workerData} from 'node:worker_threads';
import {CodexAdapter} from './codex.js';
const adapter=new CodexAdapter({codexHome:workerData.codexHome});
const methods=new Set<keyof CodexAdapter>(['available','changedThreads','list','read','readNotificationState','readHistoryPage','searchHistoryPage','readInteractionHistory','readReceipt','readTurnStatus','readWorkerTurn','readTurn','fileThreads','fileOutputs']);
parentPort!.on('message',async({id,method,args}:{id:number;method:keyof CodexAdapter;args:unknown[]})=>{
 try{
  if(!methods.has(method)||!Array.isArray(args))throw Error('Unsupported history read');
  const invoke=adapter[method] as (...args:unknown[])=>unknown;
  parentPort!.postMessage({id,value:await invoke.apply(adapter,args)});
 }catch(error){
  const status=[400,404].includes((error as {status?:number})?.status??0)?(error as {status:number}).status:503;
  parentPort!.postMessage({id,status,error:status===400?'历史读取参数无效。':status===404?'会话不存在。':'本地历史暂不可读取。'});
 }
});
