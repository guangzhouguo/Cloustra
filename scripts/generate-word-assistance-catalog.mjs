// Public contract reference for the pinned editor; no private engine mutation APIs.
import {readFileSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {AUTOMATION_COMMAND_OPERATIONS,AUTOMATION_QUERY_OPERATIONS,AUTOMATION_SOLITARY_OPERATIONS} from '@docx-editor.dev/core/automation';
const root=dirname(dirname(fileURLToPath(import.meta.url))),dist=dirname(fileURLToPath(import.meta.resolve('@docx-editor.dev/core/automation')));
const entry=readFileSync(join(dist,'automation.d.ts'),'utf8'),protocol=readFileSync(join(dist,/from '\.\/(protocol-[^']+)\.js'/.exec(entry)[1]+'.d.ts'),'utf8');
const strip=s=>s.replace(/\/\*[\s\S]*?\*\//g,'').replace(/^import .*;\s*$/gm,'').replace(/^export .*;\s*$/gm,'').replace(/\n\s*\n/g,'\n');
const source=strip(protocol),contracts={};
// Each public union arm has `op` as its first field. Keep its published type text
// as the parameter reference; the engine remains the authority for validation.
for(const match of source.matchAll(/\{\s*readonly op:\s*((?:'[^']+'\s*\|?\s*)+);/g)){
 let depth=1,quote='',end=match.index+match[0].length;
 for(;end<source.length&&depth;end++){
  const c=source[end];if(quote){if(c==='\\'){end++;continue;}if(c===quote)quote='';continue;}if(c==='"'||c==="'"||c==='`'){quote=c;continue;}if(c==='{')depth++;if(c==='}')depth--;
 }
 const declaration=source.slice(match.index,end),fields=[],required=[];let d=0,q='';
 for(const line of declaration.split('\n')){
  if(d===1){const field=/^\s*readonly (\w+)(\?)?:/.exec(line);if(field){fields.push(field[1]);if(!field[2])required.push(field[1]);}}
  for(let i=0;i<line.length;i++){const c=line[i];if(q){if(c==='\\'){i++;continue;}if(c===q)q='';continue;}if(c==='"'||c==="'"||c==='`'){q=c;continue;}if(c==='{')d++;if(c==='}')d--;}
 }
 for(const name of match[1].matchAll(/'([^']+)'/g)){const prior=contracts[name[1]];contracts[name[1]]={parameters:prior?prior.parameters+'\n | '+declaration:declaration,variants:[...(prior?.variants??[]),{fields,required}]};}
}
const editorEntry=readFileSync(join(dist,'contracts/editor.d.ts'),'utf8'),editorSource=strip(readFileSync(join(dist,/from '\.\.\/(editor-[^']+)\.js'/.exec(editorEntry)[1]+'.d.ts'),'utf8')),docSource=strip(readFileSync(join(dist,'contracts/document.d.ts'),'utf8'));
function balanced(text,start){let depth=0,q='';for(let i=start;i<text.length;i++){const c=text[i];if(q){if(c==='\\'){i++;continue;}if(c===q)q='';continue;}if(c==='"'||c==="'"||c==='`'){q=c;continue;}if(c==='{')depth++;if(c==='}'&&!--depth)return i+1;}throw Error('Unbalanced public contract');}
const native={};
for(const name of ['DocEdits','EditorCommands','EditorHeaderFooterCommands','EditorNoteCommands','EditorFormatPainterCommands','EditorBookmarkCommands']){
 const text=name==='DocEdits'?docSource:editorSource,decl=new RegExp('interface '+name+'(?: |\\{)').exec(text);if(!decl)throw Error('Missing native interface '+name);
 const start=text.indexOf('{',decl.index),body=text.slice(start+1,balanced(text,start)-1);let level=0,q='',begin=0;
 for(let i=0;i<body.length;i++){const c=body[i];if(q){if(c==='\\'){i++;continue;}if(c===q)q='';continue;}if(c==='"'||c==="'"||c==='`'){q=c;continue;}if(c==='{')level++;if(c==='}')level--;if(c===';'&&level===0){const part=body.slice(begin,i+1).trim(),field=/^(\w+):/.exec(part);if(field)native[field[1]]={parameters:part};begin=i+1;}}
}
const manualOnly=['undo','redo','selectAll','setSelection','cut','copy','paste','setEditingMode','toggleReviewPane','openRevisionMarkupDialog','toggleParagraphMarks','navigateReviewChange','setReviewDisplayMode','editHeaderFooter','exitHeaderFooter','editNote','exitNote','captureFormatting','applyFormatPainter','cancelFormatPainter','editTextFormField','pasteWithoutFormatting','copyFormatting','pasteFormatting','selectTableRegion','goToBookmark','toggleBookmarks','openGoTo','replaceMatch'];
for(const key of Object.keys(native))if(manualOnly.includes(key)||/^open.*Dialog$/.test(key))delete native[key];
for(const entry of Object.values(native)){
 const start=entry.parameters.indexOf('{');if(start<0)continue;
 const body=entry.parameters.slice(start,balanced(entry.parameters,start)),fields=['type'],required=['type'];let depth=0,quote='';
 for(const line of body.split('\n')){
  if(depth===1){const field=/^\s*(\w+)(\?)?:/.exec(line);if(field){fields.push(field[1]);if(!field[2])required.push(field[1]);}}
  for(let i=0;i<line.length;i++){const c=line[i];if(quote){if(c==='\\'){i++;continue;}if(c===quote)quote='';continue;}if(c==='"'||c==="'"||c==='`'){quote=c;continue;}if(c==='{')depth++;if(c==='}')depth--;}
 }
 entry.fields=fields;entry.required=required;
}
const version=JSON.parse(readFileSync(join(dist,'../package.json'),'utf8')).version;
const catalog={version:2,engine:'@docx-editor.dev/core',engineVersion:version,commands:[...AUTOMATION_COMMAND_OPERATIONS],queries:[...AUTOMATION_QUERY_OPERATIONS],solitary:[...AUTOMATION_SOLITARY_OPERATIONS],operations:contracts,nativeCommands:native,manualOnly};
for(const name of [...catalog.commands,...catalog.queries])if(!contracts[name])throw Error('Missing operation contract: '+name);
writeFileSync(join(root,'src/shared/word-operation-catalog.json'),JSON.stringify(catalog,null,2)+'\n');
const extras=readFileSync(join(dist,/from '\.\/(types-barrel-[^']+)\.js'/.exec(protocol)[1]+'.d.ts'),'utf8');
writeFileSync(join(root,'src/shared/word-operation-reference.ts'),'// Generated public API reference, Apache-2.0 editor 2.31.0; see bundled notices.\nexport const WORD_OPERATION_REFERENCE='+JSON.stringify(source+'\n'+strip(extras)+'\n'+docSource+'\n'+editorSource)+';\n');
console.log(JSON.stringify({commands:catalog.commands.length,nativeCommands:Object.keys(native).length,queries:catalog.queries.length,engineVersion:version}));
