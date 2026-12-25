import {uiText} from './language';
import './document-draft-status.css';
import type {UwDocument} from '../shared/uw-documents';
import {isLibraryWorkspace,isOfficeWorkspace} from '../shared/office-workspace';
export function documentLocation(doc:UwDocument){return isLibraryWorkspace(doc.threadId)?'主机文件库原件':isOfficeWorkspace(doc.threadId)?doc.historyCapability?.writeSource?'主机来源原件':'文档空间副本':'会话 M 空间文件';}
export function DocumentLocation({doc}:{doc:UwDocument}){return <small className="document-location" title={doc.historyCapability?.writeSource?doc.sourcePath:undefined}>{uiText('保存位置：')}{documentLocation(doc)}{uiText(' · 文件版本 ')}{doc.revision}</small>;}
