import {createContext} from 'react';
import type {Element,Root} from 'hast';
import {visit,SKIP} from 'unist-util-visit';
import rehypeKatex from 'rehype-katex';

const typeset=rehypeKatex({trust:false,strict:'ignore',maxExpand:1000,maxSize:20});

// Keep only generated math, never message text, links or tool state. The
// cache belongs to a mounted conversation and is discarded on thread change.
export function createMessageMath(){
  const cache=new Map<string,{node:Element;size:number}>();
  let used=0;
  return function mathPlugin():typeof typeset{
    return (tree,file)=>{
      visit(tree,'element',(node,index,parent)=>{
        if(index===undefined||!parent)return;
        const block=node.tagName==='pre';
        const code=block?node.children[0]:node;
        if(code?.type!=='element'||code.tagName!=='code')return;
        const classes=code.properties.className;
        if(!Array.isArray(classes)||!classes.includes('language-math'))return;
        const source=code.children[0];
        if(source?.type!=='text'||code.children.length!==1)return;
        const key=(block||classes.includes('math-display')?'display:':'inline:')+source.value;
        const hit=cache.get(key);
        if(hit){
          cache.delete(key);cache.set(key,hit);
          parent.children[index]=hit.node;
          return SKIP;
        }
        const isolated:Root={type:'root',children:[node]};
        const errors=file.messages.length;
        typeset(isolated,file);
        const result=isolated.children[0];
        if(result?.type!=='element'||result===node)return;
        parent.children[index]=result;
        if(file.messages.length===errors){
          // Bound the expanded tree as well as the number of equations.
          const size=JSON.stringify(result).length;
          if(size<=128_000){
            while(cache.size>=128||used+size>512_000){
              const oldest=cache.keys().next().value!;
              used-=cache.get(oldest)!.size;cache.delete(oldest);
            }
            cache.set(key,{node:result,size});used+=size;
          }
        }
        return SKIP;
      });
    };
  };
}
export const MessageMathContext=createContext<ReturnType<typeof createMessageMath>|null>(null);
