import {expect,it} from 'vitest';
import {fileConversationIntent} from '../src/client/file-conversation-intent';

it('recognizes explicit local lookups and combined search/verification requests',()=>{
  for(const request of [
    '在本地找潮汐共振', '请帮我找到那份讲宇宙学的 PDF，核对“α′”，收进研究资料',
    '找一下上周保存的笔记', '帮我找 notes.pdf',
    'please find my paper about tidal resonance', '找本机关于文件夹权限的论文',
  ]) expect(fileConversationIntent(request,true),request).toBe('search');
});

it('leaves topic-only, web and unrelated requests in the ordinary chat',()=>{
  for(const request of [
    'alpha prime修正的弦宇宙学、', '解释论文里的公式', '如何在本地搜索文件？',
    '请上网找一份用户手册 PDF', '请列出最近会话', '明天检查预算',
  ]) expect(fileConversationIntent(request,true),request).toBeUndefined();
});

it('forwards selection, phrase and collection only within an active file conversation',()=>{
  for(const request of ['核对第一篇正文有没有讲 α′ 修正','把第二篇收进研究资料','收录到研究资料','请核对正文里的“tidal resonance”','选第一份']){
    expect(fileConversationIntent(request,false),request).toBeUndefined();
    expect(fileConversationIntent(request,true),request).toBe('follow-up');
  }
});

it('keeps unsupported local actions out of ordinary model chat once a file result is visible',()=>{
  for(const request of ['删除第一份','打开第二篇','查证这篇的结论','verify the first paper']){
    expect(fileConversationIntent(request,true),request).toBe('unsupported');
  }
});
