import {browserError} from '../network.js';
interface DemandSource {state:{documentId:string};nativeDocumentId?:string;capture:{revision:number};evaluate(expression:string,options?:{beforeDispatch?:()=>void}):Promise<unknown>}
/** A semantic demand contains no phone position or gesture trace. */
export class DailyContentLoader {
 private documentId='';private demands=new Map<number,{generation:number;revision:number;at:number}>();
 constructor(private source:DemandSource){}
 async request(input:{documentId:string;nodeId:number;generation:number},guard:()=>void){
  const check=()=>{guard();if(this.source.state.documentId!==input.documentId||!this.source.nativeDocumentId)throw browserError('网页已变化，缺失内容请求已取消。',409);};check();if(this.documentId!==input.documentId){this.demands.clear();this.documentId=input.documentId;}const last=this.demands.get(input.nodeId),revision=this.source.capture.revision;
  if(last&&(input.generation<=last.generation||last.revision===revision&&Date.now()-last.at<1500))return {dispatched:false};if(this.demands.size>=128&&!this.demands.has(input.nodeId))throw browserError('页面内容请求过多。',429);this.demands.set(input.nodeId,{generation:input.generation,revision,at:Date.now()});
  const value=await this.source.evaluate(`(()=>{const c=window.__butlerChromeCollector;if(c?.documentId!==${JSON.stringify(this.source.nativeDocumentId)})throw Error('document changed');const node=c.node(${input.nodeId});if(!(node instanceof Element)||!node.isConnected)throw Error('container changed');const target=node===document.body?document.scrollingElement:node;target.scrollTo({top:target.scrollHeight,behavior:'instant'});return {height:target.scrollHeight};})()`,{beforeDispatch:check});check();return {dispatched:true,value};
 }
}
