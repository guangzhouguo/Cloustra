import {uiText,interfaceLanguage} from './language';
import './document-draft-status.css';
import {downloadLocalDraft,type LocalDraft} from './local-document-drafts';
export function DocumentDraftStatus({recovery,revision,status,error,onRestore,onDismiss}:{recovery:LocalDraft|null;revision:number;status:string;error:string;onRestore:()=>void;onDismiss:()=>void}){
 return <div className="document-draft-status">
  {recovery&&<div role="status">{uiText('发现未保存的本机草稿 · ')}{new Date(recovery.updatedAt).toLocaleString(interfaceLanguage())}{recovery.document.revision!==revision?<><p>{uiText('文件已有新版本。为保留两边内容，请下载恢复草稿后核对。')}</p><button type="button" onClick={()=>downloadLocalDraft(recovery)}>{recovery.payload.kind==='office'?uiText('下载单元格或段落恢复数据'):uiText('下载恢复草稿')}</button></>:<button type="button" onClick={onRestore}>{uiText('恢复草稿')}</button>}<button type="button" onClick={onDismiss}>{uiText('丢弃此草稿')}</button></div>}
  {status&&<small role="status">{uiText(status)}</small>}{error&&<p role="alert">{uiText(error)}</p>}
 </div>;
}
