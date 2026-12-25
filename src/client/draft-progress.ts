import './draft-progress.css';
import {uiText} from './language';
import type {CSSProperties} from 'react';
import type {UploadProgress} from './upload-transport';

// A completed request body may still fail while the host commits the attachment.
export function draftProgress(name:string, progress?:UploadProgress,offline=false) {
 const phase=progress?.phase;
 const ratio=progress&&progress.total>0?progress.loaded/progress.total:NaN;
 const waiting=offline&&phase==='queued';
 const percent=waiting||phase==='recovering'?undefined:phase==='processing'?99:
  phase==='uploading'&&Number.isFinite(ratio)?Math.max(0,Math.min(99,Math.floor(100*ratio))):0;
 const label=waiting?uiText('等待连接'):phase==='recovering'?uiText('正在恢复上传…'):uiText('上传 {0}%',percent);
 return {
  label,
  style:{'--draft-fill':`${percent??0}%`} as CSSProperties,
  meter:{role:'progressbar','aria-label':uiText('{0} 上传进度',name),'aria-valuemin':0,'aria-valuemax':100,
   'aria-valuenow':percent,'aria-valuetext':label} as const,
 };
}
