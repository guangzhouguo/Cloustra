import type {BrowserJob,BrowserMessage} from '../../shared/browser.js';
const bytes=(value:unknown)=>Buffer.byteLength(JSON.stringify(value));
const fail=()=>Object.assign(Error('网页会话分页位置不存在。'),{status:404});
/** Only the already-public job record is exported, never BrowserRecord.files,
 * engine observations, profiles, storage receipts or model context. */
export function browserPublicRecord(job:BrowserJob):BrowserJob {
 const {id,requestId,request,model,status,step,progress,view,sources,searches,verification,artifacts,error,createdAt,updatedAt,lastInteractedAt,currentTurnId,messages,activity,plan}=job;
 return {id,requestId,request,model,status,step,progress,view,sources,searches,verification,artifacts,error,createdAt,updatedAt,lastInteractedAt,currentTurnId,messages,activity,plan};
}
/** Display-only projection. Cursor names an immutable message in this job. */
export function browserDisplay(raw:BrowserJob,query:{before?:string;requestId?:string}={}):BrowserJob {
 const job=browserPublicRecord(raw),source=job.messages??[],boundary=query.before?source.findIndex(row=>row.id===query.before):source.length;
 if(boundary<0)throw fail();
 const result={...job,messages:undefined};let limited=false;
 if(bytes(result)>1024*1024){
  result.view=job.view?{title:job.view.title.slice(0,1000),summary:job.view.summary.slice(0,12000),cards:[]}:null;
  result.sources=[];result.artifacts=[];result.searches=undefined;result.activity=undefined;result.plan=undefined;limited=true;
 }
 const items:BrowserMessage[]=[];let total=0;
 for(let index=boundary-1;index>=0&&items.length<200;index--){
  let item={...source[index],sequence:index+1};
  if(bytes(item)>1024*1024){const {id,turnId,role,createdAt}=item;item={id,turnId,role,createdAt,sequence:index+1,text:item.text.slice(0,32768).replace(/[\uD800-\uDBFF]$/u,''),displayLimited:true};limited=true;}
  const size=bytes(item);if(total+size>2*1024*1024)break;items.push(item);total+=size;
 }
 const messages=items.reverse(),hasMore=boundary>items.length;
 const receipt=query.requestId?source.find(row=>row.id===query.requestId&&row.role==='user'):undefined;
 return {...result,...(job.messages?{messages,messagePage:{before:hasMore?messages[0].id:null,hasMore}}:{}),...(receipt?{messageReceipt:{id:receipt.id,text:receipt.text}}:{}),...(limited?{displayLimited:true}:{}),recordUrl:`/api/browser/jobs/${job.id}/record`};
}
