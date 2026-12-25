import {afterEach,expect,it} from 'vitest';
import {mkdtemp,readFile,writeFile,rm,symlink} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {mergeWordSuggestion,wordAssistanceRequestSchema,wordSuggestionFileSchema,wordOperationSchema,safeWordJson,wordEndpointsAreStamped,wordOperationNeedsFreshSnapshot,WORD_OPERATION_CATALOG} from '../src/shared/word-assistance';
import {prepareWordAssistance,readWordAssistance} from '../src/server/uw/word-assistance';
let home:string|undefined;afterEach(async()=>{if(home)await rm(home,{recursive:true,force:true});home=undefined;});
const request=()=>({requestId:randomUUID(),revision:0,targetThreadId:randomUUID(),note:'润色',paragraphs:[{id:'block:1',text:'Original text'}]});
it('merges disjoint edits and rejects overlapping edits, including boundary insertions',()=>{
 expect(mergeWordSuggestion('abcdef','abXdef','abcdef!')).toEqual({start:2,end:3,text:'X'});
 expect(mergeWordSuggestion('abcdef','abcdYf','!abcdef')).toEqual({start:5,end:6,text:'Y'});
 expect(mergeWordSuggestion('abcdef','abXdef','abZdef')).toBeNull();
 expect(mergeWordSuggestion('abc','a!bc','a?bc')).toBeNull();
 expect(mergeWordSuggestion('a😀b','a😃b','a😀b!')).toEqual({start:1,end:3,text:'😃'});
 expect(mergeWordSuggestion('abc','axc','axc')).toEqual({start:0,end:0,text:''});
});
it('bounds snapshots and rejects duplicate paragraph handles',()=>{
 const body=request();expect(()=>wordAssistanceRequestSchema.parse({...body,paragraphs:[body.paragraphs[0],body.paragraphs[0]]})).toThrow();
 expect(()=>wordAssistanceRequestSchema.parse({...body,paragraphs:[{id:'a',text:'x'.repeat(12001)}]})).toThrow();
});
it('keeps an immutable snapshot and validates returned suggestions without changing a document',async()=>{
 home=await mkdtemp(join(tmpdir(),'word-assistance-'));const body=request(),snapshot=await prepareWordAssistance(home,body);
 expect(snapshot).toContain(join(home,'output','result.json'));expect((await readWordAssistance(home)).status).toBe('waiting');
 expect(await prepareWordAssistance(home,body)).toBe(snapshot);
 await expect(prepareWordAssistance(home,{...body,note:'changed'})).rejects.toMatchObject({status:409});
 const suggestion={id:'one',paragraphId:'block:1',before:'Original text',after:'Improved text'};
 await writeFile(join(home,'output','result.json'),JSON.stringify({suggestions:[suggestion]}));
 expect(await readWordAssistance(home)).toMatchObject({status:'ready',suggestions:[suggestion]});
 expect(JSON.parse(await readFile(join(home,'snapshot.json'),'utf8'))).toEqual(body);
 await writeFile(join(home,'output','result.json'),JSON.stringify({suggestions:[{...suggestion,before:'Wrong snapshot'}]}));await expect(readWordAssistance(home)).rejects.toMatchObject({status:422});
 await writeFile(join(home,'output','result.json'),'{partial');await expect(readWordAssistance(home)).rejects.toMatchObject({status:422});
});
it('does not follow a result symlink or accept duplicate suggestions',async()=>{
 home=await mkdtemp(join(tmpdir(),'word-assistance-'));await prepareWordAssistance(home,request());
 await symlink(join(home,'snapshot.json'),join(home,'output','result.json'));await expect(readWordAssistance(home)).rejects.toMatchObject({status:422});
 await rm(join(home,'output','result.json'));const suggestion={id:'one',paragraphId:'block:1',before:'Original text',after:'Improved text'};
 await writeFile(join(home,'output','result.json'),JSON.stringify({suggestions:[suggestion,suggestion]}));await expect(readWordAssistance(home)).rejects.toMatchObject({status:422});
});

