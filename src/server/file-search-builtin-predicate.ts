/** The metadata expression subset emitted by the file-search planner. */
export interface FileIndexFields {
  name:string;
  types:readonly string[];
  title?:string;
  authors?:readonly string[];
  text?:string;
  limited?:boolean;
}

type Match = boolean|'needs_content';
type Test = (entry:FileIndexFields)=>Match;
const fields = {
  kMDItemFSName:'name',kMDItemContentTypeTree:'types',kMDItemTitle:'title',kMDItemAuthors:'authors',kMDItemTextContent:'text',
} as const;
const star=Symbol('*'),single=Symbol('?');
type Part=string|typeof star|typeof single;
const invalid=()=>new Error('不支持的本机文件索引谓词。');

function stringMatcher(parts:Part[], flags:string) {
  function normalize(value:string) {
    let text=value.normalize('NFC');
    if (flags.includes('d')) text=text.normalize('NFD').replace(/\p{M}/gu,'');
    return flags.includes('c') ? text.toLowerCase() : text;
  }
  const pattern=parts.map(part=>typeof part==='string'?normalize(part):part);
  const first=pattern[0],last=pattern.at(-1);
  const core=pattern.slice(first===star?1:0,last===star?-1:undefined);
  let match:(text:string)=>boolean;
  // All current host-generated globs use these fast paths, including very
  // long document bodies. Escaped * and ? stay literal string content.
  if (core.length===0) match=text=>pattern.includes(star)||text.length===0;
  else if (core.length===1 && typeof core[0]==='string') {
    const literal=core[0];
    if (first===star && last===star) match=text=>text.includes(literal);
    else if (first===star) match=text=>text.endsWith(literal);
    else if (last===star) match=text=>text.startsWith(literal);
    else match=text=>text===literal;
  } else {
    const tokens=pattern.flatMap<Part>(part=>typeof part==='string'?[...part]:[part]);
    match=text=>{
      const chars=[...text];
      let i=0,j=0,repeat=-1,next=0;
      while (i<chars.length) {
        if (tokens[j]===star) {repeat=j++;next=i;}
        else if (tokens[j]===single || tokens[j]===chars[i]) {j++;i++;}
        else if (repeat>=0) {j=repeat+1;i=++next;}
        else return false;
      }
      while (tokens[j]===star) j++;
      return j===tokens.length;
    };
  }
  const word=flags.includes('w');
  // A Latin identifier next to Chinese prose is a separate word, whereas
  // "opal" inside "antiopal" is not. Keep combining marks with their base.
  const latinWords=pattern.every(part=>typeof part!=='string'||/^[\p{Script=Latin}\p{M}\p{N}]+$/u.test(part));
  const words=latinWords?/[\p{Script=Latin}\p{M}\p{N}]+/gu:/[\p{L}\p{M}\p{N}]+/gu;
  return (value:string)=>{
    const text=normalize(value);
    if (!word) return match(text);
    for (const item of text.matchAll(words)) if (match(item[0])) return true;
    return false;
  };
}

export function compileFileIndexQuery(expression:string):{needsContent:boolean;usesText:boolean;match:Test} {
  if (!expression.length || expression.length>128*1024) throw invalid();
  let cursor=0,leaves=0,needsContent=false,usesText=false;
  function space(){while(cursor<expression.length && /\s/u.test(expression[cursor])) cursor++;}
  function take(value:string) {
    space();
    if (!expression.startsWith(value,cursor)) return false;
    cursor+=value.length;
    return true;
  }
  function atom(depth:number):Test {
    if (depth>48) throw invalid();
    if (take('!')) {
      const child=atom(depth+1);
      return entry=>{const result=child(entry);return result==='needs_content'?result:!result;};
    }
    if (take('(')) {
      const child=or(depth+1);
      if (!take(')')) throw invalid();
      return child;
    }
    space();
    const key=/[A-Za-z0-9]+/y;
    key.lastIndex=cursor;
    const name=key.exec(expression)?.[0];
    if (!name || !Object.hasOwn(fields,name) || ++leaves>2048) throw invalid();
    cursor=key.lastIndex;
    const field=fields[name as keyof typeof fields];
    if (field==='title' || field==='authors' || field==='text') needsContent=true;
    if (field==='text') usesText=true;
    const invert=take('!=');
    if ((!invert && !take('==')) || !take('"')) throw invalid();
    const parts:Part[]=[];
    let literal='',closed=false;
    const flush=()=>{if(literal){parts.push(literal);literal='';}};
    for(let length=0;cursor<expression.length && length<2048;length++){
      const char=expression[cursor++];
      if (char==='"') {closed=true;break;}
      if (char==='\\') {
        const escaped=expression[cursor++];
        if (!escaped || !["'",'"','\\','*','?'].includes(escaped)) throw invalid();
        literal+=escaped;
      } else if (char==='*' || char==='?') {
        flush();
        const part=char==='*'?star:single;
        if (part!==star || parts.at(-1)!==star) parts.push(part);
      } else literal+=char;
    }
    if (!closed) throw invalid();
    flush();
    const flags=/[cdw]*/y;
    flags.lastIndex=cursor;
    const modifiers=flags.exec(expression)![0];
    if (new Set(modifiers).size!==modifiers.length) throw invalid();
    cursor=flags.lastIndex;
    const matches=stringMatcher(parts,modifiers);
    return entry=>{
      const value=entry[field];
      if (value===undefined) return 'needs_content';
      const found=typeof value==='string'?matches(value):value.some(matches);
      // A hit in a bounded excerpt is evidence; a missing term in that
      // excerpt cannot satisfy a negative metadata or body predicate.
      if(!found && entry.limited && field!=='name' && field!=='types') return 'needs_content';
      return invert?!found:found;
    };
  }
  function combine(children:Test[],any:boolean):Test {
    if (children.length===1) return children[0];
    return entry=>{
      let pending=false;
      for(const child of children){
        const result=child(entry);
        if(result===any) return any;
        if(result==='needs_content') pending=true;
      }
      return pending?'needs_content':!any;
    };
  }
  function and(depth:number):Test {
    const children=[atom(depth)];
    while(take('&&')) children.push(atom(depth));
    return combine(children,false);
  }
  function or(depth:number):Test {
    const children=[and(depth)];
    while(take('||')) children.push(and(depth));
    return combine(children,true);
  }
  const match=or(0);
  space();
  if(cursor!==expression.length) throw invalid();
  return {match,needsContent,usesText};
}
