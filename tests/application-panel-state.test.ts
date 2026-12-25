import {expect,it} from 'vitest';
import {createToolWindowStore} from '../src/client/tool-window-state';

it('reuses a legacy Office launcher tab while isolating plugin panels by app, file and owner',()=>{
 const store=createToolWindowStore();
 const owner={computerBase:'/computer-a',threadId:'session-a',sessionTitle:'会话'};
 const panel={kind:'application' as const,pluginId:'excel',owner};
 const launcher=store.open(panel);
 store.setDocumentTab(launcher,'Excel 表格',false);
 store.selectDocumentTab(null);
 expect(store.open({kind:'office',application:'excel',owner})).toBe(launcher);
 expect(store.getSnapshot()[0].documentTab?.active).toBe(true);
 const file=store.open({...panel,documentId:'file-a'});
 expect(store.open({...panel,documentId:'file-a'})).toBe(file);
 expect(file).not.toBe(launcher);
 expect(store.open({...panel,documentId:'file-b'})).not.toBe(file);
 expect(store.open({...panel,pluginId:'word'})).not.toBe(launcher);
 expect(store.open({...panel,owner:{...owner,threadId:'session-b'}})).not.toBe(launcher);
 expect(store.open({...panel,owner:{...owner,computerBase:'/computer-b'}})).not.toBe(launcher);
});

it('keeps a new-text draft window and its geometry when reopening via the script plugin',()=>{
 const store=createToolWindowStore();
 const owner={computerBase:'',threadId:'source',sessionTitle:'脚本'};
 const draft=store.open({kind:'new-text',owner});
 const rect={x:35,y:50,width:620,height:440};
 store.setGeometry(draft,rect,false);
 expect(store.open({kind:'application',pluginId:'script',owner})).toBe(draft);
 expect(store.getSnapshot()[0].rect).toEqual(rect);
 store.remove(draft);
 const reopened=store.open({kind:'application',pluginId:'script',owner});
 expect(reopened).not.toBe(draft);
 expect(store.getSnapshot()[0].rect).toEqual(rect);
});
