import {z} from 'zod';
import type {MailAccountInput,MailAccountSettings,MailProviderPreset,MailServer} from '../../shared/mail.js';
import {mailError} from './transport-utils.js';
const tls=(host:string):MailServer=>({host,port:993,security:'tls'}),smtp=(host:string,port=465):MailServer=>({host,port,security:port===465?'tls':'starttls'});
export const MAIL_PROVIDERS:MailProviderPreset[]=[
 {id:'gmail',name:'Gmail',imap:tls('imap.gmail.com'),smtp:smtp('smtp.gmail.com'),webmail:'https://mail.google.com/',help:'使用 Google OAuth，或已启用的应用专用密码。',oauth:'google'},
 {id:'qq',name:'QQ 邮箱',imap:tls('imap.qq.com'),smtp:smtp('smtp.qq.com'),webmail:'https://mail.qq.com/',help:'在 QQ 邮箱设置中开启 IMAP/SMTP，使用客户端授权码。'},
 {id:'exmail',name:'企业微信 / 腾讯企业邮',imap:tls('imap.exmail.qq.com'),smtp:smtp('smtp.exmail.qq.com'),webmail:'https://exmail.qq.com/',help:'使用完整邮箱地址及管理员允许的客户端授权码。'},
 {id:'outlook',name:'Outlook / Microsoft 365',imap:tls('outlook.office365.com'),smtp:smtp('smtp.office365.com',587),webmail:'https://outlook.office.com/',help:'建议 Microsoft OAuth；组织可能需要管理员批准。',oauth:'microsoft'},
 {id:'custom',name:'学校 / 其他邮箱',imap:tls(''),smtp:smtp('',587),webmail:'',help:'填写学校或服务商提供的 IMAP/SMTP 地址，要求 TLS 或 STARTTLS。'},
];
const server=z.object({host:z.string().trim().min(1).max(253).regex(/^[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?$/),port:z.number().int().min(1).max(65535),security:z.enum(['tls','starttls'])}).strict();
const schema=z.object({provider:z.enum(['gmail','qq','exmail','outlook','custom']),address:z.string().trim().email().max(254),label:z.string().trim().max(100).regex(/^[^\r\n\0]*$/).optional(),username:z.string().trim().min(1).max(320).regex(/^[^\r\n\0]+$/).optional(),imap:server.optional(),smtp:server.optional(),agentEnabled:z.boolean().optional()}).strict();
export function mailAccountSettings(input:MailAccountInput):MailAccountSettings{
 const parsed=schema.safeParse(input);if(!parsed.success)throw mailError('INVALID_INPUT');const v=parsed.data,p=MAIL_PROVIDERS.find(p=>p.id===v.provider)!;
 if(v.provider==='custom'&&(!v.imap||!v.smtp))throw mailError('INVALID_INPUT');
 return {...v,address:v.address,label:v.label||v.address,username:v.username||v.address,imap:{...(v.imap??p.imap)},smtp:{...(v.smtp??p.smtp)},agentEnabled:v.agentEnabled??false};
}
