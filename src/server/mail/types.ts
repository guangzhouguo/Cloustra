import type {MailAccountSummary,MailAttachmentInfo,MailDraft,MailFolder,MailListInput,MailMessage,MailMessageSummary,MailMessagePage,MailOAuthProvider} from '../../shared/mail.js';
export interface MailSecret {password?:string;oauth?:{provider:MailOAuthProvider;accessToken:string;refreshToken:string;expiresAt:number;scope:string}}
export interface MailSecretVault {available():Promise<boolean>;get(id:string):Promise<MailSecret>;put(id:string,secret:MailSecret):Promise<void>;replace(id:string,secret:MailSecret):Promise<void>;remove(id:string):Promise<void>}
export interface StoredMailAccount extends MailAccountSummary {credentialId:string}
export interface MailConnection {account:StoredMailAccount;secret:MailSecret}
export interface MailAttachment {name:string;mimeType:string;bytes:Buffer}
export interface MailSendInput {draft:MailDraft;messageId:string;date:string;attachments:MailAttachment[];inReplyTo?:string;references?:string[]}
export interface InboxSnapshot {folders:MailFolder[];folderId:string;page:MailMessagePage}
export interface InboxSink {
 signal:AbortSignal;
 previous?:InboxSnapshot;
 save(snapshot:InboxSnapshot):MailMessageSummary[];
 body(message:MailMessage):void;
 fetching?(item:MailMessageSummary,done:Promise<void>):void;
}
export interface MailTransport {
 watchInbox?(connection:MailConnection,sink:InboxSink):Promise<void>;
 verify(connection:MailConnection):Promise<void>;
 folders(connection:MailConnection):Promise<MailFolder[]>;
 messages(connection:MailConnection,input:MailListInput):Promise<MailMessagePage>;
 message(connection:MailConnection,folderId:string,messageId:string):Promise<MailMessage>;
 attachment(connection:MailConnection,folderId:string,messageId:string,attachmentId:string):Promise<MailAttachment>;
 flags(connection:MailConnection,folderId:string,messageId:string,flags:{unread?:boolean;flagged?:boolean}):Promise<void>;
 send(connection:MailConnection,input:MailSendInput):Promise<{messageId:string}>;
 close():Promise<void>;
}
export type MailAttachmentDescriptor=MailAttachmentInfo;
