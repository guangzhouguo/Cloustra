export class MeetingRequestError extends Error {constructor(message:string,readonly status:number,readonly code?:string){super(message);}}
export async function meetingRequest<T>(path:string,{body,csrf,signal}:{body?:unknown;csrf?:string;signal?:AbortSignal}={}):Promise<T>{
 const response=await fetch('/api/account/meetings'+path,{method:body===undefined?'GET':'POST',credentials:'same-origin',cache:'no-store',redirect:'error',signal:signal??AbortSignal.timeout(15000),headers:body===undefined?{}:{'Content-Type':'application/json','X-Cloustra-Account-CSRF':csrf??''},...(body===undefined?{}:{body:JSON.stringify(body)})});const value=await response.json().catch(()=>null);
 if(!response.ok)throw new MeetingRequestError(value?.error??(response.status===404?'此服务器尚未启用会议。':'暂时无法连接会议服务。'),response.status,value?.code);return value;
}

export function screenControl(base:string,leaseId:string,csrf:string){
 return async(shareId:string,enabled:boolean)=>{
  const result=await meetingRequest<{enabled:boolean}>(base+'/screen',{csrf,body:{leaseId,shareId,enabled}});
  if(result?.enabled!==enabled)throw Error('未能确认屏幕共享权限。');
 };
}
