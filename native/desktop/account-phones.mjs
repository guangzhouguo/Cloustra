const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

/** Only a registered phone's conversation inside its own signed-in computer tab identifies the handset. */
export function accountPhoneForTab(tab,accounts,phones){
 const account=accounts.data?.account,context=tab?.context,target=context?.target;
 if(!account||account.activation==='pending'||!tab?.gateway||context?.mode!=='connected'||context.outdated||target?.accountId!==account.id)return;
 const prefix=target.url+'api/phone-devices/';
 const address=tab.loadFailed&&tab.phoneURL?tab.phoneURL:tab.url;
 if(!address?.startsWith(prefix))return;
 const path=address.slice(prefix.length).split(/[?#]/,1)[0];
 const [id,page,...rest]=path.split('/');
 if(page!=='conversation'||rest.length||!uuid.test(id))return;
 return phones.find(phone=>phone.owner===account.id&&phone.phoneId===id&&target.id===accounts.origin+'/computers/'+phone.hostId+'/');
}

const label=value=>typeof value==='string'&&value.length>0&&value.length<=80;
const registered=(accounts,host)=>uuid.test(host.id)&&host.url===accounts.origin+'/computers/'+host.id+'/';
const accountHeaders=(accounts,owner)=>({Origin:accounts.origin,Cookie:'__Host-cloustra-account='+accounts.credential(owner).token,'X-Cloustra-Account':'1'});

/** Each host owns its display name and its enrolled phones. Grants stay in the main process. */
export async function loadAccountDirectory(accounts,previous=[]){
 const account=accounts.data?.account,generation=accounts.generation;
 if(!account||account.activation==='pending')return [];
 const owner=account.id,hosts=accounts.data.hosts.filter(host=>registered(accounts,host)),result=[];
 const headers=accountHeaders(accounts,owner);
 async function load(host){
  const old=previous.find(row=>row.owner===owner&&row.hostId===host.id);
  const offline=()=>old&&result.push({...old,csrfToken:undefined,phones:old.phones.map(p=>({...p,online:false}))});
  if(!host.online){offline();return;}
  try{
   const response=await accounts.fetch(host.url+'api/phone-devices',{redirect:'error',cache:'no-store',signal:AbortSignal.timeout(4500),headers});
   if([401,403,404].includes(response.status))return;
   if(!response.ok){offline();return;}
   const data=await response.json();if(!Array.isArray(data.phones)||data.phones.length>64)return;
   const phones=data.phones.flatMap(p=>uuid.test(p?.id)&&label(p.name)?[{
    id:'phone:'+host.id+'/'+p.id,phoneId:p.id,hostId:host.id,owner,kind:'phone',name:p.name,
    online:p.online===true,paused:p.paused===true,available:true,
   }]:[]).sort((a,b)=>a.name.localeCompare(b.name)||a.id.localeCompare(b.id));
   const supported=(data.hostDisplayName===null||label(data.hostDisplayName))&&typeof data.csrfToken==='string';
   result.push({hostId:host.id,owner,alias:label(data.hostDisplayName)?data.hostDisplayName:null,csrfToken:supported?data.csrfToken:undefined,phones});
  }catch{offline();}
 }
 for(let i=0;i<hosts.length;i+=8)await Promise.all(hosts.slice(i,i+8).map(load));
 return accounts.data?.account.id===owner&&accounts.generation===generation?result:[];
}

export async function renameAccountDevice(accounts,directory,device,name){
 const owner=accounts.data?.account.id,generation=accounts.generation;
 const host=accounts.data?.hosts.find(h=>h.id===device?.hostId&&registered(accounts,h));
 const row=directory.find(h=>h.owner===owner&&h.hostId===host?.id);
 if(!host||!row?.csrfToken)throw Error('请连接支持设备命名的主机后重试。');
 const phone=device.kind==='phone';
 if(phone&&!row.phones.some(p=>p.id===device.id&&p.phoneId===device.phoneId))throw Error('请刷新手机列表。');
 const route=phone?'api/phone-devices/'+device.phoneId+'/name':'api/device-name';
 const response=await accounts.fetch(host.url+route,{method:'POST',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(10000),
  headers:{...accountHeaders(accounts,owner),'X-Butler-Token':row.csrfToken,'Content-Type':'application/json'},body:JSON.stringify({name})});
 const data=await response.json().catch(()=>({}));
 if(!response.ok)throw Error(typeof data.error==='string'?data.error:'保存设备名称失败，请刷新后重试。');
 if(accounts.generation!==generation||accounts.data?.account.id!==owner)throw Error('账号已切换。');
 if(phone?data.id!==device.phoneId||!label(data.name)||name!==null&&data.name!==name:data.name!==name)throw Error('未能确认设备名称，请刷新后重试。');
 return data.name;
}
