import type {SearchHit} from '../shared/unified-search';

// Only the search clause goes to the existing bilingual planner. The destination
// and the phrase to verify belong to the local follow-up.
export function fileConversationClauses(input:string) {
  // Preserve quoted filenames, including names containing an action verb.
  const mask=(value:string)=>value.replace(/“[^”]*”|「[^」]*」|"[^"]*"/gu,m=>' '.repeat(m.length));
  const masked=mask(input);
  const collect=/(?:收进|收录(?:到|至)?|归档到|加入文件库|收藏到)/u.exec(masked);
  const verify=/(?:核对|核验|核实|检查正文|确认正文)/u.exec(masked);
  const firstAction=Math.min(collect?.index??input.length,verify?.index??input.length);
  function argument(action:RegExpExecArray,next:RegExpExecArray|null) {
    return input.slice(action.index+action[0].length,next&&next.index>action.index?next.index:undefined);
  }
  const trim=(s:string)=>s.trim().replace(/^[\s，,。；;“”「」"：:]+|[\s，,。；;“”「」"。？！!?]+$/gu,'');
  const phrase=verify?trim(argument(verify,collect)
    .replace(/^(?:(?:一下|是否|其|这篇|这份|第[一二三四五六七八九十两\d]+[篇个项份]|的?正文(?:里|中)?(?:的)?|有没有(?:讲|提到|包含)?|有无|有没|有(?:没有)?|包含|提到|是否写有|是否提及|是否包含|提及|讲|短语|词组|[:：])\s*)+/u,'')
    .replace(/(?:[，,；;]\s*(?:确认|核实|核对|通过|命中)(?:后|再)?(?:再)?|[，,；;]\s*再|^后再?$)$/u,'')):'';
  const raw=input.slice(0,firstAction).trim().replace(/(?:[，,；;]\s*(?:并|再|然后|请)?|(?:然后|并请|并|再))$/u,'').trim();
  const dest=collect?trim(argument(collect,verify).replace(/^(?:文件库(?:的)?|至|到)\s*/u,'').replace(/前(?:请)?先$/u,'')):'';
  const ordinal=masked.match(/第\s*(\d{1,2}|十二|十一|十|[一二两三四五六七八九])\s*[篇份个项条]/u)?.[1];
  const numbers:Record<string,number>={一:1,二:2,两:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9,十:10,十一:11,十二:12};
  return {search:collect||verify?raw:input.trim(),phrase,verify:!!verify,collect:!!collect,destination:dest,ordinal:ordinal?(numbers[ordinal]??Number(ordinal)):undefined};
}
export function candidateKey(hit:SearchHit){return JSON.stringify([hit.source,hit.id,hit.mtime,hit.path]);}
