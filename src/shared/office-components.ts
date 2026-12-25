export type OfficeEngine='office'|'kit';
export type OfficeAction='install'|'update'|'remove';
export interface OfficeComponent {
 id:OfficeEngine;
 /** Set by the host. A phone cannot infer this from its own operating system. */
 supportsPreview?:boolean;
 source:'external'|'managed'|'missing';
 version?:string;
 available?:string;
 bytes?:number;
 downloadSize?:number;
 installedSize?:number;
 progress?:{phase:string;received:number;total?:number};
 error?:string;
}
