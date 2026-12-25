// Recognize explicit requests for the existing read-only and copy workflows.
// Keep the user's instruction verbatim when sending it to the model.
export function wordInstructionMode(note:string):'edit'|'analyze'|'copy'{
 const text=note.trim().replace(/^(?:(?:麻烦|请|帮我|给我|先|please)\s*)+/i,'');
 if(/^(?:在(?:一个|一份)?副本(?:中|上|里)|(?:生成|创建|制作|新建|另存为?|保存为|复制)(?:一[个份]|新的?)?(?:文档)?副本|(?:make|create|edit|save)(?: (?:in|as))? (?:a |the )?copy\b)/i.test(text))return 'copy';
 if(/(?:不要|无需|不得|不必|不准)(?:修改|编辑|改动)(?:本文|正文|文档|原文|原稿)|(?:只|仅)(?:做)?(?:分析|解释|总结|概括)|\b(?:do not|don't) (?:edit|modify|change)\b/i.test(text))return 'analyze';
 return /^(?:分析|解释|总结|概括|解读|点评|说明|summari[sz]e\b|explain\b|analy[sz]e\b)/i.test(text)&&!/(?:并|然后|再|同时|and (?:then )?)(?:帮我|请|将|把)?(?:改|调整|替换|写入|插入|添加|润色|重写|补充|edit|insert|rewrite|replace)/i.test(text)?'analyze':'edit';
}
