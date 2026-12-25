import features from '../../shared/application-features.json';
import {lazy} from 'react';
import {OFFICE_WORKSPACE_ID,type OfficeApplication} from '../../shared/office-workspace';
import type {UwDocument} from '../../shared/uw-documents';
import {addToSession,extensionOf,type ApplicationPlugin} from './plugin';

const OfficePanel=lazy(()=>import('./OfficeLauncher').then(module=>({default:module.OfficeLauncher})));

export function officePlugin(id:OfficeApplication):ApplicationPlugin {
  const word=id==='word';
  const name=word?'Word 文档':'Excel 表格';
  const extensions=features.applications.find(app=>app.id===id)!.formats;
  const accepts=(doc:UwDocument)=>extensions.includes(doc.originalKind??extensionOf(doc.name));
  return {
    id,name,extensions,mark:word?'W':'X',order:word?10:20,
    description:word?'直接打开 DOCX 或 DOC 文件，按需选择会话辅助。':'直接打开 XLSX，编辑单元格、公式和多工作表，按需选择会话辅助。',
    note:'直接打开文件，辅助会话可选',
    launch({store,computerBase}){
      store.open({kind:'application',pluginId:id,owner:{computerBase,threadId:OFFICE_WORKSPACE_ID,sessionTitle:'文档空间'}});
    },
    renderPanel:OfficePanel,
    sessionFiles:{
      optional:true,accepts,needsDocumentTools:true,actions:[addToSession],
      hint:word?'DOCX 支持正文编辑；旧版 DOC 支持阅读与批注。聊天附件需先加入所选会话的 M 空间。':'支持 XLSX 单元格、公式和多工作表编辑。聊天附件需先加入所选会话的 M 空间。',
    },
    openers:[{id:'document',label:name,priority:100,accepts,
      open({store,owner,document,followSource,sessionTab}){
        const format=document.originalKind??extensionOf(document.name);
        const view=format==='doc'?'pages':'office';
        store.open({kind:'document',owner,source:{documentId:document.id},sessionTab,followSource,view});
      },
    }],
  };
}
