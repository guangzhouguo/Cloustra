import {z} from 'zod';

const uuid=z.string().uuid();
const tag=z.string().regex(/^[a-f0-9]{64}$/);
const base64=(length:number)=>z.string().min(4).max(length).regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/);
export const passwordBox=z.object({iv:base64(16).length(16),data:base64(6144)}).strict();
// Only sealed model-management requests carry both a URL and a key.
export const modelCommandBox=/* @__PURE__ */ passwordBox.extend({data:/* @__PURE__ */ base64(16384)});
export type PasswordBox=z.infer<typeof passwordBox>;
export const passwordBinding=z.object({accountId:uuid,brainId:uuid}).strict();
export type PasswordBinding=z.infer<typeof passwordBinding>;
const salt=base64(24).length(24).regex(/==$/);
const generation=base64(16).length(16).optional();
export const passwordWrap=z.object({
  salt,box:passwordBox.extend({data:base64(108).length(108).regex(/[^=]=$/)}),
}).strict();
export const webPasswordOperation=z.discriminatedUnion('action',[
  z.object({action:z.literal('status')}).strict(),
  z.object({action:z.literal('initialize'),check:passwordBox}).strict(),
  z.object({action:z.literal('change-password'),previous:passwordBox,salt,
    check:passwordBox.extend({data:base64(44).length(44).regex(/[^=]=$/)}),wrapped:passwordWrap,
    recovery:z.object({site:tag,id:tag,revision:uuid.nullable()}).strict(),
  }).strict(),
  z.object({action:z.literal('list'),site:tag,generation}).strict(),
  z.object({action:z.literal('put'),site:tag,id:tag,revision:uuid.nullable(),next:uuid,box:passwordBox,generation}).strict(),
  z.object({action:z.literal('remove'),site:tag,id:tag,revision:uuid,generation}).strict(),
]);
export type WebPasswordOperation=z.infer<typeof webPasswordOperation>;
export const webPasswordCall=z.object({binding:passwordBinding,operation:webPasswordOperation}).strict();
export interface WebPasswordStatus {salt:string;check:PasswordBox|null;wrapped?:z.infer<typeof passwordWrap>}
export interface WebPasswordRecord {id:string;revision:string;box:PasswordBox}
export function websiteOrigin(value:string):string|null{
  try{
    const url=new URL(value);
    return url.protocol==='https:'&&!url.username&&!url.password?url.origin:null;
  }catch{return null;}
}
