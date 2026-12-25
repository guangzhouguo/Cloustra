import {expect,it} from 'vitest';
import {fileConversationClauses} from '../src/client/file-conversation-selection';

it('keeps local verification and destination instructions out of the search query',()=>{
  const goal='帮我找一篇关于弦宇宙学的论文，核对正文中的“string cosmology”，确认后再收进研究资料/论文';
  expect(fileConversationClauses(goal)).toMatchObject({search:'帮我找一篇关于弦宇宙学的论文',phrase:'string cosmology',destination:'研究资料/论文',verify:true,collect:true});
  expect(fileConversationClauses('核对第一篇正文有没有讲 α′ 修正，确认后再收录。')).toMatchObject({ordinal:1,phrase:'α′ 修正',collect:true});
});
it('preserves literal filename searches and does not invent missing verification terms',()=>{
  for(const search of ['alpha prime修正的弦宇宙学、','帮我找“核对与收录记录.pdf”'])expect(fileConversationClauses(search)).toMatchObject({search,verify:false,collect:false});
  expect(fileConversationClauses('找到那份 PDF，核对后收进研究资料。')).toMatchObject({search:'找到那份 PDF',phrase:'',verify:true,destination:'研究资料'});
});
