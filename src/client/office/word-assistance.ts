import type {DocxEditorInstance} from '@docx-editor.dev/core/editor';
import type {Editor,TextMatch} from '@docx-editor.dev/core';
import {mergeWordSuggestion,wordParagraphSchema,wordTextSuggestionSchema,type WordParagraph,type WordTextSuggestion} from '../../shared/word-assistance';

const snapshots=new WeakMap<Editor,Map<string,string>[]>();
function paragraphs(editor:Editor){
 (editor as DocxEditorInstance).surface?.flushPendingInput();
 const values=editor.query({type:'paragraphs'}).map((p,index)=>({...p,index})).filter(p=>p.text.length>0);
 if(values.length>1000)throw Error('当前正文超过 1000 段，请分成较小的文档后使用文字建议。');
 const terms=[...new Set(values.map(p=>p.text))],found=editor.findMatches(terms,{matchCase:true}),matches=new Map(terms.map((text,i)=>[text,found[i]]));
 return values.map(p=>{const match=matches.get(p.text)!.find(m=>!m.scope&&m.paragraphIndex===p.index&&m.start===0&&m.length===p.text.length);return {id:match?'block:'+match.blockId:'paragraph:'+p.index,text:p.text,match};});
}
export function wordSnapshot(editor:Editor,allowEmpty=false):WordParagraph[]{
 const value=paragraphs(editor).map(({id,text})=>wordParagraphSchema.parse({id,text}));
 if(!value.length&&!allowEmpty)throw Error('文档中还没有可修改的正文。');
 if(new TextEncoder().encode(JSON.stringify(value)).length>160*1024)throw Error('正文快照超过 160 KB，请使用较小的文档。');
 snapshots.set(editor,[...(snapshots.get(editor)??[]).slice(-4),new Map(value.map(p=>[p.id,p.text]))]);
 return value;
}
export function applyWordSuggestion(editor:Editor,input:WordTextSuggestion){
 const suggestion=wordTextSuggestionSchema.parse(input);
 if(!snapshots.get(editor)?.some(snapshot=>snapshot.get(suggestion.paragraphId)===suggestion.before))throw Error('编辑器已重新打开或快照已过期，请重新发送要求；旧建议只供查看。');
 const values=paragraphs(editor),exact=values.filter(p=>p.id===suggestion.paragraphId&&p.id.startsWith('block:'));
 const paragraph=exact.length===1?exact[0]:undefined;
 if(!paragraph?.match)throw Error('原段落已删除、移动或无法唯一定位，请保留当前内容并手动核对。');
 const edit=mergeWordSuggestion(suggestion.before,suggestion.after,paragraph.text);
 if(!edit)throw Error('你与 AI 修改了同一处文字，未覆盖当前内容。请手动核对这条建议。');
 if(edit.start===edit.end&&!edit.text)return;
 const match:TextMatch={...paragraph.match,start:edit.start,length:edit.end-edit.start,text:paragraph.text.slice(edit.start,edit.end)};
 const result=editor.exec({type:'replaceMatch',match,text:edit.text});
 if(!result.ok)throw Error('当前段落暂不支持此修改，建议和草稿均已保留。');
}
