import {z} from 'zod';

export const computerOriginSchema=z.string().max(300).refine(value=>{
 try{const url=new URL(value);return url.protocol==='https:'&&url.origin===value&&!url.username&&!url.password;}catch{return false;}
});
export const computerTokenSchema=z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const connectionSchema=z.object({version:z.literal(1),origin:computerOriginSchema,token:computerTokenSchema}).strict();
const invalidCode=()=>Object.assign(Error('连接密码无效，请粘贴开发版生成的完整连接密码。'),{status:400});

/** A transport envelope for an existing single-use invitation, not a signature. */
export function encodeComputerConnection(value:{origin:string;token:string}):string {
 const payload=connectionSchema.parse({version:1,origin:value.origin,token:value.token});
 return 'MB1.'+btoa(JSON.stringify(payload)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
}
export function decodeComputerConnection(value:string):{origin:string;token:string} {
 try{
  const code=z.string().trim().max(1024).regex(/^MB1\.[A-Za-z0-9_-]+$/).parse(value);
  const decoded=atob(code.slice(4).replace(/-/g,'+').replace(/_/g,'/'));
  const {origin,token}=connectionSchema.parse(JSON.parse(decoded));
  return {origin,token};
 }catch{throw invalidCode();}
}

export const deviceNameInput=z.object({
 name:z.string().regex(/^[^\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]*$/,'设备名称请使用单行文字。').trim().min(1,'请输入设备名称。').max(80,'设备名称最多 80 个字符。').nullable(),
}).strict();

export interface ComputerSetup {
 displayName?:string|null;
 configured:boolean;channel:'stable'|'development'|'unknown';canManage:boolean;
 owner?:boolean;managementMessage?:string;restartRequired?:boolean;
 name:string;platform:string;hostId?:string;url?:string;mobileUrl?:string;origin?:string;
 enrollmentPending?:boolean;enrollmentMessage?:string;
}
