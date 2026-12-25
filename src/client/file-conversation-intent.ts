import {fileConversationClauses} from './file-conversation-selection';

const searchVerb=/^(?:找(?:到|一下|出)?|搜(?:索|一下)?|查找)/u;
const localObject=/本机|本地|我的电脑|这台\s*Mac|下载(?:过|的|目录|文件夹)|保存(?:过|的)|我的(?:文件|论文)|文件|文稿|桌面|(?:那|这)(?:篇|份|个|本).*(?:论文|文档|笔记|表格|PDF)|\bPDF\b|\.[a-z][a-z\d]{1,7}\b/iu;
const searchInFolder=/^(?:在|从)?(?:本机|本地|我的电脑|这台\s*Mac|下载(?:目录|文件夹)|文稿(?:目录|文件夹)|桌面)(?:上|里|中)?\s*(?:帮我)?\s*(?:搜|找|查找)/iu;
const englishLocalSearch=/^(?:please\s+)?(?:find|locate|search for)\b.*(?:on (?:this|my) (?:mac|computer)|in (?:my )?(?:downloads|documents|desktop)|\b(?:my|local) (?:file|document|paper|pdf)\b)/iu;

/** Topic-only requests use the explicit file-search option in the composer. */
export function fileConversationIntent(input:string, hasResults:boolean):'search'|'follow-up'|'unsupported'|undefined {
  const ask=input.trim().replace(/^(?:(?:请|麻烦|帮我|给我|替我|能不能|能否|可以|你|我想)\s*)+/u,'');
  if (!ask || /^(?:上网|联网|全网|网页|在网上)|\b(?:search the web|on the internet|online for)\b/iu.test(ask)) return;
  if (searchInFolder.test(ask) || searchVerb.test(ask) && localObject.test(ask) || englishLocalSearch.test(ask)) return 'search';
  if (!hasResults) return;
  const clauses=fileConversationClauses(ask);
  const reference=!!clauses.ordinal || /这[份篇个]|那[份篇个]|它|所选|选中|正文|文件库/u.test(ask);
  const selects=/^(?:(?:把|将|选(?:中|择)?)\s*)?第\s*[一二两三四五六七八九十\d]+\s*[份篇项个条]\s*[。.!！]?$/u.test(ask);
  if(selects || clauses.collect && /^(?:把|将|收进|收录|归档到|加入文件库|收藏到|确认后|先|再|核)/u.test(ask)) return 'follow-up';
  if(clauses.verify && /^(?:核对|核验|核实|检查正文|确认正文)/u.test(ask) && (reference || /[“「"]/u.test(ask))) return 'follow-up';
  if(reference && /^(?:把|将|打开|查看|挪动|移动|删除|改名|重命名|查证|验证|核对|核验|核实|看看题名)/u.test(ask)) return 'unsupported';
  if(/^(?:check|verify|collect|open|delete|move)\s+(?:the (?:selected|first|second|third)|this (?:file|paper)|its text)/iu.test(ask)) return 'unsupported';
}
