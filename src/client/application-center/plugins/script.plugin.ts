import features from '../../../shared/application-features.json';
import {OFFICE_WORKSPACE_ID} from '../../../shared/office-workspace';
import {lazy} from 'react';
import {textPreviewKind,type UwDocument} from '../../../shared/uw-documents';
import type {ApplicationPlugin} from '../plugin';

const accepts=(doc:UwDocument)=>doc.kind==='file'&&!!textPreviewKind(doc.name);
export default {
  id:'script',name:'迷你脚本编辑器',mark:'</>',order:40,extensions:features.applications.find(app=>app.id==='script')!.formats,
  description:'独立新建或打开 TXT、Markdown、Python、JavaScript 等文本。',note:'文档空间独立保存，会话文件可选',
  launch:({store,computerBase})=>{store.open({kind:'application',pluginId:'script',owner:{computerBase,threadId:OFFICE_WORKSPACE_ID,sessionTitle:'文档空间'}});},
  renderPanel:lazy(()=>import('../ScriptLauncher').then(module=>({default:module.ScriptLauncher}))),
  sessionFiles:{optional:true,accepts,status:doc=>doc.textEditing===true?undefined:'此主机仅提供只读查看',
    actions:[{label:'新建文本或脚本',run:(store,owner)=>{store.open({kind:'application',pluginId:'script',owner});}}],
  },
  openers:[{id:'text',label:'迷你脚本编辑器',accepts,open:({store,owner,document,followSource,sessionTab})=>{
    store.open({kind:'document',owner,source:{documentId:document.id},sessionTab,followSource});
  }}],
} satisfies ApplicationPlugin;
