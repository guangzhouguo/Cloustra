export const HOST_FILE_DOWNLOAD_LIMIT = 50 * 1024 * 1024;
export const HOST_TEXT_PREVIEW_LIMIT = 256 * 1024;

export function isAbsoluteHostPath(path: string): boolean {
  return path.startsWith('/') || (/^[a-z]:[\\/]/i.test(path) && !path.slice(2).includes(':'));
}

export interface HostFileEntry {name:string;path:string;directory:boolean;size:number|null;modifiedAt:string}
export interface HostFilePage {
  path:string;parent:string|null;root:string;items:HostFileEntry[];total:number;nextOffset:number|null;
  shortcuts:{name:string;path:string}[];
}
export interface HostFilePreview {
  path:string;name:string;size:number;modifiedAt:string;revision:string;
  kind:'text'|'image'|'download';text?:string;truncated?:boolean;mime?:string;
}
