import {randomUUID} from 'node:crypto';
import {fillOffer,sealWebsiteFill} from './generated/owned-browser.mjs';

const denied=()=>Error('请本人在原设备核对网站和登录授权。');
// This is a private, single-document channel. Only an ephemeral public key
// and sealed boxes cross it. Neither the workbench nor the task sees them.
function ask(ipc,wc,frame,request,check){
 const id=randomUUID();
 return new Promise((resolve,reject)=>{
  function finish(value){
   clearTimeout(timer);ipc.removeListener('website-password:task-result',receive);
   try{check();if(value===true||request.action==='prepare'&&value)return resolve(value);}catch{}
   reject(denied());
  }
  function receive(event,requestId,value){
   if(requestId===id&&event.sender===wc&&event.senderFrame===frame)finish(value);
  }
  const timer=setTimeout(()=>finish(false),3000);
  ipc.on('website-password:task-result',receive);
  try{check();frame.send('website-password:task',id,request);}catch{finish(false);}
 });
}

export async function fillTaskWebsite({ipc,tab,wc,origin,taskId,check,verifyTask,openVault,authorized,protect}){
 const scope={origin,tabId:tab.id,documentId:randomUUID(),leaseId:taskId},frame=wc.mainFrame;
 await verifyTask();check();
 const offer=fillOffer.parse(await ask(ipc,wc,frame,{...scope,action:'prepare'},check));
 const vault=await openVault();check();
 const records=await vault.list();check();
 if(!records.length)throw denied();
 const allowed=await authorized(records);check();
 if(!Array.isArray(allowed)||allowed.length!==records.length||allowed.some(value=>typeof value!=='boolean'))throw denied();
 const candidates=records.filter((_,index)=>allowed[index]);
 if(candidates.length!==1)throw denied(); // The owner chooses between multiple authorized logins.
 const [selected]=candidates;
 const login=await vault.readCurrent(selected);check();
 if(!login)throw denied();
 const sealed=await sealWebsiteFill(scope,offer,login);
 if(await authorized(selected)!==true)throw denied();
 await verifyTask();
 check();protect();
 if(await ask(ipc,wc,frame,sealed,check)!==true)throw denied();
}
