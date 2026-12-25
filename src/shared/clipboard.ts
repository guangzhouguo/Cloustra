/** Legacy native text transfer stays separate from the explicit five-item board. */
export const CLIPBOARD_TEXT_LIMIT = 256 * 1024;
export function clipboardTextSize(text: string): number { return new TextEncoder().encode(text).byteLength; }

/** The browser submits a batch atomically. Metadata ends at the first LF,
 * followed by exactly the declared byte slices, in display order. */
export const BOARD_COUNT=5;
export const BOARD_BYTES=50*1024*1024;
export const BOARD_HEADER_LIMIT=16*1024;
export interface BoardItem {
 id:string;kind:'text'|'image'|'file';name:string;size:number;created:number;
 text?:string;thumbnail?:string;partial?:boolean;
}
export interface BoardSnapshot {scope?:string;revision:string;items?:BoardItem[]}
export function boardPayload(text:string,files:File[]){
 const parts=[...(text?[{kind:'text',name:'',size:clipboardTextSize(text)}]:[]),
  ...files.map(f=>({kind:'file',name:f.name,size:f.size}))];
 const header=JSON.stringify(parts)+'\n';
 if(parts.length===0||parts.length>BOARD_COUNT)throw Error('一次最多发送 5 条。');
 if(clipboardTextSize(header)>BOARD_HEADER_LIMIT)throw Error('文件名过长，请缩短后重试。');
 if(clipboardTextSize(text)>CLIPBOARD_TEXT_LIMIT)throw Error('文字超过 256 KiB，请分段发送。');
 return new File([header,text,...files],'clipboard.bin',{type:'application/octet-stream'});
}
