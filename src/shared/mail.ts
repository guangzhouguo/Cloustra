export type MailProvider='gmail'|'qq'|'exmail'|'outlook'|'custom';
export type MailOAuthProvider='google'|'microsoft';
export interface MailServer {host:string;port:number;security:'tls'|'starttls'}
export interface MailAccountInput {provider:MailProvider;address:string;label?:string;username?:string;imap?:MailServer;smtp?:MailServer;agentEnabled?:boolean}
export interface MailAccountSettings {provider:MailProvider;address:string;label:string;username:string;imap:MailServer;smtp:MailServer;agentEnabled:boolean}
export interface MailAccountSummary extends MailAccountSettings {
 sync?:{state:'starting'|'ready'|'retrying';retryAt?:string};
 inboxSummary?:{folderId?:string;indexRevision?:string;unread:number;recent?:number;syncedAt:string;bodyCount?:number;bodyTotal?:number};
 id:string;authMethod:'password'|'oauth2';revision:number;createdAt:string;updatedAt:string;status:'ready'|'needs-login';lastError?:string}
export interface MailProviderPreset {id:MailProvider;name:string;imap:MailServer;smtp:MailServer;webmail:string;help:string;oauth?:MailOAuthProvider}
export interface MailCapabilities {canSetupGoogle?:boolean;available:boolean;canConfigure:boolean;providers:MailProviderPreset[];oauth:{google:boolean;microsoft:boolean};note:string}
export interface MailAddress {address:string;name?:string}
export interface MailFolder {id:string;name:string;path:string;role:'inbox'|'sent'|'drafts'|'trash'|'archive'|'junk'|'other';total?:number;unread?:number}
export interface MailMessageSummary {id:string;folderId:string;subject:string;from:MailAddress[];to:MailAddress[];date:string|null;unread:boolean;flagged:boolean;hasAttachments:boolean;size:number;preview?:string}
export interface MailAttachmentInfo {id:string;name:string;mimeType:string;size:number;inline?:boolean}
export interface MailMessage extends MailMessageSummary {text:string;html?:string;attachments:MailAttachmentInfo[];headerMessageId?:string;references?:string[];truncated?:boolean}
export interface MailListInput {folderId:string;query?:string;cursor?:string;limit?:number}
export interface MailMessagePage {hostStored?:boolean;items:MailMessageSummary[];cursor:string|null;source:'server'|'cache';syncedAt:string}
export interface MailReply {folderId:string;messageId:string}
export interface MailDraftInput {id?:string;revision?:number;accountId:string;to:string;cc?:string;bcc?:string;subject:string;text:string;attachmentIds?:string[];reply?:MailReply}
export interface MailDraft {id:string;revision:number;accountId:string;to:string;cc:string;bcc:string;subject:string;text:string;attachmentIds:string[];reply?:MailReply;updatedAt:string}
export interface MailSendReceipt {requestId:string;draftId:string;accountId:string;status:'sending'|'sent'|'uncertain'|'failed';messageId:string;createdAt:string;updatedAt:string;error?:string}
export interface MailSendPreview {draft:MailDraft;account:MailAccountSummary;confirmationHash:string;attachments:Array<{id:string;name:string;size:number}>}
export interface MailOAuthFlow {flowId:string;authorizationUrl:string;expiresAt:string}
export interface MailOAuthStatus {status:'pending'|'connected'|'failed';account?:MailAccountSummary;error?:string}

// Google displays the 16 characters in groups. Other providers' passwords are opaque.
export function normalizeGmailAppPassword(input:string):string|null{
 const value=input.replace(/\s/g,'');
 return value.length===16?value:null;
}
