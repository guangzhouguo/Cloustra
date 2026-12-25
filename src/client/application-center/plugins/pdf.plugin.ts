import features from '../../../shared/application-features.json';
import {lazy} from 'react';
import {OFFICE_WORKSPACE_ID} from '../../../shared/office-workspace';
import type {UwDocument} from '../../../shared/uw-documents';
import {addToSession,type ApplicationPlugin} from '../plugin';

const isPdf=(doc:UwDocument)=>!doc.originalKind&&(doc.kind==='pdf'||/\.pdf$/i.test(doc.name));
export default {
  id:'pdf',name:'PDF 阅读与批注',mark:'PDF',order:60,extensions:features.applications.find(app=>app.id==='pdf')!.formats,
  description:'直接打开 PDF 阅读、圈画、批注与保存。',note:'独立打开，会话文件可选',
  launch:({store,computerBase})=>{store.open({kind:'application',pluginId:'pdf',owner:{computerBase,threadId:OFFICE_WORKSPACE_ID,sessionTitle:'文档空间'}});},
  renderPanel:lazy(()=>import('../OfficeLauncher').then(m=>({default:m.OfficeLauncher}))),
  sessionFiles:{optional:true,accepts:isPdf,actions:[addToSession],needsDocumentTools:true},
  openers:[{
    id:'pages',label:'分页阅读与批注',
    accepts:doc=>isPdf(doc)||(doc.kind==='pdf'&&doc.pageCount>0),
    open:({store,owner,document,followSource,sessionTab})=>{
      store.open({kind:'document',owner,source:{documentId:document.id},sessionTab,followSource,view:'pages'});
    },
  }],
} satisfies ApplicationPlugin;
