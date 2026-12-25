import {execFile} from 'node:child_process';
import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import type {Encode} from './matcher.js';

export function localSentenceEncoder():Encode {
 const binary=fileURLToPath(new URL('./room-embedding',import.meta.url));
 const source=fileURLToPath(new URL('./embedding.swift',import.meta.url));
 const cache=new Map<string,number[]|null>();
 async function batch(language:string,texts:string[],signal?:AbortSignal){
  const compiled=existsSync(binary);
  if(process.platform!=='darwin'||(!compiled&&!existsSync(source)))return;
  const vectors=await new Promise<Array<number[]|null>>((resolve,reject)=>{
   const proc=execFile(compiled?binary:'/usr/bin/swift',compiled?[]:[source],{timeout:15000,maxBuffer:3*1024*1024,signal},(error,out)=>{
    if(error){reject(error);return;}
    try{resolve(JSON.parse(out));}catch(e){reject(e);}
   });
   proc.stdin?.on('error',()=>{});proc.stdin?.end(JSON.stringify({language,texts}));
  });
  if(vectors.length!==texts.length)return;
  for(const [i,text] of texts.entries()){
   if(cache.size>=4096)cache.delete(cache.keys().next().value!);
   cache.set(text,vectors[i]);
  }
 }
 return async(texts,signal)=>{
  const keys=texts.map(t=>t.slice(0,480));
  for(const lang of ['zh','en']){
   const pending=[...new Set(keys)].filter(k=>!cache.has(k)&&(/\p{Script=Han}/u.test(k)?'zh':'en')===lang);
   for(let i=0;i<pending.length;i+=64){
    try{await batch(lang,pending.slice(i,i+64),signal);}catch{signal?.throwIfAborted();break;}
   }
  }
  return keys.map(k=>cache.get(k)??null);
 };
}