const v2request=()=>({...request(),context:{version:2 as const,id:randomUUID(),revision:7,engineVersion:'2.31.0',capabilities:{},document:{kind:'document',ref:'document:one'},body:{kind:'body',ref:'body:one'},records:[]}});
it('accepts format-only, structure and native suggestions while rejecting unknown commands and executable payloads',()=>{
 const input=v2request(),action={id:'red',type:'operation',snapshotId:input.context.id,title:'红色字体',operations:[{op:'setFont',span:{body:input.context.body},font:{color:'#FF0000'}}]};
 const parsed=wordSuggestionFileSchema.parse({suggestions:[action]}).suggestions[0];expect(parsed).toMatchObject({type:'operation'});if('type' in parsed&&parsed.type==='operation'){expect(wordOperationNeedsFreshSnapshot(parsed)).toBe(false);expect(wordOperationNeedsFreshSnapshot({...parsed,operations:[{op:'replaceSpan',span:{body:input.context.body},text:'new'}]})).toBe(true);}
 expect(()=>wordOperationSchema.parse({op:'setFont',span:{body:input.context.body}})).toThrow();
 expect(()=>wordOperationSchema.parse({op:'setFont',span:{body:input.context.body},font:{color:'#FF0000'},execute:'JS'})).toThrow();
 for(const op of ['runJavaScript','constructor','toString','__proto__'])expect(()=>wordOperationSchema.parse({op})).toThrow();
 for(const type of ['undo','pasteWithoutFormatting','openGoTo','replaceMatch','runJavaScript'])expect(()=>wordSuggestionFileSchema.parse({suggestions:[{id:'x',type:'editor-command',snapshotId:input.context.id,title:'操作',command:{type}}]})).toThrow();
 expect(safeWordJson({font:{color:'#FF0000'}})).toBe(true);expect(safeWordJson(JSON.parse('{"__proto__":{"polluted":true}}'))).toBe(false);expect(safeWordJson({callback:()=>1})).toBe(false);expect(safeWordJson({n:Infinity})).toBe(false);
 let deep:unknown=0;for(let i=0;i<30;i++)deep={child:deep};expect(safeWordJson(deep)).toBe(false);
 expect(wordEndpointsAreStamped({start:{paragraph:input.context.body,offset:1,readAt:7}},7)).toBe(true);
 expect(wordEndpointsAreStamped({start:{paragraph:input.context.body,offset:1}},7)).toBe(false);
 expect(wordEndpointsAreStamped({start:{paragraph:input.context.body,at:'end'}},7)).toBe(true);
 expect(WORD_OPERATION_CATALOG.commands).toContain('setFont');expect(WORD_OPERATION_CATALOG.commands).toContain('insertTable');expect(WORD_OPERATION_CATALOG.nativeCommands).toHaveProperty('setWatermark');
});
it('persists v2 format proposals, preserves empty documents, and rejects stale snapshots and unstamped ranges',async()=>{
 home=await mkdtemp(join(tmpdir(),'word-assistance-'));const input=v2request(),body={...input,paragraphs:[]};expect(wordAssistanceRequestSchema.parse(body).paragraphs).toEqual([]);
 const prompt=await prepareWordAssistance(home,body);expect(prompt).toContain('operations.json');expect(prompt).toContain('setFont');expect(JSON.parse(await readFile(join(home,'operations.json'),'utf8')).nativeCommands).toHaveProperty('setWatermark');
 const proposal={id:'font',type:'operation',snapshotId:body.context.id,title:'改成红色',operations:[{op:'setFont',span:{body:body.context.body},font:{color:'#FF0000'}}]};
 const output=join(home,'output','result.json'),put=(value:unknown)=>writeFile(output,JSON.stringify(value));
 await put({suggestions:[proposal]});expect(await readWordAssistance(home)).toMatchObject({status:'ready',suggestions:[proposal]});
 await put({suggestions:[{...proposal,snapshotId:randomUUID()}]});await expect(readWordAssistance(home)).rejects.toMatchObject({status:422});
 await put({suggestions:[{...proposal,operations:[{op:'insertText',at:{paragraph:{kind:'paragraph',ref:'p'},offset:1},text:'x'}]}]});await expect(readWordAssistance(home)).rejects.toMatchObject({status:422});
 await put({suggestions:[]});await expect(readWordAssistance(home)).rejects.toMatchObject({status:422});
 await put({suggestions:[],summary:'当前格式已符合要求'});expect(await readWordAssistance(home)).toMatchObject({status:'ready',summary:'当前格式已符合要求'});
 await put({suggestions:[{id:'unsupported',type:'unsupported',title:'无法执行',reason:'当前引擎未提供此操作'}]});expect(await readWordAssistance(home)).toMatchObject({status:'ready',suggestions:[{type:'unsupported'}]});
});
it('uses the same snapshot guards for tool-free replies, and distinguishes unknown, failed and waiting',async()=>{
 home=await mkdtemp(join(tmpdir(),'word-inline-'));const body=request();
 expect(await prepareWordAssistance(home,body,true)).toBe(body.note);
 const suggestion={id:'one',paragraphId:'block:1',before:'Original text',after:'Improved text'};
 const checked=await readWordAssistance(home,(target,id)=>{
  expect([target,id]).toEqual([body.targetThreadId,body.requestId]);return {status:'completed',output:JSON.stringify({suggestions:[suggestion]})};
 });
 expect(checked).toMatchObject({status:'ready',suggestions:[suggestion]});
 for(const output of ['',JSON.stringify({suggestions:[{...suggestion,before:'Other document'}]})])
  expect(await readWordAssistance(home,()=>({status:'completed',output}))).toMatchObject({status:'failed',suggestions:[]});
 expect(await readWordAssistance(home,()=>({status:'running',output:'incomplete'}))).toMatchObject({status:'waiting',suggestions:[]});
 expect((await readWordAssistance(home,()=>({status:'delivery_unknown'}))).status).toBe('unknown');
 expect((await readWordAssistance(home,()=>({status:'interrupted'}))).status).toBe('failed');
});
