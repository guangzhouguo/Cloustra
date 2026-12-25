export type WebmailProvider = 'qq' | 'gmail';
export interface WebmailRow {
  key:string; subject:string; from:string; date:string; preview:string; unread:boolean; hasAttachments:boolean;
}
export type MailLayout=Record<string,string>;
export type WebmailPart =
  | string
  | ({layout?:MailLayout}&({kind:'image';alt:string;data?:string}
  | {kind:'link';href:string;children:WebmailPart[]}
  | {kind:'p'|'div'|'h3'|'strong'|'em'|'br'|'blockquote'|'pre'|'code'|'ul'|'ol'|'li'|'table'|'tbody'|'tr'|'th'|'td'|'span';children:WebmailPart[]}));

export interface WebmailBody {
  rich?:WebmailPart[];
  key:string; subject:string; from:string; date:string; text:string; attachments:string[];
}
