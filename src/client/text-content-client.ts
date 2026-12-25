import type {UwDocument,UwTextContent,UwTextSave} from '../shared/uw-documents';
import {MAX_TEXT_SLICE_BYTES} from '../shared/uw-documents';
export function validateTextContent(value:UwTextContent,doc:UwDocument,offset=0):UwTextContent {
 if(!value||value.threadId!==doc.threadId||value.documentId!==doc.id||value.revision!==doc.revision||value.kind!==doc.textKind||typeof value.text!=='string'||new TextEncoder().encode(value.text).length>MAX_TEXT_SLICE_BYTES)throw Error('文本与当前文件版本不匹配，请重新打开。');if((value.offset??0)!==offset||value.totalBytes!==undefined&&(!Number.isSafeInteger(value.totalBytes)||value.totalBytes<offset)||value.nextOffset!==undefined&&(!Number.isSafeInteger(value.nextOffset)||value.nextOffset<=offset||value.totalBytes===undefined||value.nextOffset>=value.totalBytes))throw Error('文本分段与当前文件不匹配。');return value;
}
export class TextContentDraft {
 private attempt:UwTextSave|null=null;
 constructor(readonly content:UwTextContent,public text=content.text){}
 get dirty(){return this.text!==this.content.text;}
 request(id:string):UwTextSave {
  if(!this.attempt||this.attempt.text!==this.text)this.attempt={requestId:id,revision:this.content.revision,text:this.text};return this.attempt;
 }
}
