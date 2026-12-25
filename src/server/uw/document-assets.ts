import {basename,join} from 'node:path';
import {z} from 'zod';
import type {RecordData} from './document-state.js';
import {historyError} from './document-history.js';
/** Resolves mapped Session sources and immutable versions without inventing a second working original. */
export class DocumentAssets {
 constructor(private options:{directory:string;historyDirectory:string;sourceKey:(record:RecordData)=>string;renderComposite:(record:RecordData,revision:number)=>Promise<string>}){}
 backgroundPath(record:RecordData,revision:number){
  const entry=record.revisions[String(revision)];if(!Number.isInteger(revision)||!entry)throw historyError(404,'此文件版本不存在。');
  if(entry.officePreviewKey){if(!/^[a-f0-9]{64}$/.test(entry.officePreviewKey))throw historyError(404,'Office 预览记录无效。');return join(this.options.directory,'.office-previews',entry.officePreviewKey,'preview.pdf');}
  if(entry.historyAsset){z.string().uuid().parse(entry.historyAsset);return join(this.options.historyDirectory,record.threadId,this.options.sourceKey(record),entry.historyAsset,'background');}
  if(entry.sessionSource){if(record.storageVersion!==2||!record.sourceFileId)throw historyError(404,'文件映射无效。');return record.sourcePath;}
  if(basename(entry.file)!==entry.file)throw historyError(404,'文件记录无效。');return join(this.options.directory,record.id,entry.file);
 }
 async background(record:RecordData,revision:number){return this.backgroundPath(record,revision);}
 async native(record:RecordData,revision:number){const entry=record.revisions[String(revision)];if(!entry?.nativeFile)return;
  if(entry.historyAsset)return join(this.options.historyDirectory,record.threadId,this.options.sourceKey(record),z.string().uuid().parse(entry.historyAsset),'native');
  if(basename(entry.nativeFile)!==entry.nativeFile)throw historyError(404,'原生文件记录无效。');return join(this.options.directory,record.id,entry.nativeFile);
 }
 async composite(record:RecordData,revision:number){return this.options.renderComposite(record,revision);}
}
